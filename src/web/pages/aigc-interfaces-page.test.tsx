import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { ApiTaskProvider } from "../api-task-provider";
import { ErrorToastProvider } from "../error-toast-provider";
import { AigcInterfacesPage } from "./aigc-interfaces-page";

const interfaces = [
  { id: "i1", name: "图片生成", description: "", protocol: "openai", capability: "text-to-image", channelId: "c1", enabled: true, mcpPublishEnabled: true, toolPublishEnabled: false, config: { model: "image-model" }, createdAt: "2026-10-08", updatedAt: "2026-10-08" },
  { id: "i2", name: "图片编辑", description: "", protocol: "openai", capability: "image-edit", channelId: "c1", enabled: true, mcpPublishEnabled: true, toolPublishEnabled: false, config: { model: "edit-model" }, createdAt: "2026-10-08", updatedAt: "2026-10-08" },
];
const client = { canCopyKey: true, id: "key-1", name: "设计助手", interfaceIds: ["i1"], operations: ["list", "run"], createdAt: "2026-10-08" };

/** 使用统一 API 请求和错误弹窗验证真实交互，不生成上游任务。 */
function setup(failSave = false) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/aigc/mcp/clients/key-1") && init?.method === "PATCH") {
      if (failSave) return new Response(JSON.stringify({ error: { code: "MCP_CLIENT_NOT_FOUND", message: "MCP 客户端不存在或已撤销", requestId: "scope-request" } }), { status: 404 });
      return new Response(JSON.stringify({ client: { ...client, ...JSON.parse(String(init.body)) } }));
    }
    if (url.endsWith("/aigc/mcp/clients")) return new Response(JSON.stringify({ clients: [client] }));
    if (url.endsWith("/aigc/interfaces/i1") && init?.method === "PATCH") return new Response(JSON.stringify({ ...interfaces[0], ...JSON.parse(String(init.body)) }));
    if (url.endsWith("/aigc/interfaces")) return new Response(JSON.stringify({ revision: "r1", interfaces }));
    if (url.endsWith("/aigc/channels")) return new Response(JSON.stringify({ channels: [{ id: "c1", name: "图片渠道", type: "openai", enabled: true }] }));
    if (url.endsWith("/aigc/workflows")) return new Response(JSON.stringify({ workflows: [] }));
    return new Response("{}");
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<ErrorToastProvider><ApiTaskProvider onAuthenticationRequired={vi.fn()}><AigcInterfacesPage /></ApiTaskProvider></ErrorToastProvider>);
  return fetchMock;
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** 等待客户端摘要加载后再模拟单行复制响应。 */
async function openClients() {
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { onLine: true, clipboard: { writeText } });
  const fetchMock = setup();
  await screen.findByRole("button", { name: "编辑接口 图片生成" });
  fireEvent.click(screen.getByRole("tab", { name: /MCP 接入与授权/ }));
  const copy = await screen.findByRole("button", { name: "复制 Key" });
  return { fetchMock, writeText, copy };
}

