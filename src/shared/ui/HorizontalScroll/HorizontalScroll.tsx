import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import s from "./HorizontalScroll.module.scss";

interface Props {
  children: ReactNode;
  className?: string;
  label: string;
  keyboardScroll?: boolean;
}

export function HorizontalScroll({
  children,
  className,
  label,
  keyboardScroll = false,
}: Props) {
  const viewport = useRef<HTMLSpanElement>(null);
  const track = useRef<HTMLSpanElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useLayoutEffect(() => {
    const area = viewport.current!;
    function update() {
      const left = area.scrollLeft > 1;
      const right = area.scrollWidth - area.clientWidth - area.scrollLeft > 1;
      setEdges((current) =>
        current.left === left && current.right === right
          ? current
          : { left, right },
      );
    }
    function wheel(event: WheelEvent) {
      if (
        event.ctrlKey ||
        event.shiftKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      )
        return;
      const step =
        event.deltaY *
        (event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? area.clientWidth
            : 1);
      if (
        (step < 0 && area.scrollLeft > 0) ||
        (step > 0 && area.scrollLeft < area.scrollWidth - area.clientWidth)
      ) {
        event.preventDefault();
        area.scrollLeft += step;
        update();
      }
    }
    const observer = new ResizeObserver(update);
    observer.observe(area);
    observer.observe(track.current!);
    area.addEventListener("scroll", update);
    area.addEventListener("wheel", wheel, { passive: false });
    update();
    return () => {
      observer.disconnect();
      area.removeEventListener("scroll", update);
      area.removeEventListener("wheel", wheel);
    };
  }, []);

  const overflow = edges.left || edges.right;
  return (
    <span
      className={[s.root, className].filter(Boolean).join(" ")}
      data-scroll-left={edges.left}
      data-scroll-right={edges.right}
    >
      <span
        className={s.viewport}
        ref={viewport}
        role="group"
        aria-label={label}
        tabIndex={keyboardScroll && overflow ? 0 : undefined}
      >
        <span className={s.track} ref={track}>
          {children}
        </span>
      </span>
    </span>
  );
}
