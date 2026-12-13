// @vitest-environment node
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

/** 保护配置目录与文件浏览器边界，避免重构样式回流首屏或删除工作区规则。 */
describe("资源页面样式加载边界", () => {
  it("资源配置样式只从懒加载页面进入，不加载文件浏览器整份 CSS", async () => {
    const [app, main, page] = await Promise.all(["src/web/app.tsx", "src/web/main.tsx", "src/web/pages/resources-page.tsx"].map((path) => readFile(path, "utf8")));
    expect(app).toContain('lazy(() => import("./pages/resources-page")');
    expect(page).toContain('import "../resource-catalog.css"');
    expect(page).not.toContain('import "../resources.css"');
    expect(main).not.toContain("resource-catalog.css");
    expect(app).not.toContain("resource-catalog.css");
  });
  it("文件浏览器仍保留独立空态、手机预览及快捷抽屉布局", async () => {
    const [page, css] = await Promise.all(["src/web/pages/workspace-resources-page.tsx", "src/web/resources.css"].map((path) => readFile(path, "utf8")));
    expect(page).toContain('import "../resources.css"');
    for (const selector of [".workspace-resources-page__empty-state", ".workspace-file-preview", ".quick-workspace-drawer", ".workspace-table-wrap"]) expect(css).toContain(selector);
    expect(css).not.toContain(".resource-grid");
  });
});

/** 四页维护样式不能回流应用壳，共享弹层仍按组件加载。 */
describe("配置维护页加载边界", () => {
  it("四页仅通过懒加载入口引入维护领域 CSS", async () => {
    const main = await readFile("src/web/main.tsx", "utf8");
    const app = await readFile("src/web/app.tsx", "utf8");
    expect(main).not.toContain("configuration-maintenance.css"); expect(app).not.toContain("configuration-maintenance.css");
    for (const page of ["browser-automation-page", "knowledge-retrieval-page", "configuration-operations-page", "configuration-overview-page"]) {
      expect(app).toContain(`lazy(() => import("./pages/${page}")`);
      expect(await readFile(`src/web/pages/${page}.tsx`, "utf8")).toContain('import "../configuration-maintenance.css"');
    }
  });
});

/** 身份二维码在服务端生成，安全页及其 CSS 不应进入首屏。 */
it("安全设置按页面加载且不扩大首屏样式依赖", async () => {
  const [app, main, page] = await Promise.all(["src/web/app.tsx", "src/web/main.tsx", "src/web/pages/security-page.tsx"].map((path) => readFile(path, "utf8")));
  expect(app).toContain('lazy(() => import("./pages/security-page")');
  expect(page).toContain('import "../security.css"');
  expect(app).not.toContain('import "./security.css"');
  expect(main).not.toContain("security.css");
  expect(page).not.toMatch(/localStorage|sessionStorage/);
});

/** 工作流直达时也须包含完整确认框样式，不能依赖先访问配置中心。 */
it("共享确认弹层自行加载布局和按钮样式，配置中心复用同一份定义", async () => {
  const [dialog, configuration, shared, main] = await Promise.all([
    "src/web/features/workflows/workflow-confirm.tsx", "src/web/configuration.css",
    "src/web/configuration-dialog.css", "src/web/main.tsx",
  ].map((path) => readFile(path, "utf8")));
  expect(dialog).toContain('import "../../configuration-dialog.css"');
  expect(configuration).toContain('@import "./configuration-dialog.css"');
  expect(main).not.toContain("configuration-dialog.css");
  for (const selector of [".configuration-primary-action {", ".configuration-secondary-action {"]) {
    expect(shared).toContain(selector);
    expect(configuration).not.toContain(selector);
  }
});

/** 文件页按路由加载资源浏览器与目录样式，不扩大首屏依赖。 */
it("工作流文件管理具有独立懒加载和手机表格预览边界", async () => {
  const [app, main, page, css, table] = await Promise.all([
    "src/web/app.tsx", "src/web/main.tsx", "src/web/pages/workflow-files-page.tsx", "src/web/workflow-files.css", "src/web/ui/table.css",
  ].map((path) => readFile(path, "utf8")));
  expect(app).toContain('lazy(() => import("./pages/workflow-files-page")');
  expect(page).toContain('import "../workflow-files.css"');
  expect(main).not.toContain("workflow-files.css");
  expect(app).not.toContain('import "./workflow-files.css"');
  expect(page).toContain('import { Table } from "../ui/table"');
  expect(table).toContain(".bp-table--static tbody tr");
  expect(table).toContain("overflow-wrap: anywhere");
  expect(css).toContain("max-height: none");
});

