import { Search, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { configurationGroups } from "../configuration-navigation";
import type { AppRoute } from "../router";
import { Button, IconButton, TextField } from "../ui/controls";
import { Dialog } from "../ui/dialog";
import { aigcItems } from "./aigc-workbench-sidebar";
import { workflowItems } from "./workflow-sidebar";

interface Destination {
  label: string;
  icon: LucideIcon;
  route: AppRoute;
}

interface QuickNavigationProps {
  primary: Destination[];
  onNavigate: (route: AppRoute) => boolean | void;
}

/** 跳转只索引现有页面，不读取会话、凭证或工作区文件。 */
export function QuickNavigation({ primary, onNavigate }: QuickNavigationProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      if (document.querySelector('dialog[open], [aria-modal="true"], [contenteditable="true"]:focus')) return;
      event.preventDefault();
      setOpen(true);
    }
    document.addEventListener("keydown", handleShortcut);
    return () => document.removeEventListener("keydown", handleShortcut);
  }, []);

  function close() {
    setQuery("");
    setOpen(false);
  }

  function go(route: AppRoute) {
    // 关闭搜索后把导航交回原路由，未保存确认框继续由业务页负责。
    close();
    onNavigate(route);
  }

  const trigger = <IconButton label="快速跳转" title="快速跳转 (Ctrl / ⌘ K)" className="icon-button"
    aria-keyshortcuts="Control+k Meta+k" aria-haspopup="dialog" onClick={() => setOpen(true)}><Search /></IconButton>;
  if (!open) return trigger;

  const terms = query.toLowerCase().trim().split(/\s+/);
  const results = [
    ...primary.map(item => ({ ...item, group: "工作台" })),
    ...aigcItems.slice(1).map(({ page, label, icon }) => ({ group: "AIGC", route: { page }, label, icon })),
    ...workflowItems.slice(1).map(({ page, label, icon }) => ({ group: "工作流", route: { page }, label, icon })),
    ...configurationGroups.flatMap(group => group.entries.map(entry => ({
      group: "配置中心", label: entry.title, icon: entry.icon, route: entry.route,
    }))),
  ].filter(item => terms.every(term => [item.label, item.group, item.route.page].join(" ").toLowerCase().includes(term)));

  // 移出移动端抽屉，避免隐藏的导航和局部反色令牌影响原生模态框。
  return <>{trigger}{createPortal(
    <Dialog title="快速跳转" className="quick-navigation" onClose={close}>
      <div onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("input, button")];
        const index = controls.indexOf(document.activeElement as HTMLElement);
        if (event.key === "Enter" && index === 0 && results[0]) {
          event.preventDefault();
          go(results[0].route);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          controls[(index + step + controls.length) % controls.length].focus();
        }
      }}>
        <TextField data-initial-focus aria-label="搜索工作台页面" value={query} placeholder="输入页面名称，回车打开首项"
          onChange={event => setQuery(event.target.value)} />
        <div className="quick-navigation__results" key={query}>
          {results.map(({ label, icon: Icon, route, group }) => (
            <Button variant="ghost" key={route.page} onClick={() => go(route)}>
              <Icon aria-hidden="true" />{label}<small>{group}</small>
            </Button>
          ))}
          {!results.length && <p role="status">没有匹配的页面</p>}
        </div>
      </div>
    </Dialog>, document.body,
  )}</>;
}
