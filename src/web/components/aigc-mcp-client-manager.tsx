import { Button, SearchField, TextField } from "../ui/controls";
import { Checkbox } from "../ui/choice";
import { FormField } from "../ui/form-field";
import { ConfirmDialog } from "../ui/dialog";
import { Copy, KeyRound, Plus, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AigcChannelSummary, AigcInterfaceRecord, AigcMcpClient, AigcMcpOperation } from "../../shared/aigc-contracts";
import { api, ApiClientError } from "../api";
import { useApiTask } from "../api-task-provider";
import { navigateTo, NAVIGATION_BEFORE_EVENT, type AppRoute } from "../router";
import { useOnlineStatus } from "../use-online-status";
import { AigcConfigDrawer } from "./aigc-config-drawer";

/** 允许操作使用业务名称展示，协议值仅用于请求。 */
const OPERATION_LABELS: Record<AigcMcpOperation, string> = {
  list: "发现接口", run: "提交任务", get: "查询任务", cancel: "取消任务", upload: "上传输入", download: "下载产物",
};
const ALL_OPERATIONS = Object.keys(OPERATION_LABELS) as AigcMcpOperation[];

/** 局域网 HTTP 无 Clipboard API，通过复制事件写入纯文本，不把取回的 Key 放入 DOM。 */
function copyViaEvent(text: string) {
  let written = false;
  function onCopy(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", text);
    written = true;
  }
  document.addEventListener("copy", onCopy, { once: true });
  try {
    return document.execCommand?.("copy") && written;
  } finally {
    document.removeEventListener("copy", onCopy);
  }
}

/** 在点击时直接启动剪贴板写入，支持要求用户手势的浏览器异步接收 Key。 */
async function writeClipboard(value: string | Promise<string>) {
  try {
    if (typeof value !== "string" && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      const data = value.then((token) => new Blob([token], { type: "text/plain" }));
      const write = async () => navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]);
      await Promise.all([data, write()]);
      return;
    }
    const text = typeof value === "string" ? value : await value;
    if (navigator.clipboard?.writeText) return await navigator.clipboard.writeText(text);
    if (copyViaEvent(text)) return;
  } catch (error) {
    // 读取异常已由 API 任务提示，避免浏览器同时报告写入失败，也不回显可能含凭据的异常原文。
    await value;
    const denied = error instanceof DOMException && ["NotAllowedError", "SecurityError"].includes(error.name);
    throw new ApiClientError("CLIPBOARD_WRITE_FAILED", denied
      ? "浏览器拒绝写入剪贴板，请允许剪贴板权限并在当前页面重试。"
      : "浏览器未完成剪贴板写入，请保持页面在前台并重试。", 0);
  }
  throw new ApiClientError("CLIPBOARD_COPY_UNAVAILABLE", "浏览器未执行复制命令，请重试或通过 HTTPS 访问。", 0);
}

