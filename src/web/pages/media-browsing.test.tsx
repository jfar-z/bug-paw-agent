import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { ApiTaskProvider } from "../api-task-provider";
import { PickMediaDialog } from "../components/media-library-action-dialogs";
import { ErrorToastProvider } from "../error-toast-provider";
import { AigcMediaEditorPage } from "./aigc-media-editor-page";
import { AigcOutputsPage } from "./aigc-outputs-page";
import { MediaLibraryPage } from "./media-library-page";

const library = { id: "lib", name: "插画素材", fileCount: 3, note: "", revision: 1 };
const image = { libraryId: library.id, category: "image", mediaType: "image/png", id: "one", name: "春天.PNG", revision: 1, size: 12 } as const;
const video = { ...image, id: "movie", name: "春天.mp4", category: "video", mediaType: "video/mp4" } as const;
const second = { ...image, id: "two", name: "夏夜.png" };
const createdAt = "2026-12-01T00:00:00Z";
const output = { ...image, kind: "image", taskId: "task", interfaceName: "插画", createdAt, taskCreatedAt: createdAt } as const;
const outputs = {
  items: [output, { ...output, id: second.id, name: second.name }],
  counts: { image: 2, video: 1, audio: 0, other: 0 }, page: 1, totalPages: 1, pageSize: 24, total: 2,
};

/** 使用与真实页面相同的请求和通知上下文，文件顺序特意让视频排在最前。 */
function mount(content: ReactNode) {
  vi.spyOn(api, "listMediaLibraries").mockResolvedValue({ libraries: [library] });
  render(<ErrorToastProvider><ApiTaskProvider onAuthenticationRequired={vi.fn()}>{content}</ApiTaskProvider></ErrorToastProvider>);
}

afterEach(() => vi.restoreAllMocks());

it("媒体库优先显示图片，搜索更新各分类计数且不保留隐藏的批量选择", async () => {
  const load = vi.spyOn(api, "listMediaFiles").mockResolvedValue({ files: [video, image, second] });
  mount(<MediaLibraryPage libraryId={library.id} />);
  fireEvent.click(await screen.findByLabelText("选择 春天.PNG"));
  expect(screen.getByText("取消选择")).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: " 春天 " } });
  expect(screen.queryByText("取消选择")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /图片\s*1/ })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: /视频\s*1/ }));
  expect(screen.getByText(video.name)).toBeVisible();
  expect(load).toHaveBeenCalledTimes(1);
});

it("纯视频库直接展示视频，用户仍能切到空分类", async () => {
  vi.spyOn(api, "listMediaFiles").mockResolvedValue({ files: [video] });
  mount(<MediaLibraryPage libraryId={library.id} />);
  expect(await screen.findByText(video.name)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /图片/ }));
  expect(screen.getByText("此类别暂无图片。")).toBeVisible();
});

it("唯一媒体库自动展开，筛选不会提交之前的文件", async () => {
  const load = vi.spyOn(api, "listMediaFiles").mockResolvedValue({ files: [image, second] });
  const select = vi.fn();
  mount(<PickMediaDialog label="参考图" category="image" onSelect={select} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByText(image.name));
  expect(load).toHaveBeenCalledWith("lib", expect.any(AbortSignal), "image");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "夏" } });
  const confirm = screen.getByRole("button", { name: "使用此文件" });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByText(second.name));
  fireEvent.click(confirm);
  expect(select).toHaveBeenCalledExactlyOnceWith(second);
});

it("产物看图只在本页循环，保留浏览器组合键", async () => {
  vi.spyOn(api, "getAigcOutputs").mockResolvedValue(outputs);
  mount(<AigcOutputsPage />);
  fireEvent.click(await screen.findByLabelText("预览 " + image.name));
  const dialog = screen.getByRole("dialog");
  fireEvent.keyDown(dialog, { key: "ArrowLeft", altKey: true });
  expect(within(dialog).getByAltText(image.name)).toBeVisible();
  fireEvent.keyDown(dialog, { key: "ArrowLeft" });
  expect(within(dialog).getByAltText(second.name)).toBeVisible();
  fireEvent.click(within(dialog).getByLabelText("下一张图片"));
  expect(within(dialog).getByAltText(image.name)).toBeVisible();
});

it("剪辑抽屉首选图片，切换后重新打开保留类型，音频工程独立", async () => {
  const project = { id: "edit", revision: "1", name: "剪辑", clips: [], createdAt, updatedAt: createdAt };
  vi.spyOn(api, "getAigcMediaProjects").mockResolvedValue({ projects: [
    { ...project, kind: "video" }, { ...project, id: "sound", kind: "audio" },
  ] });
  const load = vi.spyOn(api, "getAigcOutputs").mockImplementation(async (kind) => kind === "image" ? outputs : { ...outputs, items: [] });
  mount(<AigcMediaEditorPage />);
  const open = await screen.findByText("添加片段");
  fireEvent.click(open);
  expect(await screen.findByText(image.name)).toBeVisible();
  fireEvent.click(within(screen.getByRole("dialog")).getByText("视频"));
  await screen.findByText("暂无可用视频产物");
  fireEvent.click(screen.getByLabelText("关闭产物库"));
  fireEvent.click(open);
  await screen.findByText("暂无可用视频产物");
  fireEvent.click(screen.getByLabelText("关闭产物库"));
  fireEvent.click(screen.getByRole("tab", { name: "音频" }));
  fireEvent.click(open);
  await screen.findByText("暂无可用音频产物");
  expect(load.mock.calls.map(([kind]) => kind)).toEqual(["image", "video", "video", "audio"]);
});

it("没有图片时轻剪辑直接展示可用视频，手动切回图片不会再次跳转", async () => {
  vi.spyOn(api, "getAigcMediaProjects").mockResolvedValue({ projects: [
    { id: "edit", name: "视频剪辑", revision: "1", clips: [], kind: "video", createdAt, updatedAt: createdAt },
  ] });
  const load = vi.spyOn(api, "getAigcOutputs").mockImplementation(async (kind) => ({
    ...outputs, counts: { ...outputs.counts, image: 0 },
    items: kind === "video" ? [{ ...output, ...video, kind: "video" as const }] : [],
  }));
  mount(<AigcMediaEditorPage />);
  fireEvent.click(await screen.findByText("添加片段"));
  expect(await screen.findByText(video.name)).toBeVisible();
  fireEvent.click(within(screen.getByRole("dialog")).getByText("图片"));
  expect(await screen.findByText("暂无可用图片产物")).toBeVisible();
  expect(load.mock.calls.map(([kind]) => kind)).toEqual(["image", "video", "image"]);
});
