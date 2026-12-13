import { Search, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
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

  const destinations = [
    ...primary.map(item => ({ ...item, group: "工作台" })),
    ...aigcItems.slice(1).map(({ page, label, icon }) => ({ group: "AIGC", route: { page }, label, icon })),
    ...workflowItems.slice(1).map(({ page, label, icon }) => ({ group: "工作流", route: { page }, label, icon })),
    ...configurationGroups.flatMap(group => group.entries.map(entry => ({
      group: "配置中心", label: entry.title, icon: entry.icon, route: entry.route,
    }))),
  ];

  // 移出移动端抽屉，避免隐藏的导航和局部反色令牌影响原生模态框。
  return <>{trigger}{createPortal(
    <Dialog title="快速跳转" className="quick-navigation" onClose={close}>
      <NavigationSearch items={destinations.map(({ label, icon: Icon, route, group }) => ({
        page: route.page,
        search: [label, group, route.page].join(" ").toLowerCase(),
        button: <Button variant="ghost" onClick={() => go(route)}>
          <Icon aria-hidden="true" />{label}<small>{group}</small>
        </Button>,
      }))} />
    </Dialog>, document.body,
  )}</>;
}

/** 输入时只更新匹配项的可见性，复用打开弹窗时生成的按钮和图标。 */
function NavigationSearch({ items }: {
  items: { page: string; search: string; button: ReactNode }[];
}) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = items.map(item => terms.every(term => item.search.includes(term)));

  return (
    <div onKeyDown={event => {
      if (event.nativeEvent.isComposing || !["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
      // 隐藏的结果仍驻留在列表中，键盘操作只遍历当前可见项。
      const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("input, div:not([hidden]) > button")];
      const index = controls.indexOf(document.activeElement as HTMLElement);
      if (event.key === "Enter") {
        if (index === 0) {
          event.preventDefault();
          controls[1]?.click();
        }
        return;
      }
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      controls[(index + step + controls.length) % controls.length].focus();
    }}>
      <TextField data-initial-focus aria-label="搜索工作台页面" value={query} placeholder="输入页面名称，回车打开首项"
        onChange={event => {
          setQuery(event.target.value);
          if (list.current) list.current.scrollTop = 0;
        }} />
      <div className="quick-navigation__results" ref={list}>
        {items.map((item, index) => <div key={item.page} hidden={!matches[index]}>{item.button}</div>)}
        {!matches.includes(true) && <p role="status">没有匹配的页面</p>}
      </div>
    </div>
  );
}