/** 外部 MCP 管理视图，展示接入地址、客户端授权及签发结果。 */
export function AigcMcpClientManager({ interfaces, channels, createRequest, onCountChange }: {
  interfaces: AigcInterfaceRecord[];
  channels: AigcChannelSummary[];
  createRequest: number;
  onCountChange: (count: number) => void;
}) {
  const { runApiTask } = useApiTask();
  const online = useOnlineStatus();
  const [clients, setClients] = useState<AigcMcpClient[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">("loading");
  const listHeading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<AigcMcpClient>();
  const [name, setName] = useState("");
  const [interfaceIds, setInterfaceIds] = useState<string[]>([]);
  const [operations, setOperations] = useState<AigcMcpOperation[]>(ALL_OPERATIONS);
  const [baseline, setBaseline] = useState("");
  const [query, setQuery] = useState("");
  const [issued, setIssued] = useState<{ id: string; token: string }>();
  const [copying, setCopying] = useState<string>();
  const [copied, setCopied] = useState<string>();
  const copyRequest = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [discard, setDiscard] = useState(false);
  const [pendingRoute, setPendingRoute] = useState<AppRoute>();
  const allowNavigation = useRef(false);
  const [revokeTarget, setRevokeTarget] = useState<AigcMcpClient>();
  const [deleteTarget, setDeleteTarget] = useState<AigcMcpClient>();
  const dirty = JSON.stringify([name, interfaceIds, operations]) !== baseline;
  const endpoint = `${window.location.origin}/api/v1/aigc/mcp`;
  const activeCount = clients.filter((client) => !client.revokedAt).length;

  useEffect(() => {
    if (loadState !== "loading") return;
    let active = true;
    void runApiTask(api.getAigcMcpClients, { operation: "加载 MCP 客户端" }).then((result) => {
      if (!active) return;
      if (result.status === "success") setClients(result.data.clients);
      setLoadState(result.status === "success" ? "ready" : "failed");
    });
    return () => { active = false; };
  }, [loadState, runApiTask]);
  useEffect(() => () => copyRequest.current?.abort(), []);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  useEffect(() => { onCountChange(activeCount); }, [activeCount, onCountChange]);
  useEffect(() => { if (createRequest) start(); }, [createRequest]);
  useEffect(() => {
    if (!open || !dirty) return;
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }
    function beforeNavigation(event: Event) {
      if (allowNavigation.current) return;
      event.preventDefault();
      setPendingRoute((event as CustomEvent<AppRoute>).detail);
    }
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener(NAVIGATION_BEFORE_EVENT, beforeNavigation);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener(NAVIGATION_BEFORE_EVENT, beforeNavigation);
    };
  }, [open, dirty]);

  /** 编辑回填历史授权，未开放或已删除接口仍显示，方便明确移除。 */
  function start(client?: AigcMcpClient) {
    setSelected(client);
    setName(client?.name ?? "");
    setInterfaceIds(client?.interfaceIds ?? []);
    setOperations(client?.operations ?? ALL_OPERATIONS);
    setBaseline(JSON.stringify([client?.name ?? "", client?.interfaceIds ?? [], client?.operations ?? ALL_OPERATIONS]));
    setQuery(""); setIssued(undefined); setCopied(undefined); setMessage(""); setOpen(true);
  }

  function close() { if (busy) return; if (dirty) setDiscard(true); else setOpen(false); }

  async function save() {
    if (busy || !online) return;
    setBusy(true); setMessage("");
    const input = { name: name.trim(), interfaceIds, operations };
    try {
      if (selected) {
        const result = await runApiTask(() => api.updateAigcMcpClient(selected.id, input), { operation: "更新 MCP 客户端授权" });
        if (result.status !== "success") return;
        setClients((current) => current.map((client) => client.id === selected.id ? result.data.client : client));
        setMessage("授权已更新，原 Key 继续使用");
      } else {
        const result = await runApiTask(() => api.createAigcMcpClient(input), { operation: "签发 MCP Key" });
        if (result.status !== "success") return;
        setClients((current) => [result.data.client, ...current]);
        setIssued({ id: result.data.client.id, token: result.data.token });
        setMessage("MCP Key 已签发");
      }
      setOpen(false);
    } finally { setBusy(false); }
  }

  /** 撤销或服务端确认不可取回后，同步清理对应的签发明文与复制提示。 */
  function disableCopy(id: string, revoked: boolean) {
    setIssued((current) => current?.id === id ? undefined : current);
    setCopied(undefined);
    setClients((current) => current.map((client) => client.id === id
      ? { ...client, canCopyKey: false, revokedAt: revoked ? new Date().toISOString() : client.revokedAt }
      : client));
  }

  async function readKey(id: string, signal: AbortSignal) {
    const result = await runApiTask(async () => {
      try {
        return await api.copyAigcMcpKey(id, signal);
      } catch (error) {
        if (error instanceof ApiClientError && (error.code === "MCP_CLIENT_NOT_FOUND" || error.code === "MCP_KEY_LEGACY")) {
          disableCopy(id, error.code === "MCP_CLIENT_NOT_FOUND");
        }
        throw error;
      }
    }, { operation: "读取 MCP Key" });
    if (result.status !== "success" || signal.aborted) throw new DOMException("取消写入", "AbortError");
    return result.data;
  }

  async function copyKey(id: string, token?: string) {
    if (copyRequest.current || busy) return;
    const controller = new AbortController();
    copyRequest.current = controller;
    const source = token ? "issued" : id;
    setCopying(source);
    setCopied(undefined);
    setMessage("");
    try {
      const result = await runApiTask(() => writeClipboard(token ?? readKey(id, controller.signal)), { operation: "写入 MCP Key 到剪贴板" });
      if (result.status === "success") setCopied(source);
    } finally {
      copyRequest.current = null;
      setCopying(undefined);
    }
  }

  function copyButton(id: string, enabled: boolean, token?: string) {
    const source = token ? "issued" : id;
    return <Button type="button" className="configuration-secondary-action"
      disabled={!enabled || (!token && !online) || busy} aria-disabled={!!copying} aria-busy={copying === source}
      onClick={() => void copyKey(id, token)}>
      <Copy size={14} aria-hidden="true" />
      <span aria-live="polite">{copying === source ? "复制中…" : copied === source ? "Key 已复制" : "复制 Key"}</span>
    </Button>;
  }

  async function revoke() {
    if (!revokeTarget || busy || !online) return;
    setBusy(true);
    try {
      const result = await runApiTask(() => api.revokeAigcMcpClient(revokeTarget.id), { operation: "撤销 MCP 客户端" });
      if (result.status !== "success") return;
      disableCopy(revokeTarget.id, true);
      setRevokeTarget(undefined); setMessage("MCP Key 已撤销");
    } finally { setBusy(false); }
  }

  /** 仅在服务端确认目标消失后移行，不能误清同名客户端刚签发的 Key。 */
  function removeClient(id: string) {
    setClients((current) => current.filter((client) => client.id !== id));
    setIssued((current) => current?.id === id ? undefined : current);
    setSelected((current) => current?.id === id ? undefined : current);
    setCopied(undefined);
  }

  async function confirmDelete() {
    if (!deleteTarget || busy || !online || copying) return;
    const { id } = deleteTarget;
    setBusy(true);
    setMessage("");
    try {
      const result = await runApiTask(async () => {
        try {
          await api.deleteAigcMcpClient(id);
        } catch (error) {
          // 即使随后刷新失败，也要保留服务端已确认的失效状态，并让统一通知展示原始错误。
          if (error instanceof ApiClientError) {
            if (error.code === "MCP_CLIENT_NOT_FOUND") removeClient(id);
            if (error.code === "MCP_CLIENT_DELETE_INCOMPLETE") disableCopy(id, true);
          }
          throw error;
        }
      }, { operation: "删除 MCP 客户端" });
      if (result.status === "success") {
        removeClient(id);
        setMessage("MCP 客户端已删除");
      } else if (result.status === "unexpected") {
        // 响应中断时操作可能已生效，只核对列表，不自动重发删除。
        const refreshed = await runApiTask(api.getAigcMcpClients, { operation: "核对 MCP 客户端状态" });
        if (refreshed.status === "success") {
          const current = refreshed.data.clients;
          setClients(current);
          setIssued((key) => current.some((client) => client.id === key?.id && !client.revokedAt) ? key : undefined);
        }
      }
    } finally {
      setDeleteTarget(undefined);
      setBusy(false);
      // 删除后原按钮可能已经卸载，键盘焦点回到列表标题。
      window.requestAnimationFrame(() => listHeading.current?.focus());
    }
  }

  const choices = [...interfaces, ...interfaceIds.filter((id) => !interfaces.some((item) => item.id === id)).map((id) => ({ id, name: `已删除接口（${id}）`, enabled: false, mcpPublishEnabled: false } as AigcInterfaceRecord))];
  const invalidSelected = choices.some((item) => interfaceIds.includes(item.id) && !item.mcpPublishEnabled);

  return <section aria-label="MCP 接入与授权">
    <div className="aigc-mcp-endpoint"><small className="aigc-config-eyebrow">STREAMABLE HTTP</small><h2>MCP 接入地址</h2><p>客户端使用 Bearer Key 访问已授权的生成接口。</p><div><code>{endpoint}</code><Button type="button" className="configuration-secondary-action" onClick={() => void runApiTask(() => writeClipboard(endpoint), { operation: "复制 MCP 接入地址" })}><Copy size={14} />复制地址</Button></div><small>Authorization: Bearer &lt;MCP Key&gt;</small></div>
    {message ? <p role="status" className="configuration-help">{message}</p> : null}
    {issued ? <div className="aigc-mcp-issued">
      <strong>新客户端的 Key</strong>
      <p>请将 Key 保存到客户端。隐藏后仍可从下方列表复制。</p>
      <div><code>{issued.token}</code>{copyButton(issued.id, true, issued.token)}
        <Button type="button" className="configuration-secondary-action" onClick={() => setIssued(undefined)}>已保存，隐藏</Button>
      </div>
    </div> : null}
    <header className="aigc-mcp-list-heading"><div><h2 ref={listHeading} tabIndex={-1}>客户端与 Key</h2><p>每个客户端独立授权。修改授权后仍使用原 Key，复制不会更换 Key。</p></div>{loadState === "failed"
      ? <Button disabled={!online} onClick={() => setLoadState("loading")}>重新加载客户端</Button>
      : <span>{loadState === "ready" ? `${activeCount} 个有效 Key` : "正在加载…"}</span>}</header>
    <div className="aigc-mcp-clients">
      {clients.map((client) => <article key={client.id} className="aigc-mcp-client">
        <span className="aigc-config-mark"><KeyRound size={18} /></span>
        <div>
          <div className="aigc-mcp-client__title"><h3>{client.name}</h3><span className={client.revokedAt ? "aigc-access-badge" : "aigc-access-badge is-enabled"}>{client.revokedAt ? "已撤销" : "有效"}</span></div>
          <p className="aigc-config-meta">签发于 {new Date(client.createdAt).toLocaleDateString("zh-CN")} · ID {client.id}</p>
          {!client.revokedAt && !client.canCopyKey ? <p className="configuration-help">历史 Key 无法再次复制。若已遗失，请签发新 Key 并更新客户端配置。</p> : null}
          <div className="aigc-mcp-grants">{client.interfaceIds.map((id) => { const item = interfaces.find((candidate) => candidate.id === id); const channel = channels.find((candidate) => candidate.id === item?.channelId); const unavailable = !item?.enabled || !item.mcpPublishEnabled || !channel?.enabled || channel.type !== item.protocol; return <span key={id}>{item?.name ?? "已删除接口"}{unavailable ? " · 当前不可用" : ""}</span>; })}</div><p className="aigc-config-meta">{client.operations.map((operation) => OPERATION_LABELS[operation]).join(" · ")}</p>
        </div>
        <div className="aigc-mcp-client__actions" role="group" aria-label={client.name}>
          {!client.revokedAt ? copyButton(client.id, client.canCopyKey) : null}
          <Button type="button" className="configuration-secondary-action" disabled={!!client.revokedAt || !online || !!copying || busy} onClick={() => start(client)}>编辑授权</Button>
          <Button variant="ghost" disabled={!!client.revokedAt || !online || !!copying || busy} onClick={() => setRevokeTarget(client)}>撤销</Button>
          <Button variant="danger" disabled={!online || !!copying || busy} onClick={() => setDeleteTarget(client)}>删除</Button>
        </div>
      </article>)}
      {loadState === "ready" && !clients.length ? <div className="aigc-config-empty"><KeyRound size={26} /><h3>尚未签发 MCP Key</h3><p>先开放一个接口，再为你的客户端创建授权。</p><Button variant="primary" type="button" className="configuration-primary-action" disabled={!online} onClick={() => start()}><Plus size={15} />签发新 Key</Button></div> : null}
    </div>
    <p className="aigc-mcp-security"><ShieldCheck size={16} />登录工作台后可复制受支持的有效 Key，请妥善保管。撤销会停用 Key 并保留记录，删除会永久移除客户端及其授权。</p>
    {open ? <AigcConfigDrawer title={selected ? `编辑授权 · ${selected.name}` : "签发 MCP Key"} description="指定此客户端可访问的接口，以及允许执行的操作。" busy={busy} onClose={close} footer={<><small>{selected ? "原 Key 继续使用" : "签发后可从列表复制"}</small><div><Button type="button" className="configuration-secondary-action" disabled={busy} onClick={close}>取消</Button><Button variant="primary" type="button" className="configuration-primary-action" disabled={busy || !online || loadState === "loading" || !name.trim() || !interfaceIds.length || !operations.length || invalidSelected || !!selected && !dirty} onClick={() => void save()}>{busy ? "正在保存…" : selected ? "保存授权" : "签发 Key"}</Button></div></>}>
      {selected ? <p className="aigc-config-info">保存后原 Key 将使用新的授权范围，无需重新签发。</p> : <p className="aigc-config-info">新客户端可从列表复制 Key，不继承其他客户端的任务或文件。签发不会撤销旧 Key。</p>}
      <FormField label="客户端名称">{(props) => <TextField {...props} aria-label="MCP 客户端名称" maxLength={80} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />}</FormField>
      <section className="aigc-config-form-section"><h3>可访问接口 <small>已选择 {interfaceIds.length} 个</small></h3><SearchField label="搜索授权接口" className="aigc-config-search" placeholder="搜索接口名称" value={query} onChange={setQuery} /><div className="aigc-mcp-choices">{choices.filter((item) => item.name.toLowerCase().includes(query.toLowerCase())).map((item) => { const selectedId = interfaceIds.includes(item.id); const channel = channels.find((candidate) => candidate.id === item.channelId); return <label key={item.id}><Checkbox aria-label={`授权 ${item.name}`} disabled={busy || !item.mcpPublishEnabled && !selectedId} checked={selectedId} onChange={(event) => setInterfaceIds((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id))} /><div><strong>{item.name}</strong><small>{channel?.name ?? "无可用渠道"}{!item.enabled || !channel?.enabled ? " · 当前不可调用" : ""}</small></div><span className={item.mcpPublishEnabled ? "aigc-access-badge is-mcp" : "aigc-access-badge"}>{item.mcpPublishEnabled ? "已开放" : "未开放 MCP"}</span></label>; })}</div><p className="configuration-help">未开放 MCP 的接口需先在接口配置中开启；历史授权可取消勾选并移除。</p></section>
      <section className="aigc-config-form-section"><h3>允许操作</h3><div className="aigc-mcp-operations">{ALL_OPERATIONS.map((operation) => <label key={operation}><Checkbox checked={operations.includes(operation)} disabled={busy} onChange={(event) => setOperations((current) => event.target.checked ? [...current, operation] : current.filter((item) => item !== operation))} /><span>{OPERATION_LABELS[operation]}<small>{operation}</small></span></label>)}</div></section>
    </AigcConfigDrawer> : null}
    {discard ? <ConfirmDialog title="放弃未保存授权？" description="当前 MCP 授权修改尚未保存。" confirmLabel="放弃修改" destructive={false} onCancel={() => setDiscard(false)} onConfirm={() => { setDiscard(false); setOpen(false); }} /> : null}
    {pendingRoute ? <ConfirmDialog title="离开并放弃授权修改？" description="当前 MCP 授权修改尚未保存。" confirmLabel="离开页面" destructive={false} onCancel={() => setPendingRoute(undefined)} onConfirm={() => { allowNavigation.current = true; navigateTo(pendingRoute); setPendingRoute(undefined); window.queueMicrotask(() => { allowNavigation.current = false; }); }} /> : null}
    {deleteTarget ? <ConfirmDialog
      title="删除 MCP 客户端？"
      description={<span className="aigc-mcp-delete-target">“{deleteTarget.name}”（{deleteTarget.revokedAt ? "已撤销" : "有效"}）<br />客户端 ID {deleteTarget.id}</span>}
      confirmLabel="确认删除"
      confirmDisabled={!online}
      busy={busy}
      onCancel={() => setDeleteTarget(undefined)}
      onConfirm={() => void confirmDelete()}
    >
      {!deleteTarget.revokedAt && <p>原 Key 将立即失效，依赖它的应用将无法继续调用接口或下载产物。</p>}
      <p>客户端及其授权删除后不可恢复。已提交的任务会继续执行，历史任务和关联文件将保留。未被任务引用的临时上传将被清理。</p>
    </ConfirmDialog> : null}
    {revokeTarget ? <ConfirmDialog title={`撤销“${revokeTarget.name}”？`} description="撤销后该客户端无法继续调用 MCP 或下载产物。" confirmLabel="撤销 Key" busy={busy} onCancel={() => setRevokeTarget(undefined)} onConfirm={() => void revoke()} /> : null}
  </section>;
}