describe("接口配置与 MCP 授权", () => {
  it("按 ID 编码发送同源空 POST，拒绝缺少令牌的成功响应", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ token: "example" })).mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", request);
    await expect(api.copyAigcMcpKey("a/b")).resolves.toBe("example");
    expect(request).toHaveBeenCalledWith("/api/v1/aigc/mcp/clients/a%2Fb/copy-key", expect.objectContaining({ method: "POST", credentials: "same-origin" }));
    expect(request.mock.calls[0][1].body).toBeUndefined();
    await expect(api.copyAigcMcpKey("b")).rejects.toMatchObject({ code: "API_RESPONSE_INVALID" });
  });

  it("仅点击时读取，完成写入后才提示成功，期间阻止重复复制、撤销和删除", async () => {
    const { fetchMock, writeText, copy } = await openClients();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/copy-key"))).toBe(false);
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => { complete = resolve; });
    writeText.mockReturnValueOnce(pending);
    fetchMock.mockResolvedValueOnce(Response.json({ token: "sample-one" }));
    fireEvent.click(copy);
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("sample-one"));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/key-1/copy-key"))).toHaveLength(1);
    expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除" })).toBeDisabled();
    expect(screen.queryByText("Key 已复制")).toBeNull();
    complete();
    expect(await screen.findByText("Key 已复制")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("sample-one");
  });

  it("区分读取和写入失败，保留安全诊断并允许重试", async () => {
    const { fetchMock, writeText, copy } = await openClients();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: "MCP_KEY_STORAGE_FAILED", message: "解密校验失败", requestId: "copy-request" } }, { status: 500 }));
    fireEvent.click(copy);
    const notice = await screen.findByRole("group", { name: "读取 MCP Key失败" });
    fireEvent.click(within(notice).getByRole("button", { name: "查看错误详情" }));
    expect(notice).toHaveTextContent("copy-request");
    expect(notice).toHaveTextContent("MCP_KEY_STORAGE_FAILED");
    expect(writeText).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () => Response.json({ token: "sample-two" }));
    writeText.mockRejectedValueOnce(new DOMException("sample-two", "NotAllowedError"));
    fireEvent.click(copy);
    expect(await screen.findByRole("group", { name: "写入 MCP Key 到剪贴板失败" })).toHaveTextContent("浏览器拒绝");
    expect(document.body).not.toHaveTextContent("sample-two");
    expect(screen.queryByText("Key 已复制")).toBeNull();
    fireEvent.click(copy);
    expect(await screen.findByText("Key 已复制")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it.each(["MCP_CLIENT_NOT_FOUND", "MCP_KEY_LEGACY"])("旧页面按服务端 %s 更新操作入口", async (code) => {
    const { fetchMock, writeText, copy } = await openClients();
    const legacy = code === "MCP_KEY_LEGACY";
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code, message: "无法取回该客户端的 Key", requestId: "obsolete" } }, { status: legacy ? 409 : 404 }));
    fireEvent.click(copy);
    await screen.findByRole("group", { name: "读取 MCP Key失败" });
    expect(writeText).not.toHaveBeenCalled();
    if (legacy) {
      expect(copy).toBeDisabled();
      expect(screen.getByText(/历史 Key 无法再次复制/)).toBeVisible();
      expect(screen.getByRole("button", { name: "编辑授权" })).toBeEnabled();
    } else {
      expect(copy).not.toBeInTheDocument();
      expect(screen.getByText("已撤销")).toBeVisible();
    }
  });

  it("列表默认不进入编辑，新建与编辑明确区分且关闭时保护未保存修改", async () => {
    const fetchMock = setup();
    await screen.findByRole("button", { name: "编辑接口 图片生成" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "新增接口" }));
    expect(screen.getByRole("heading", { name: "新增接口" })).toBeInTheDocument();
    expect(screen.getByLabelText("AIGC 接口名称")).toHaveValue("");
    expect(screen.getByRole("button", { name: "创建接口" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("AIGC 接口名称"), { target: { value: "尚未保存" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭编辑" }));
    expect(screen.getByRole("heading", { name: "放弃未保存修改？" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑接口 图片生成" }));
    expect(screen.getByRole("heading", { name: "编辑 · 图片生成" })).toBeInTheDocument();
    expect(screen.getByLabelText("AIGC 接口名称")).toHaveValue("图片生成");
    fireEvent.change(screen.getByLabelText("AIGC 接口名称"), { target: { value: "修改后的接口" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(true));
    expect(JSON.parse(String(fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/interfaces/i1") && init?.method === "PATCH")?.[1]?.body))).toMatchObject({ revision: "r1", name: "修改后的接口" });
    expect(await screen.findByText("接口修改已保存")).toBeInTheDocument();
  });

  it("已签发 Key 回填授权，通过 PATCH 新增接口且不重新签发", async () => {
    const fetchMock = setup();
    await screen.findByRole("button", { name: "编辑接口 图片生成" });
    fireEvent.click(screen.getByRole("tab", { name: /MCP 接入与授权/ }));
    fireEvent.click(await screen.findByRole("button", { name: "编辑授权" }));
    expect(screen.getByRole("heading", { name: "编辑授权 · 设计助手" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "授权 图片生成" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "授权 图片编辑" }));
    fireEvent.click(screen.getByRole("button", { name: "保存授权" }));
    expect(await screen.findByText("授权已更新，原 Key 继续使用")).toBeInTheDocument();
    const patch = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith("/mcp/clients/key-1") && init?.method === "PATCH");
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ name: "设计助手", interfaceIds: ["i1", "i2"], operations: ["list", "run"] });
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("授权保存失败保留表单并展示具体错误及请求标识", async () => {
    setup(true);
    await screen.findByRole("button", { name: "编辑接口 图片生成" });
    fireEvent.click(screen.getByRole("tab", { name: /MCP 接入与授权/ }));
    fireEvent.click(await screen.findByRole("button", { name: "编辑授权" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "授权 图片编辑" }));
    fireEvent.click(screen.getByRole("button", { name: "保存授权" }));
    expect(await screen.findByText("MCP 客户端不存在或已撤销")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByRole("checkbox", { name: "授权 图片编辑" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "查看错误详情" }));
    expect(screen.getByText("scope-request")).toBeInTheDocument();
  });
});
