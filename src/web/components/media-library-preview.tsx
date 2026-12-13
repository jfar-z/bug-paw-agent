import { Button, IconButton } from "../ui/controls";
import { Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MediaFile } from "../../shared/media-library-contracts";
import { api } from "../api";
import { toUnexpectedErrorNotice } from "../api-error-policy";
import { useErrorToast } from "../error-toast-provider";
import { MOBILE_BACK_REQUEST_EVENT } from "../use-mobile-back-navigation";
import { ImagePager, type ImagePagerProps } from "./image-pager";
import { ConfigurationEditorDialog } from "./configuration/configuration-editor-dialog";
import "./media-library-preview.css";

/** 原件仅在弹层打开时请求，卸载播放器即停止播放。 */
export function MediaPreview({ file, onClose, pager, returnFocusSelector }: {
  file: MediaFile;
  onClose: () => void;
  pager?: ImagePagerProps;
  returnFocusSelector?: string;
}) {
  return <AssetPreview pager={pager} name={file.name} category={file.category}
    source={api.mediaFileUrl(file.libraryId, file.id, "content")}
    returnFocusSelector={returnFocusSelector} onClose={onClose} />;
}

/** 媒体库和工作流共用预览交互，原件地址由各自的认证接口提供。 */
export function AssetPreview({ name, category, source, onClose, pager, returnFocusSelector }: {
  name: string;
  category: MediaFile["category"];
  source: string;
  onClose: () => void;
  pager?: ImagePagerProps;
  returnFocusSelector?: string;
}) {
  const toast = useErrorToast();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [zoom, setZoom] = useState(1);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLMediaElement | null>(null);
  const playable = category !== "image";
  const fittedRatio = Math.min(1, viewport.width / natural.width, viewport.height / natural.height);
  const ratio = zoom === 1 ? fittedRatio : zoom === 2 ? Math.max(1, fittedRatio * 2) : Math.max(2, fittedRatio * 4);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const media = player.current;
    const observer = new ResizeObserver(() => setViewport({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => {
      observer.disconnect();
      media?.pause();
    };
  }, []);

  useEffect(() => {
    const back = (event: Event) => { event.preventDefault(); onClose(); };
    window.addEventListener(MOBILE_BACK_REQUEST_EVENT, back);
    return () => window.removeEventListener(MOBILE_BACK_REQUEST_EVENT, back);
  }, [onClose]);

  function failed(media?: MediaError | null) {
    setState("error");
    const stage = media?.code === 3 || media?.code === 4 ? "解码或播放" : "读取原件";
    toast.push(toUnexpectedErrorNotice(new Error(stage + "未完成" + (media ? "（媒体错误 " + media.code + "）" : "")), "预览 " + name));
  }

  return <ConfigurationEditorDialog variant="confirmation" className="media-library-preview" title={name}
    description="媒体预览" busy={false} onClose={onClose} returnFocusSelector={returnFocusSelector}
    footer={<>
      {pager && pager.index >= 0 && <ImagePager {...pager} onChange={(index) => {
        // 只更换图片，保留对话框和翻页按钮的焦点。
        setZoom(1);
        setState("loading");
        setNatural({ width: 0, height: 0 });
        pager.onChange(index);
      }} />}
      {!playable && <div className="media-library-zoom" role="group" aria-label="图片缩放">
          <IconButton label="缩小图片" disabled={zoom === 1 || state !== "ready"}
            onClick={() => setZoom(zoom - 1)}><Minus /></IconButton>
          <Button type="button" className="configuration-secondary-action" disabled={zoom === 1} onClick={() => setZoom(1)}>
            {zoom === 1 ? "完整显示" : "恢复完整显示"}
          </Button>
          <IconButton label="放大图片" disabled={zoom === 3 || state !== "ready"}
            onClick={() => setZoom(zoom + 1)}><Plus /></IconButton>
      </div>}
      <Button type="button" className="configuration-secondary-action" onClick={onClose}><X size={18} aria-hidden="true" />关闭预览</Button>
    </>}>
    <div className={"media-library-preview__stage" + (!playable && zoom === 1 ? " is-fitted" : "")} ref={stage} tabIndex={zoom > 1 ? 0 : undefined}
      role="region" aria-label="媒体内容">
      {state === "loading" && <p role="status">正在读取媒体…</p>}
      {state === "error" ? <p role="alert">无法{playable ? "读取或播放" : "读取"}“{name}”。</p> : category === "image" ? (
        <img key={source} src={source} alt={name} className={state === "ready" ? "is-loaded" : undefined}
          style={natural.width && viewport.width ? { width: natural.width * ratio, height: natural.height * ratio } : undefined}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            setNatural({ width: naturalWidth, height: naturalHeight });
            setState("ready");
          }} onError={() => failed()} />
      ) : category === "video" ? (
        <video ref={(element) => { player.current = element; }} src={source} controls playsInline preload="metadata" aria-label={name}
          onLoadedMetadata={() => setState("ready")} onError={(event) => failed(event.currentTarget.error)} />
      ) : <audio ref={(element) => { player.current = element; }} src={source} controls preload="metadata" aria-label={name}
        onLoadedMetadata={() => setState("ready")} onError={(event) => failed(event.currentTarget.error)} />}
    </div>
  </ConfigurationEditorDialog>;
}
