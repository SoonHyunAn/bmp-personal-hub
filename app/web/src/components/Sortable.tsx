import { useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { GripVertical } from "lucide-react";

/**
 * 끌어서 순서 바꾸기 — 손잡이(⋮⋮)를 잡고 위아래로 끌면 놓는 자리에 들어간다. 마우스·손가락 모두(포인터 이벤트).
 * 손잡이에 포커스를 두고 ↑↓ 로도 한 칸씩 옮긴다. 순서가 바뀐 결과만 onChange 로 넘긴다(놓았을 때 한 번).
 * as="tbody" 면 줄이 <tr>, grid 면 여러 칸 격자(읽는 순서)로 놓을 자리를 찾는다.
 */
export function SortableList<T>({ items, keyOf, render, onChange, className, as = "ul", grid, rowProps, label }: {
  items: T[]; keyOf: (x: T) => string; render: (x: T, handle: ReactNode) => ReactNode; onChange: (next: T[]) => void; className?: string;
  as?: "ul" | "tbody"; grid?: boolean; rowProps?: (x: T) => HTMLAttributes<HTMLElement>; label?: (x: T) => string;
}) {
  const box = useRef<HTMLElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const refocus = useRef<string | null>(null);
  const [drag, setDrag] = useState<{ key: string; order: T[] } | null>(null);
  const list = drag?.order ?? items;
  // ↑↓ 로 옮기면 줄이 DOM 에서 자리를 옮기며 포커스가 풀린다 — 같은 손잡이로 되돌린다
  useLayoutEffect(() => {
    if (refocus.current === null) return;
    const i = list.findIndex((x) => keyOf(x) === refocus.current);
    refocus.current = null;
    (box.current?.children[i]?.querySelector(".drag-handle") as HTMLElement | null)?.focus();
  });
  const start = (e: React.PointerEvent, x: T) => {
    e.preventDefault();
    e.stopPropagation();
    const key = keyOf(x);
    let order = [...items];
    setDrag({ key, order });
    const move = (ev: PointerEvent) => {
      const rows = [...(box.current?.children ?? [])] as HTMLElement[];
      const from = order.findIndex((y) => keyOf(y) === key);
      let to: number;
      if (grid) { // 격자: 손가락 아래 카드 자리로(칸 사이 빈 곳이면 그대로)
        to = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return ev.clientX >= b.left && ev.clientX <= b.right && ev.clientY >= b.top && ev.clientY <= b.bottom; });
        if (to < 0) return;
      } else {
        to = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
        if (to < 0) to = rows.length - 1; else if (to > from) to -= 1;
      }
      if (to !== from && to >= 0) { const n = [...order]; const [m] = n.splice(from, 1); n.splice(to, 0, m); order = n; setDrag({ key, order: n }); }
    };
    const end = (commit: boolean) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel);
      document.body.classList.remove("sorting");
      // 놓은 직후의 click 이 줄(링크·열기 등)로 가지 않게 한 번 삼킨다
      const eat = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener("click", eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
      setDrag(null);
      // 끄는 사이 목록이 바뀌었으면 최신 목록에 있는 것만, 순서는 끈 대로(리뷰 m16)
      const latest = itemsRef.current, keys = new Set(latest.map(keyOf));
      const next = [...order.filter((y) => keys.has(keyOf(y))), ...latest.filter((y) => !order.some((o) => keyOf(o) === keyOf(y)))];
      if (commit && next.map(keyOf).join("\u0000") !== latest.map(keyOf).join("\u0000")) onChange(next);
    };
    const up = () => end(true);
    const cancel = () => end(false); // 스크롤·전화 등으로 끊기면 원래대로
    document.body.classList.add("sorting");
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel);
  };
  const key = (e: React.KeyboardEvent, x: T) => {
    const d = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    const i = items.indexOf(x);
    if (!d || i + d < 0 || i + d >= items.length) return;
    e.preventDefault();
    const n = [...items]; [n[i], n[i + d]] = [n[i + d], n[i]];
    refocus.current = keyOf(x);
    onChange(n);
  };
  const Box = as, Item = as === "tbody" ? "tr" : "li";
  return (
    <Box ref={box as never} className={as === "ul" ? `sortable ${className ?? ""}` : className}>
      {list.map((x) => {
        const p = rowProps?.(x);
        return (
          <Item key={keyOf(x)} {...p} className={[p?.className, drag?.key === keyOf(x) ? "dragging" : ""].filter(Boolean).join(" ") || undefined}>
            {render(x, <span className="drag-handle" tabIndex={0} onPointerDown={(e) => start(e, x)} onKeyDown={(e) => key(e, x)} onClick={(e) => e.stopPropagation()} title="끌거나 ↑↓ 로 순서 바꾸기" aria-label={`${label ? label(x) + " " : ""}순서 바꾸기 — 끌거나 ↑↓`} role="button"><GripVertical size={16} /></span>)}
          </Item>
        );
      })}
    </Box>
  );
}