/** 信号量管理独立加载，不能把配置表单和业务样式加入首屏。 */
it("信号量管理具有独立懒加载与主题响应式边界", async () => {
  const [app, main, page, css] = await Promise.all([
    "src/web/app.tsx", "src/web/main.tsx", "src/web/pages/workflow-semaphores-page.tsx", "src/web/workflow-semaphores.css",
  ].map((path) => readFile(path, "utf8")));
  expect(app).toContain('lazy(() => import("./pages/workflow-semaphores-page")');
  expect(page).toContain('import "../workflow-semaphores.css"');
  expect(main).not.toContain("workflow-semaphores.css");
  expect(css).toContain("var(--panel)"); expect(css).toContain("max-width:760px");
});

/** 媒体页独立加载，并直接复用知识库侧栏的三主题规则。 */
it("媒体库按路由加载缩略图和预览样式", async () => {
  const [app, main, page, menuCss, theme] = await Promise.all([
    "src/web/app.tsx", "src/web/main.tsx", "src/web/pages/media-library-page.tsx",
    "src/web/ui/menu.css", "src/web/bugpaw-theme.css",
  ].map((path) => readFile(path, "utf8")));
  expect(app).toContain('lazy(() => import("./pages/media-library-page")');
  expect(page).toContain('import "../media-library.css"');
  expect(page).toContain('import "../library-workspace.css"');
  expect(main).not.toContain("media-library.css");
  expect(app).not.toContain('import "./media-library.css"');
  expect(page).toContain("knowledge-base-navigation media-library-navigation");
  expect(theme).toContain(':root[data-theme="bug"] .knowledge-base-navigation');
  expect(page).toContain('from "../components/media-library-preview"');
  expect(page).toContain('from "../components/media-thumbnail"');
  expect(page).toContain('import { Menu } from "../ui/menu"');
  expect(menuCss).toMatch(/\.bp-menu__popup\s*\{[^}]*background:\s*var\(--surface\)/);
  expect(menuCss).toMatch(/\.bp-menu__item\[data-danger\]\s*\{[^}]*var\(--bp-danger-text/);
});

/** 跨页面媒体按钮仅在弹层打开时加载选择器布局。 */
it("媒体操作弹层按需加载样式", async () => {
  const [actions, dialogs, main, preview, thumbnail, previewCss, thumbnailCss] = await Promise.all([
    "src/web/components/media-library-actions.tsx", "src/web/components/media-library-action-dialogs.tsx",
    "src/web/main.tsx", "src/web/components/media-library-preview.tsx", "src/web/ui/thumbnail.tsx",
    "src/web/components/media-library-preview.css", "src/web/ui/thumbnail.css",
  ].map((path) => readFile(path, "utf8")));
  expect(actions).toContain('lazy(() => import("./media-library-action-dialogs")');
  expect(dialogs).toContain('import "./media-library-action-dialogs.css"');
  expect(actions).not.toContain("media-library-action-dialogs.css");
  expect(dialogs).toContain('from "./media-library-preview"');
  expect(dialogs).toContain('from "./media-thumbnail"');
  expect(preview).toContain('import "./media-library-preview.css"');
  expect(thumbnail).toContain('import "./thumbnail.css"');
  expect(previewCss).toContain(".media-library-preview__stage");
  expect(thumbnailCss).toContain(".bp-thumbnail img");
  expect(main).not.toMatch(/media-(library-action-dialogs|library-preview|thumbnail)\.css/);
});

/** 只使用页签或确认按钮的页面无需加载展示控件及继承开关样式。 */
it("页签和继承开关的样式跟随各自组件加载", async () => {
  const [tabs, field, controls, styles] = await Promise.all(
    ["ui/tabs.tsx", "ui/form-field.tsx", "ui/controls.tsx", "ui/tabs.css"]
      .map(path => readFile("src/web/" + path, "utf8")),
  );
  expect(tabs).toContain('import "./tabs.css"');
  expect(styles).toContain(".bp-tabs");
  expect(styles).not.toContain(".bp-badge");
  expect(field).toContain('from "./choice"');
  expect(controls).not.toContain('from "./choice"');
});

/** 深色侧栏必须局部换色，弹窗和页面内容保留各自的前景。 */
it("三套主题都有主操作前景，BUG 导航与新对话保留独立对比色", async () => {
  const theme = await readFile("src/web/bugpaw-theme.css", "utf8");
  for (const skin of ["light", "dark", "bug"]) {
    const block = theme.split(`:root[data-theme="${skin}"] {`)[1].split("}")[0];
    expect(block).toContain("--primary-text:");
    expect(block).toContain("--primary-bg:");
  }
  expect(theme).toMatch(/\.chat-sidebar \.new-chat-button\s*\{[^}]*color: var\(--rail\);[^}]*background: var\(--nav-accent\)/);
  expect(theme).toContain("--text-tertiary: var(--nav-label)");
});
