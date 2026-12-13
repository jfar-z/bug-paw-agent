import { Copy, Workflow, Play, History, FolderOpen, SlidersHorizontal, X } from "lucide-react";
import { IconButton } from "../ui/controls";
import { SecondarySidebarHeader } from "../ui/sidebar-header";
import type { AppRoute } from "../router";

/** 快速跳转复用工作流二级目录。 */
export const workflowItems = [
  { page: "workflows", label: "工作流列表", icon: Workflow },
  { page: "workflow-run", label: "运行工作流", icon: Play },
  { page: "workflow-templates", label: "运行模板", icon: Copy },
  { page: "workflow-history", label: "运行记录", icon: History },
  { page: "workflow-semaphores", label: "信号量管理", icon: SlidersHorizontal },
  { page: "workflow-files", label: "工作流文件管理", icon: FolderOpen },
] as const;

/** 复用现有二级导航容器，保证三主题、宽度和移动抽屉行为一致。 */
export function WorkflowSidebar({
  route,
  open,
  onClose,
  onNavigate,
}: {
  route: AppRoute;
  open: boolean;
  onClose: () => void;
  onNavigate: (route: AppRoute) => boolean | void;
}) {
  const current = route.page === "workflow-editor" ? "workflows" : route.page;
  return (
    <aside className={`aigc-workbench-sidebar${open ? " is-open" : ""}`}>
      <SecondarySidebarHeader
        eyebrow="WORKFLOWS"
        title="工作流"
        actions={
          <IconButton
            className="aigc-workbench-sidebar__close"
            label="关闭工作流导航"
            onClick={onClose}
          >
            <X />
          </IconButton>
        }
      />
      <nav className="aigc-workbench-nav" aria-label="工作流导航">
        <p>编排与执行</p>
        {workflowItems.map(({ page, label, icon: Icon }) => (
          <button
            type="button"
            key={page}
            className={current === page ? "is-active" : undefined}
            aria-current={current === page ? "page" : undefined}
            onClick={() => { if (onNavigate({ page }) !== false) onClose(); }}
          >
            <Icon size={17} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </aside>
  );
}
