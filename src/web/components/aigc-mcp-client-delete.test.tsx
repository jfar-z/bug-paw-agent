import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiTaskProvider } from "../api-task-provider";
import { ErrorToastProvider } from "../error-toast-provider";
import { AigcMcpClientManager } from "./aigc-mcp-client-manager";

const base = "/api/v1/aigc/mcp/clients";
const first = {
  id: "target/1", name: "同名客户端", interfaceIds: ["removed"], operations: ["get"],
  createdAt: "2026-12-01", canCopyKey: true,
};
const second = { ...first, id: "other" };
const revoked = { ...first, revokedAt: "2026-12-02", canCopyKey: false };

function failure(code: string, message: string, status = 500) {
  return Response.json({ error: { code, message, requestId: "delete-request" } }, { status });
}

/** 经过实际 Web Client 和统一错误通知，只替换网络传输。 */
async function setup(clients = [first]) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ clients }));
  vi.stubGlobal("fetch", fetchMock);
  render(<ErrorToastProvider><ApiTaskProvider onAuthenticationRequired={vi.fn()}>
    <AigcMcpClientManager interfaces={[]} channels={[]} createRequest={0} onCountChange={vi.fn()} />
  </ApiTaskProvider></ErrorToastProvider>);
  await screen.findAllByRole("article");
  return fetchMock;
}

const button = (name: string) => screen.getByRole("button", { name });
const openDelete = () => fireEvent.click(screen.getAllByRole("button", { name: "删除" })[0]);
const confirm = () => fireEvent.click(button("确认删除"));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("删除 MCP 客户端", () => {
  it("同名按 ID 区分，取消不发送，离线和提交中禁止确认，204 后只移除目标", async () => {
    const requests = await setup([first, second]);
    openDelete();
    const dialog = screen.getByRole("dialog");
    for (const word of [first.name, first.id, "有效", "立即失效", "下载", "不可恢复", "历史任务", "文件"]) {
      expect(dialog).toHaveTextContent(word);
    }
    expect(button("取消")).toHaveFocus();
    fireEvent.click(button("取消"));
    expect(requests).toHaveBeenCalledTimes(1);
    openDelete();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    expect(button("确认删除")).toBeDisabled();
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    let complete!: (response: Response) => void;
    requests.mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve; }));
    confirm();
    expect(button("确认删除")).toBeDisabled();
    confirm();
    expect(requests).toHaveBeenCalledTimes(2);
    expect(requests.mock.lastCall).toEqual([base + "/target%2F1/delete", expect.objectContaining({ method: "POST" })]);
    expect(requests.mock.lastCall?.[1]?.body).toBeUndefined();
    expect(screen.getByText("2 个有效 Key")).toBeInTheDocument();
    expect(screen.queryByText("MCP 客户端已删除")).toBeNull();
    complete(new Response(null, { status: 204 }));
    expect(await screen.findByText("MCP 客户端已删除")).toBeInTheDocument();
    expect(screen.getByText("1 个有效 Key")).toBeInTheDocument();
    expect(screen.getByRole("article")).toHaveTextContent(second.id);
  });

  it("撤销保留行，删除已撤销记录不重复扣减计数，最后一行消失后可签发", async () => {
    const requests = await setup();
    requests.mockImplementation(async () => new Response(null, { status: 204 }));
    fireEvent.click(button("撤销"));
    fireEvent.click(button("撤销 Key"));
    await screen.findByText("已撤销");
    expect(requests.mock.lastCall?.[1]?.method).toBe("DELETE");
    expect(screen.getByText("0 个有效 Key")).toBeInTheDocument();
    openDelete();
    expect(screen.getByRole("dialog")).toHaveTextContent("已撤销");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("立即失效");
    confirm();
    await screen.findByText("尚未签发 MCP Key");
    expect(screen.getByText("0 个有效 Key")).toBeInTheDocument();
    expect(button("签发新 Key")).toBeEnabled();
  });

  it("已失效但未删完时即使同步失败也不能继续编辑或复制，可重试删除", async () => {
    const requests = await setup();
    requests.mockResolvedValueOnce(failure("MCP_CLIENT_DELETE_INCOMPLETE", "MCP Key 已失效，删除授权记录失败"))
      .mockRejectedValueOnce(new TypeError("连接中断"));
    openDelete();
    confirm();
    await screen.findByText("MCP Key 已失效，删除授权记录失败");
    await screen.findByText(/连接中断/, { selector: "p" });
    expect(screen.queryByText("MCP 客户端已删除")).toBeNull();
    expect(screen.getByRole("article")).toHaveTextContent("已撤销");
    expect(button("编辑授权")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "复制 Key" })).toBeNull();
    const alert = screen.getByRole("group", { name: "删除 MCP 客户端失败" });
    expect(alert).toHaveTextContent("删除 MCP 客户端失败");
    fireEvent.click(within(alert).getByRole("button", { name: "查看错误详情" }));
    expect(screen.getByText("delete-request")).toBeInTheDocument();
    expect(screen.getAllByText(/MCP_CLIENT_DELETE_INCOMPLETE/).length).toBeGreaterThan(0);
    requests.mockResolvedValueOnce(new Response(null, { status: 204 }));
    openDelete();
    confirm();
    await screen.findByText("MCP 客户端已删除");
  });

  it("旧页面遇到 404 同步同名替代行，不报告删除成功", async () => {
    const requests = await setup();
    requests.mockResolvedValueOnce(failure("MCP_CLIENT_NOT_FOUND", "MCP 客户端已不存在", 404))
      .mockResolvedValueOnce(Response.json({ clients: [second] }));
    openDelete();
    confirm();
    await screen.findByText("MCP 客户端已不存在");
    await screen.findByText(/other/);
    expect(screen.getByRole("article")).not.toHaveTextContent(first.id);
    expect(screen.queryByText("MCP 客户端已删除")).toBeNull();
  });

  it("仅受理但未确认完成时保留服务端仍有效的记录", async () => {
    const requests = await setup();
    requests.mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ clients: [first] }));
    openDelete();
    confirm();
    await screen.findByText(/HTTP 202/, { selector: "p" });
    expect(screen.getByText("1 个有效 Key")).toBeInTheDocument();
    expect(button("编辑授权")).toBeEnabled();
    expect(screen.queryByText("MCP 客户端已删除")).toBeNull();
  });

  it("删除响应中断后以服务端列表为准，不显示成功", async () => {
    const requests = await setup();
    requests.mockRejectedValueOnce(new TypeError("连接中断"))
      .mockResolvedValueOnce(Response.json({ clients: [revoked] }));
    openDelete();
    confirm();
    await screen.findByText(/连接中断/, { selector: "p" });
    await screen.findByText("已撤销");
    expect(button("删除")).toBeEnabled();
    expect(screen.queryByText("MCP 客户端已删除")).toBeNull();
  });
});
