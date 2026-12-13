import { Activity, Copy, Boxes, FolderOpen, GalleryHorizontalEnd, GitFork, LayoutDashboard, Scissors, WandSparkles, X } from "lucide-react";
import { Fragment } from "react";
import { IconButton } from "../ui/controls";
import { SecondarySidebarHeader } from "../ui/sidebar-header";
import type { AppRoute } from "../router";

export const AIGC_NAVIGATION_TOGGLE_EVENT = "pi-agent:toggle-aigc-navigation";

/** 快速跳转和侧栏使用相同的页面名与顺序。 */
export const aigcItems = [
  { page: "aigc-overview", label: "概览", icon: LayoutDashboard },
  { page: "aigc-run", label: "创作与运行", icon: WandSparkles },
  { page: "aigc-templates", label: "运行模板", icon: Copy },
  { page: "aigc-interfaces", label: "接口", icon: Boxes },
  { page: "aigc-tasks", label: "任务", icon: Activity },
  { page: "aigc-outputs", label: "产物查看", icon: GalleryHorizontalEnd },
  { page: "aigc-media-editor", label: "轻剪辑", icon: Scissors },
  { page: "aigc-public-directory", label: "公开目录", icon: FolderOpen },
  { page: "aigc-workflows", label: "ComfyUI 工作流", icon: GitFork },
] as const;

interface AigcWorkbenchSidebarProps {
  route: AppRoute;
  open: boolean;
  onClose: () => void;
  onNavigate: (route: AppRoute) => boolean | void;
}

/**
 * 展示 AIGC 工作台二级目录；渠道连接继续保留在配置中心。
 */
export function AigcWorkbenchSidebar({ route, open, onClose, onNavigate }: AigcWorkbenchSidebarProps) {
  const go = (nextRoute: AppRoute) => {
    if (onNavigate(nextRoute) !== false) onClose();
  };

  const current = route.page === "aigc-interface-detail" ? "aigc-interfaces"
    : route.page === "aigc-task-detail" ? "aigc-tasks"
    : route.page === "aigc-workflow-detail" ? "aigc-workflows" : route.page;

  return (
    <aside className={open ? "aigc-workbench-sidebar is-open" : "aigc-workbench-sidebar"}>
      <SecondarySidebarHeader
        className="aigc-workbench-sidebar__header"
        eyebrow="AIGC WORKBENCH"
        title="AIGC 工作台"
        actions={<IconButton className="aigc-workbench-sidebar__close" label="关闭 AIGC 导航" onClick={onClose}>
          <X />
        </IconButton>}
      />

      <nav className="aigc-workbench-nav" aria-label="AIGC 工作台导航">
        <p>工作台</p>
        {aigcItems.map(({ page, label, icon: Icon }) => (
          <Fragment key={page}>
            {page === "aigc-workflows" && <p>编排</p>}
            <button type="button" className={current === page ? "is-active" : undefined}
              aria-current={current === page ? "page" : undefined} onClick={() => go({ page })}>
              <Icon size={17} aria-hidden="true" />
              <span>{label}</span>
            </button>
          </Fragment>
        ))}
      </nav>

      <footer className="aigc-workbench-sidebar__footer">
        <Activity size={15} aria-hidden="true" />
        <span><strong>连接状态按渠道检测</strong><small>前往创作页检查 ComfyUI 就绪度</small></span>
      </footer>
    </aside>
  );
}
