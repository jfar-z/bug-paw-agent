import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkbenchShell } from "./workbench-shell";

/** 快速跳转必须走原路由回调，保留业务详情的选中状态和离开守卫。 */
describe("工作台快速跳转", () => {
  it("按快捷键搜索跨域同名项，中文输入期间不提交", () => {
    const navigate = vi.fn(() => false);
    render(<WorkbenchShell route={{ page: "workflow-editor", workflowId: "sample" }} theme="bug"
      onNavigate={navigate} onThemeChange={vi.fn()} onLogout={vi.fn()}><div /></WorkbenchShell>);
    expect(screen.getByRole("button", { name: "工作流列表" })).toHaveAttribute("aria-current", "page");
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const dialog = within(screen.getByRole("dialog", { name: "快速跳转" }));
    const input = dialog.getByRole("textbox");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "运行模板" } });
    expect(dialog.getAllByRole("button", { name: /运行模板/ })).toHaveLength(2);
    fireEvent.change(input, { target: { value: "工作流 运行模板" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledWith({ page: "workflow-templates" });
    expect(screen.getByRole("button", { name: "工作流" })).toHaveAttribute("aria-current", "page");
  });

  it("连续筛选保留按钮节点、重置滚动，键盘跳过隐藏的结果", () => {
    const navigate = vi.fn();
    render(<WorkbenchShell route={{ page: "chat" }} theme="light" onNavigate={navigate}
      onThemeChange={vi.fn()} onLogout={vi.fn()}><div /></WorkbenchShell>);
    fireEvent.click(screen.getByRole("button", { name: "快速跳转" }));
    const dialog = within(screen.getByRole("dialog"));
    const search = dialog.getByRole("textbox");
    const providers = dialog.getByRole("button", { name: /模型与凭证/ });
    const results = providers.closest(".quick-navigation__results")!;
    results.scrollTop = 200;
    fireEvent.change(search, { target: { value: "不存在的分类" } });
    expect(results.scrollTop).toBe(0);
    expect(providers).not.toBeVisible();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: "模型" } });
    expect(dialog.getByRole("button", { name: /模型与凭证/ })).toBe(providers);
    fireEvent.keyDown(search, { key: "ArrowUp" });
    expect(providers).toHaveFocus();
    fireEvent.keyDown(providers, { key: "ArrowDown" });
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(navigate).toHaveBeenCalledWith({ page: "providers" });
  });

  it("从 AIGC 详情打开，支持无匹配、方向键和配置跳转", () => {
    const navigate = vi.fn();
    render(<WorkbenchShell route={{ page: "aigc-task-detail", taskId: "sample" }} theme="dark"
      onNavigate={navigate} onThemeChange={vi.fn()} onLogout={vi.fn()}><div /></WorkbenchShell>);
    expect(screen.getByRole("button", { name: "任务" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("button", { name: "快速跳转" }));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "没有该路由" } });
    expect(screen.getByText("没有匹配的页面")).toBeVisible();
    fireEvent.change(input, { target: { value: "模型与凭证" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const result = screen.getByRole("button", { name: /模型与凭证/ });
    expect(result).toHaveFocus();
    fireEvent.click(result);
    expect(navigate).toHaveBeenCalledWith({ page: "providers" });
  });
});
