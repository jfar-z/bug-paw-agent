import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { IconButton } from "../ui/controls";

export interface ImagePagerProps {
  index: number;
  count: number;
  onChange: (index: number) => void;
}

/** 在本次预览的图片范围内循环切换，不拦截浏览器的前进、后退或放大后的画布滚动。 */
export function ImagePager({ index, count, onChange }: ImagePagerProps) {
  const group = useRef<HTMLDivElement>(null);
  const previous = (index + count - 1) % count;
  const next = (index + 1) % count;
  useEffect(() => {
    const dialog = group.current?.closest("dialog");
    if (!dialog) return;
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !(event.target instanceof Element) || event.target.closest("dialog") !== dialog ||
        event.target.closest('input, textarea, [contenteditable], [role="region"]')) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      onChange(event.key === "ArrowLeft" ? previous : next);
    }
    dialog.addEventListener("keydown", keydown);
    return () => dialog.removeEventListener("keydown", keydown);
  }, [previous, next, onChange]);

  return <div className="image-pager" role="group" aria-label="图片切换" ref={group}>
    <IconButton label="上一张图片" title="上一张图片 (←)" onClick={() => onChange(previous)}><ChevronLeft /></IconButton>
    <output>{index + 1} / {count}</output>
    <IconButton label="下一张图片" title="下一张图片 (→)" onClick={() => onChange(next)}><ChevronRight /></IconButton>
  </div>;
}
