import { LayoutDashboard, X } from "lucide-react";
import { IconButton } from "../ui/controls";
import { SecondarySidebarHeader } from "../ui/sidebar-header";
import { Fragment } from "react";
import { configurationGroups } from "../configuration-navigation";
import type { AppRoute } from "../router";

interface ConfigurationSidebarProps {
  route: AppRoute;
  open: boolean;
  onClose: () => void;
  onNavigate: (route: AppRoute) => boolean | void;
}

/**
 * 展示配置中心二级目录；尚未接入的模块明确标记为后续阶段。
 */
export function ConfigurationSidebar({ route, open, onClose, onNavigate }: ConfigurationSidebarProps) {
  const go = (nextRoute: AppRoute) => {
    if (onNavigate(nextRoute) !== false) onClose();
  };
  const agentActive = route.page === "agents" || route.page === "agent-detail";

  return (
    <aside className={open ? "configuration-sidebar is-open" : "configuration-sidebar"}>
      <SecondarySidebarHeader
        className="configuration-sidebar__header"
        eyebrow="SETTINGS"
        title="配置中心"
        actions={<IconButton className="configuration-sidebar__close" label="关闭配置导航" onClick={onClose}>
          <X />
        </IconButton>}
      />

      <nav className="configuration-nav" aria-label="配置中心导航">
        <p>工作区</p>
        <button type="button" className={route.page === "configuration-overview" ? "is-active" : undefined} aria-current={route.page === "configuration-overview" ? "page" : undefined} onClick={() => go({ page: "configuration-overview" })}><LayoutDashboard size={17} aria-hidden="true" /><span>概览</span></button>
        {configurationGroups.map((group, index) => <Fragment key={group.title}>
          {index > 0 ? <p>{group.title}</p> : null}
          {group.entries.map((entry) => {
            const Icon = entry.icon;
            const active = entry.key === "agents" ? agentActive : route.page === entry.route.page;
            return <button key={entry.key} type="button" className={active ? "is-active" : undefined} aria-current={active ? "page" : undefined} onClick={() => go(entry.route)}><Icon size={17} aria-hidden="true" /><span>{entry.title}</span></button>;
          })}
        </Fragment>)}
      </nav>

    </aside>
  );
}
