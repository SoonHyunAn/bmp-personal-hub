import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

/**
 * 어디서든 사진을 누르면 크게 — 본문(main) 안의 그림을 누르면 화면 가득 보여 준다.
 * 링크·버튼 안의 그림(누르면 다른 데로 가는 것), 작은 아이콘, 일기 꾸미기 종이(끌어서 옮기는 곳), 이미 확대 창이 있는 사진첩 타일은 뺀다.
 */
const SKIP = "a, button, [role='button'], .d-el, .ph-tile, .ph-lightbox, .rail, .mnav, .mdrawer, [data-no-zoom]";

export function ImageZoom() {
  const [img, setImg] = useState<{ src: string; alt: string } | null>(null);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || t.tagName !== "IMG" || !t.closest("main")) return;
      // 그림 자체를 가리키는 링크(새 창으로 사진 열기)는 여기서 크게 본다
      const link = t.closest("a") as HTMLAnchorElement | null;
      const selfLink = !!link && /\.(png|jpe?g|webp|gif|avif)(\?|$)/i.test(link.getAttribute("href") ?? "");
      if (!selfLink && t.closest(SKIP)) return;
      const el = t as HTMLImageElement;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 30 || !el.currentSrc) return;
      e.preventDefault();
      setImg({ src: el.currentSrc || el.src, alt: el.alt });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  useEffect(() => {
    if (!img) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setImg(null); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [img]);
  if (!img) return null;
  return (
    <div className="ph-lightbox" role="dialog" aria-modal="true" aria-label="사진 크게 보기" onClick={() => setImg(null)}>
      <div className="ph-lb-bar" onClick={(e) => e.stopPropagation()}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{img.alt || "사진"}</span>
        <span className="row" style={{ gap: 6 }}>
          <a className="btn btn-ghost btn-sm" href={img.src} download aria-label="내려받기"><Download size={15} /></a>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setImg(null)} aria-label="닫기"><X size={16} /></button>
        </span>
      </div>
      <div className="ph-lb-body" onClick={() => setImg(null)}>
        <img src={img.src} alt={img.alt} onClick={(e) => e.stopPropagation()} />
      </div>
    </div>
  );
}
