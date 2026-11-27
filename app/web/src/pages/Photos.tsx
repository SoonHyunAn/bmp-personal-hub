import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, Download, FolderOpen, ImagePlus, NotebookPen, Play, RefreshCw, CloudUpload, CheckSquare, Trash2, X, Pencil } from "lucide-react";
import { api, ApiError } from "../api";
import { AutoUploadSheet } from "./AutoUpload";
import { Btn, Empty, ErrorNote, Loading, Sheet, useConfirm, useErrorToast, useToast, useAsk } from "../ui";

export type Att = { src: string; type: "photo" | "video"; thumb?: string };
type Item = { name: string; url: string; type: "photo" | "video"; day: string; size: number; at: string; diary: string | null; id?: number; thumb?: string; source?: string; file?: string; where?: string; rootIdx?: number; dir?: string };
type Roots = { roots: string[]; count: number; scan: { running: boolean; done: number; at: string | null; error: string | null } };

/** 파일 내용 지문(sha256) — 300MB 넘는 동영상은 폰 메모리 때문에 건너뛴다(이름·크기로만 확인) */
async function sha256Of(f: File): Promise<string | undefined> {
  if (f.size > 300 * 1024 * 1024 || !globalThis.crypto?.subtle) return undefined;
  try { const h = await crypto.subtle.digest("SHA-256", await f.arrayBuffer()); return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join(""); } catch { return undefined; }
}

const ymdToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** 사진·동영상 올리기(진행률 표시용으로 XHR) — 동영상이 커도 끝까지 기다린다 */
export function uploadMedia(day: string, file: File, onProgress?: (p: number) => void): Promise<Att> {
  return new Promise((ok, no) => {
    const fd = new FormData(); fd.append("file", file, file.name);
    const x = new XMLHttpRequest();
    x.open("POST", `/api/diary/${day}/photo`);
    x.setRequestHeader("x-bmp-client", "1");
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      let j: { url?: string; type?: "photo" | "video"; error?: string } = {};
      try { j = JSON.parse(x.responseText); } catch { /* 아래 */ }
      if (x.status >= 200 && x.status < 300 && j.url) ok({ src: j.url, type: j.type ?? "photo" });
      else no(new ApiError(x.status, j.error ?? `올리기 실패 (${x.status})`));
    };
    x.onerror = () => no(new ApiError(0, "올리는 중 연결이 끊겼습니다."));
    x.send(fd);
  });
}

/** 여러 개 올리기 + "3/5 · 42%" 같은 진행 글 */
export function useUploader() {
  const onError = useErrorToast();
  const [status, setStatus] = useState<string | null>(null);
  const run = async (day: string, files: FileList | File[]) => {
    const list = [...files], out: Att[] = [];
    for (let i = 0; i < list.length; i++) {
      try { out.push(await uploadMedia(day, list[i], (p) => setStatus(`${i + 1}/${list.length} 올리는 중 · ${Math.round(p * 100)}%`))); }
      catch (e) { onError(e); }
    }
    setStatus(null);
    return out;
  };
  return { status, run };
}

export function MediaThumb({ a, onClick }: { a: Att; onClick?: () => void }) {
  return (
    <button type="button" className="ph-tile" onClick={onClick} aria-label={a.type === "video" ? "동영상 보기" : "사진 보기"}>
      {a.thumb ? <img src={a.thumb} alt="" loading="lazy" onError={(e) => { (e.target as HTMLImageElement).style.visibility = "hidden"; }} />
        : a.type === "video" ? <video src={`${a.src}#t=0.1`} preload="metadata" muted playsInline /> : <img src={a.src} alt="" loading="lazy" />}
      {a.type === "video" && <span className="ph-play"><Play size={18} /></span>}
    </button>
  );
}

/** 크게 보기 — 좌우로 넘기기(화살표 키·버튼) */
export function Lightbox({ items, index, onClose, extra }: { items: Att[]; index: number; onClose: () => void; extra?: (a: Att, i: number) => React.ReactNode }) {
  const [i, setI] = useState(index);
  const a = items[i];
  const box = useRef<HTMLDivElement>(null);
  const sx = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { const prev = document.activeElement as HTMLElement | null; box.current?.focus(); return () => prev?.focus?.(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); if (e.key === "ArrowLeft") setI((v) => Math.max(0, v - 1)); if (e.key === "ArrowRight") setI((v) => Math.min(items.length - 1, v + 1)); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [items.length, onClose]);
  if (!a) return null;
  return (
    <div className="ph-lightbox" role="dialog" aria-modal="true" aria-label={`사진 크게 보기 ${i + 1}/${items.length}`} tabIndex={-1} ref={box} onClick={onClose}
      onTouchStart={(e) => { const t = e.touches[0]; sx.current = { x: t.clientX, y: t.clientY }; }}
      onTouchEnd={(e) => { const s = sx.current; sx.current = null; if (!s) return; const t = e.changedTouches[0]; const dx = t.clientX - s.x, dy = t.clientY - s.y; if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) setI((v) => Math.max(0, Math.min(items.length - 1, v + (dx < 0 ? 1 : -1)))); else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.5) onClose(); }}>
      <div className="ph-lb-bar" onClick={(e) => e.stopPropagation()}>
        <span>{i + 1} / {items.length}</span>
        <span className="row" style={{ gap: 6 }}>
          {extra?.(a, i)}
          <a className="btn btn-ghost btn-sm" href={a.src} download aria-label="내려받기"><Download size={15} /></a>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="닫기"><X size={16} /></button>
        </span>
      </div>
      <div className="ph-lb-body" onClick={(e) => e.stopPropagation()}>
        {i > 0 && <button type="button" className="ph-nav l" onClick={() => setI(i - 1)} aria-label="이전"><ChevronLeft size={28} /></button>}
        {a.type === "video" ? <video key={a.src} src={a.src} controls autoPlay playsInline /> : <img key={a.src} src={a.src} alt="" />}
        {i < items.length - 1 && <button type="button" className="ph-nav r" onClick={() => setI(i + 1)} aria-label="다음"><ChevronRight size={28} /></button>}
      </div>
    </div>
  );
}

/** 연결한 폴더 — 여러 개. 하위 폴더까지 읽고, 원본에는 쓰지 않는다(올리기 제외) */
function FolderSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["album-roots"], queryFn: () => api.get<Roots>("/api/album/roots"), refetchInterval: (q) => (q.state.data?.scan.running ? 2000 : false) });
  const [add, setAdd] = useState("");
  const [picking, setPicking] = useState(false);
  const save = async (roots: string[]) => { try { await api.send("PUT", "/api/album/roots", { roots }); setAdd(""); qc.invalidateQueries({ queryKey: ["album-roots"] }); setTimeout(() => qc.invalidateQueries({ queryKey: ["album"] }), 3000); } catch (e) { onError(e); } };
  const roots = data?.roots ?? [];
  return (
    <Sheet title="사진첩 폴더" onClose={() => { qc.invalidateQueries({ queryKey: ["album"] }); onClose(); }}>
      <div className="stack">
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>고른 폴더(하위 폴더 포함)의 사진·동영상을 촬영일 순으로 보여 줍니다. 새로 넣은 파일은 10분마다 자동으로 반영되고, 지우면 휴지통으로 갑니다. 미리보기는 BMP 안에 따로 만들어 원본 폴더를 건드리지 않습니다.</p>
        <ul className="rows">
          {!roots.length && <li className="faint" style={{ padding: 8 }}>아직 연결한 폴더가 없습니다.</li>}
          {roots.map((r) => (
            <li key={r} className="row" style={{ justifyContent: "space-between", padding: "6px 4px" }}>
              <span className="mono" style={{ fontSize: 13, wordBreak: "break-all" }}><FolderOpen size={14} aria-hidden /> {r}</span>
              <Btn small variant="ghost" onClick={() => void save(roots.filter((x) => x !== r))}>빼기</Btn>
            </li>
          ))}
        </ul>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <Btn variant="primary" icon={FolderOpen} disabled={picking} onClick={async () => {
            setPicking(true);
            try { const r = await api.send<{ path: string | null }>("POST", "/api/album/pick"); if (r.path && !roots.includes(r.path)) await save([...roots, r.path]); }
            catch (e) { onError(e); } finally { setPicking(false); }
          }}>{picking ? "PC 화면에서 폴더를 고르세요…" : "폴더 고르기(탐색기)"}</Btn>
          <span className="faint" style={{ fontSize: 12.5 }}>PC 화면에 폴더 선택 창이 뜹니다. 직접 경로를 붙여 넣어도 됩니다.</span>
        </div>
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (add.trim()) void save([...roots, add.trim()]); }}>
          <input className="mono" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="폴더 전체 경로 — 예: C:\Users\나\Pictures" style={{ flex: 1 }} aria-label="추가할 폴더" />
          <Btn type="submit" variant="primary" disabled={!add.trim()}>추가</Btn>
        </form>
        <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>{data?.scan.running ? `읽는 중… ${data.scan.done}개` : `파일 ${data?.count ?? 0}개${data?.scan.at ? ` · 마지막 확인 ${new Date(data.scan.at).toLocaleTimeString("ko-KR")}` : ""}`}{data?.scan.error ? ` · 오류: ${data.scan.error}` : ""}</p>
        <div><Btn small icon={RefreshCw} disabled={!!data?.scan.running} onClick={async () => { await api.send("POST", "/api/album/rescan"); qc.invalidateQueries({ queryKey: ["album-roots"] }); }}>지금 다시 읽기</Btn></div>
      </div>
    </Sheet>
  );
}

type SumFolder = { root: number; dir: string; photo: number; video: number; cover: { url: string; thumb?: string; type: string } };
type Summary = { months: { m: string; photo: number; video: number }[]; folders: SumFolder[] };

/** 날짜별 보기의 한 달 — 화면 가까이 오면 그 달만 받는다(사진 수만 장이어도 폰이 버티게) */
function MonthSection({ m, n, kind, children }: { m: string; n: number; kind: "" | "photo" | "video"; children: (xs: Item[]) => React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current; if (seen || !el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: "800px 0px" });
    io.observe(el); return () => io.disconnect();
  }, [seen]);
  const q = useQuery({ queryKey: ["album", "m", m], queryFn: () => api.get<Item[]>(`/api/album?month=${m}`), enabled: seen });
  const xs = (q.data ?? []).filter((x) => !kind || x.type === kind);
  return (
    <section ref={ref} style={q.data ? undefined : { minHeight: Math.min(n, SHOW) * 20 + 40 }}>
      {q.data ? children(xs) : q.error ? <ErrorNote error={q.error} /> : <h2 className="h2" style={{ margin: "0 0 8px" }}>{Number(m.slice(0, 4))}년 {Number(m.slice(5))}월 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>{n}개</span></h2>}
    </section>
  );
}

const SHOW = 240; // 한 달에 먼저 보여 줄 개수(나머지는 '더 보기')

/** 묶는 단위 — 일별·주별은 달 안을 다시 나누고, 연별은 달을 해마다 묶는다 */
type Unit = "day" | "week" | "month" | "year";
const WD = ["일", "월", "화", "수", "목", "금", "토"];
const md = (d: Date) => `${d.getMonth() + 1}.${d.getDate()}`;
function subGroups<T extends { item: { day: string } }>(xs: T[], unit: Unit): [string, T[]][] {
  if (unit !== "day" && unit !== "week") return [["", xs]];
  const out = new Map<string, T[]>();
  for (const x of xs) {
    const d = new Date(`${x.item.day}T00:00:00`);
    let k: string;
    if (unit === "day") k = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`;
    else {
      // 주는 월요일부터. 달이 바뀌는 주는 그 달 안 날짜만 이 묶음에 든다
      const s = new Date(d); s.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      const e = new Date(s); e.setDate(s.getDate() + 6);
      k = `${md(s)} ~ ${md(e)} 주`;
    }
    out.set(k, [...(out.get(k) ?? []), x]);
  }
  return [...out];
}
const SHARE_MAX = 30; // 폰 공유(사진 앱에 저장)는 한 번에 이만큼 — 넘으면 다시 눌러 다음 묶음

/** 고른 사진 내려받기 — 폰 사진 앱에 저장(공유 시트) 또는 zip 하나로 */
function SelectBar({ sel, setSel, onDone }: { sel: Map<string, Item>; setSel: (s: Map<string, Item> | null) => void; onDone: () => void }) {
  const toast = useToast();
  const onError = useErrorToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState(false); // 한 묶음 보낸 뒤엔 '남은 N장 저장'으로
  const chosen = [...sel.values()];
  const bytes = chosen.reduce((a, x) => a + (x.size || 0), 0);
  const canShare = typeof navigator !== "undefined" && !!navigator.canShare && !!navigator.share;
  const share = async () => {
    const batch = chosen.slice(0, SHARE_MAX);
    setBusy(`받는 중 0/${batch.length}`);
    try {
      const files: File[] = [];
      for (const [i, x] of batch.entries()) {
        const b = await fetch(x.url).then((r) => { if (!r.ok) throw new Error(`${x.file ?? x.name} 받기 실패`); return r.blob(); });
        files.push(new File([b], x.file ?? x.name, { type: b.type || (x.type === "video" ? "video/mp4" : "image/jpeg") }));
        setBusy(`받는 중 ${i + 1}/${batch.length}`);
      }
      if (!navigator.canShare({ files })) throw new Error("이 브라우저는 여러 파일 공유를 못 합니다 — zip 으로 받아 주세요.");
      setBusy(null);
      await navigator.share({ files });
      const left = new Map(sel); batch.forEach((x) => left.delete(x.name));
      setSel(left.size ? left : null); setSent(true);
      toast({ text: left.size ? `${batch.length}장 보냈습니다 — 남은 ${left.size}장은 다시 눌러 주세요` : `${batch.length}장 보냈습니다` });
      if (!left.size) onDone();
    } catch (e) { if ((e as Error).name !== "AbortError") onError(e); } finally { setBusy(null); }
  };
  const zip = async () => {
    setBusy("zip 준비 중");
    try {
      const r = await api.send<{ url: string }>("POST", "/api/album/zip", { ids: chosen.filter((x) => x.id != null).map((x) => x.id), diary: chosen.filter((x) => x.id == null).map((x) => x.name) });
      const a = document.createElement("a"); a.href = r.url; a.download = ""; document.body.appendChild(a); a.click(); a.remove();
      toast({ text: `${chosen.length}장을 zip 으로 내려받기 시작했습니다(${(bytes / 1e6).toFixed(0)}MB)` });
    } catch (e) { onError(e); } finally { setBusy(null); }
  };
  return (
    <div className="ph-selbar" role="toolbar" aria-label="고른 사진">
      <b>{chosen.length}장 <small className="faint">{bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)}GB` : `${(bytes / 1e6).toFixed(0)}MB`}</small></b>
      {canShare && <Btn small variant="primary" disabled={!chosen.length || !!busy} onClick={() => void share()}>{busy?.startsWith("받는") ? busy : chosen.length > SHARE_MAX ? `폰에 저장 — 먼저 ${SHARE_MAX}장 (남은 ${chosen.length - SHARE_MAX}장은 한 번 더)` : sent ? `남은 ${chosen.length}장 저장` : "폰에 저장"}</Btn>}
      <Btn small variant={canShare ? undefined : "primary"} disabled={!chosen.length || !!busy} onClick={() => void zip()}>{busy === "zip 준비 중" ? busy : "zip 으로 받기"}</Btn>
      <Btn small variant="ghost" onClick={() => setSel(null)}>취소</Btn>
    </div>
  );
}

export function PhotosPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const sum = useQuery({ queryKey: ["album", "summary"], queryFn: () => api.get<Summary>("/api/album/summary") });
  const [kind, setKind] = useState<"" | "photo" | "video">("");
  const [day, setDay] = useState(ymdToday());
  const [open, setOpen] = useState<{ list: Item[]; i: number } | null>(null);
  const [folders, setFolders] = useState(false);
  const [auto, setAuto] = useState(false);
  const [more, setMore] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<Map<string, Item> | null>(null); // 고르기 모드(null 이면 끔) — 여러 달에 걸쳐 고르니 항목째 기억
  const roots = useQuery({ queryKey: ["album-roots"], queryFn: () => api.get<Roots>("/api/album/roots"), refetchInterval: (q) => (q.state.data?.scan.running ? 2000 : false) });
  const [target, setTarget] = useState<string>(() => { try { return localStorage.getItem("bmp-album-target-path") ?? localStorage.getItem("bmp-album-target") ?? "0"; } catch { return "0"; } });
  const rootList = roots.data?.roots ?? [];
  // 경로로 기억(리뷰 m8). 예전 번호 값("0" 등)은 그대로 읽되, 기억한 경로가 없어졌으면 BMP(일기용)로 — 다른 폴더로 새지 않게
  const tIdx = target === "bmp" ? -1 : rootList.includes(target) ? rootList.indexOf(target) : /^\d+$/.test(target) && rootList[Number(target)] ? Number(target) : -1;
  const dest = tIdx >= 0 ? String(tIdx) : "bmp";
  const file = useRef<HTMLInputElement>(null);
  const up = useUploader();
  // 올릴 하위 폴더(연결한 폴더마다 기억) — "" 는 그 폴더 바로 안, NEW 는 새 폴더 이름 입력
  const NEW = ":new";
  const subKey = `bmp-album-sub-${dest === "bmp" ? "bmp" : rootList[Number(dest)]}`;
  const [subs, setSubs] = useState<Record<string, string>>({});
  const sub0 = subs[subKey] ?? (() => { try { return localStorage.getItem(subKey) ?? ""; } catch { return ""; } })();
  const setSub = (v: string) => { setSubs((m) => ({ ...m, [subKey]: v })); if (v !== NEW) try { localStorage.setItem(subKey, v); } catch { /* 없어도 됨 */ } };
  const [newName, setNewName] = useState("");
  const dirs = useQuery({ queryKey: ["album-dirs", dest], queryFn: () => api.get<{ dirs: string[] }>(`/api/album/dirs?root=${dest}`), enabled: dest !== "bmp" });
  // 기억한 폴더가 사라졌으면 "바로 이 폴더"로
  const sub = sub0 === NEW || !sub0 || dirs.data?.dirs.includes(sub0) ? sub0 : "";
  const [folderUp, setFolderUp] = useState<string | null>(null);
  const nOf = (c: { photo: number; video: number }) => (kind ? c[kind] : c.photo + c.video);
  // 보기: 날짜별(모두 한 번에) / 폴더별(연결한 폴더 트리 그대로)
  const [view, setViewRaw] = useState<"date" | "folder">(() => { try { return localStorage.getItem("bmp-album-view") === "folder" ? "folder" : "date"; } catch { return "date"; } });
  const setView = (v: "date" | "folder") => { setViewRaw(v); try { localStorage.setItem("bmp-album-view", v); } catch { /* 없어도 됨 */ } };
  const [cur, setCur] = useState<{ root: number; dir: string } | null>(null); // null = 맨 위(연결 폴더 목록)
  const [unit, setUnitRaw] = useState<Unit>(() => { try { const v = localStorage.getItem("bmp-album-unit"); return v === "day" || v === "week" || v === "year" ? v : "month"; } catch { return "month"; } });
  const setUnit = (v: Unit) => { setUnitRaw(v); try { localStorage.setItem("bmp-album-unit", v); } catch { /* 없어도 됨 */ } };
  const [closedYears, setClosedYears] = useState<Set<string>>(new Set());
  // 폴더 나무 — 연결한 폴더마다 하위 폴더 전체를 접고 펴서 본다(누르면 그 폴더로)
  const [treeOpen, setTreeOpen] = useState<Set<string>>(new Set());
  type TNode = { key: string; root: number; dir: string; name: string; n: number; kids: Map<string, TNode> };
  const tree = (() => {
    const tops = new Map<number, TNode>();
    for (const f of sum.data?.folders ?? []) {
      const n = nOf(f); if (!n) continue;
      let t = tops.get(f.root);
      if (!t) { t = { key: `${f.root}|`, root: f.root, dir: "", name: f.root === -1 ? "BMP(일기용)" : (rootList[f.root] ?? "").split(/[\\/]/).pop() || String(f.root), n: 0, kids: new Map() }; tops.set(f.root, t); }
      t.n += n;
      let cur0 = t;
      for (const part of f.dir ? f.dir.split("/") : []) {
        const dir = cur0.dir ? `${cur0.dir}/${part}` : part;
        let k = cur0.kids.get(part);
        if (!k) { k = { key: `${f.root}|${dir}`, root: f.root, dir, name: part, n: 0, kids: new Map() }; cur0.kids.set(part, k); }
        k.n += n; cur0 = k;
      }
    }
    return [...tops.values()];
  })();
  const treeRows = (ns: TNode[], depth: number): React.ReactNode[] => ns.flatMap((t) => {
    const open = treeOpen.has(t.key), here = cur?.root === t.root && cur?.dir === t.dir;
    return [
      <li key={t.key} className={here ? "on" : undefined} style={{ paddingLeft: depth * 16 }}>
        {t.kids.size ? <button type="button" className="ph-tree-tog" aria-label={open ? "접기" : "펴기"} onClick={() => setTreeOpen((s) => { const n = new Set(s); if (n.has(t.key)) n.delete(t.key); else n.add(t.key); return n; })}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button> : <span className="ph-tree-tog" />}
        <button type="button" className="ph-tree-name" onClick={() => setCur({ root: t.root, dir: t.dir })}><FolderOpen size={14} aria-hidden /> {t.name} <small className="faint">{t.n.toLocaleString()}</small></button>
      </li>,
      ...(open ? treeRows([...t.kids.values()].sort((a, b) => a.name.localeCompare(b.name, "ko")), depth + 1) : []),
    ];
  });
  const ask = useAsk();
  // 폴더별 보기: 지금 폴더 바로 안 파일만 받는다
  const fq = useQuery({ queryKey: ["album", "f", cur?.root, cur?.dir], queryFn: () => api.get<Item[]>(`/api/album?root=${cur!.root}&dir=${encodeURIComponent(cur!.dir)}`), enabled: view === "folder" && !!cur });
  const folderFiles = (fq.data ?? []).filter((x) => !kind || x.type === kind);
  const subDirs = (() => {
    const m = new Map<string, { name: string; n: number; cover: SumFolder["cover"] }>();
    const add = (k: string, name: string, f: SumFolder) => { const n = nOf(f); if (!n) return; const e = m.get(k); if (e) e.n += n; else m.set(k, { name, n, cover: f.cover }); };
    const fs = sum.data?.folders ?? [];
    if (!cur) {
      rootList.forEach((r, i) => { for (const f of fs) if (f.root === i) add(String(i), r.split(/[\\/]/).pop() || r, f); });
      for (const f of fs) if (f.root === -1) add("-1", "BMP(일기용)", f);
      return m;
    }
    if (cur.root === -1) return m;
    const pre = cur.dir ? `${cur.dir}/` : "";
    for (const f of fs) {
      if (f.root !== cur.root || !f.dir.startsWith(pre) || f.dir === cur.dir) continue;
      const name = f.dir.slice(pre.length).split("/")[0];
      add(name, name, f);
    }
    return new Map([...m].sort((a, b) => a[0].localeCompare(b[0], "ko")));
  })();
  const renameDir = async (dir: string) => {
    if (!cur || cur.root < 0) return;
    const old = dir.split("/").pop() ?? "";
    const name = await ask({ title: "폴더 이름 바꾸기", label: "새 이름 — PC 의 원본 폴더 이름도 바뀝니다", initial: old, confirmLabel: "바꾸기" });
    if (!name || name === old) return;
    try { await api.send("POST", "/api/album/rename-dir", { root: cur.root, dir, name }); toast({ text: "폴더 이름을 바꿨습니다(원본도)" }); qc.invalidateQueries({ queryKey: ["album"] }); if (cur.dir === dir) setCur({ ...cur, dir: [...dir.split("/").slice(0, -1), name].join("/") }); } catch (e) { onError(e); }
  };
  const renameFile = async (it: Item) => {
    if (it.id == null) return;
    const base = (it.file ?? "").replace(/\.[^.]+$/, "");
    const name = await ask({ title: "파일 이름 바꾸기", label: "새 이름(확장자는 그대로) — PC 의 원본 파일 이름도 바뀝니다", initial: base, confirmLabel: "바꾸기" });
    if (!name || name === base) return;
    try { await api.send("POST", `/api/album/f/${it.id}/rename`, { name }); toast({ text: "파일 이름을 바꿨습니다(원본도)" }); qc.invalidateQueries({ queryKey: ["album"] }); } catch (e) { onError(e); }
  };
  const counts = (sum.data?.months ?? []).reduce((a, m) => ({ photo: a.photo + m.photo, video: a.video + m.video }), { photo: 0, video: 0 });
  const monthList = (sum.data?.months ?? []).filter((m) => nOf(m) > 0);
  const folderMonths = new Map<string, { item: Item; idx: number }[]>();
  folderFiles.forEach((item, idx) => { const k = item.day.slice(0, 7); folderMonths.set(k, [...(folderMonths.get(k) ?? []), { item, idx }]); });
  /** 한 달 묶음 — list 는 크게 보기에서 좌우로 넘길 범위 */
  const block = (m: string, xs: { item: Item; idx: number }[], list: Item[]) => (
    <>
      <h2 className="h2" style={{ margin: "0 0 8px" }}>{Number(m.slice(0, 4))}년 {Number(m.slice(5))}월 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>{xs.length}개</span>
        {sel && (() => { const all = xs.every(({ item }) => sel.has(item.name)); return <button type="button" className="linkish" style={{ fontSize: 13, marginLeft: 8, fontWeight: 400 }} onClick={() => { const n = new Map(sel); xs.forEach(({ item }) => (all ? n.delete(item.name) : n.set(item.name, item))); setSel(n); }}>{all ? "이 달 빼기" : "이 달 전부 고르기"}</button>; })()}
      </h2>
      {subGroups(more.has(m) ? xs : xs.slice(0, SHOW), unit).map(([label, g]) => (
        <div key={label || "all"}>
          {label && <h3 className="ph-sub">{label} <span className="faint" style={{ fontSize: 12.5, fontWeight: 400 }}>{g.length}개</span></h3>}
          <div className="ph-grid">
            {g.map(({ item, idx }) => (
              <div key={item.name} className={`ph-cell${sel?.has(item.name) ? " picked" : ""}`}>
                <MediaThumb a={{ src: item.url, type: item.type, thumb: item.thumb }} onClick={() => { if (!sel) return setOpen({ list, i: idx }); const n = new Map(sel); if (n.has(item.name)) n.delete(item.name); else n.set(item.name, item); setSel(n); }} />
                {sel && <span className="ph-check" aria-hidden>{sel.has(item.name) ? "✓" : ""}</span>}
                <span className="ph-day">{Number(item.day.slice(5, 7))}.{Number(item.day.slice(8))}{item.diary ? " · 일기" : ""}</span>
                <span className="ph-where" title={item.where ? `${item.where} › ${item.file}` : "BMP(일기용)"}>{item.where ?? "BMP 일기"}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
      {xs.length > SHOW && !more.has(m) && <Btn small variant="ghost" onClick={() => setMore((s) => new Set(s).add(m))}>{xs.length - SHOW}개 더 보기</Btn>}
    </>
  );
  const del = async (it: Item) => {
    const inFolder = it.id != null;
    if (!(await confirm({ title: "이 파일을 지울까요?", body: inFolder ? `${it.source} 폴더의 ${it.file} 을(를) 휴지통으로 보냅니다(휴지통에서 되살릴 수 있음).` : it.diary ? `${it.diary} 일기에서도 빠집니다.` : "BMP 에 올린 파일이라 되돌릴 수 없습니다.", confirmLabel: inFolder ? "휴지통으로" : "지우기", danger: true }))) return;
    try {
      await api.send("DELETE", inFolder ? `/api/album/f/${it.id}` : `/api/diary-photo/${it.name}`);
      setOpen(null); qc.invalidateQueries({ queryKey: ["album"] }); qc.invalidateQueries({ queryKey: ["diary"] });
    } catch (e) { onError(e); }
  };
  /** 고른 폴더로 올리기(진행률은 파일 단위) */
  const uploadToFolder = async (files: FileList | File[]) => {
    let ok = 0, dup = 0;
    const where = sub === NEW ? newName.trim() : sub;
    if (sub === NEW && !where) { onError(new Error("새 폴더 이름을 적어 주세요.")); return 0; }
    let list = [...files];
    try {
      // 먼저 '이미 올렸던 사진인지' 확인 — 내용 지문(300MB 이하만 계산) + 이름·크기. 있는 것은 보내지 않는다
      setFolderUp("이미 올린 사진인지 확인 중");
      const items = [];
      for (const [i, f] of list.entries()) {
        setFolderUp(`확인 중 ${i + 1}/${list.length}`);
        items.push({ name: f.name, size: f.size, sha: await sha256Of(f) });
      }
      const r = await api.send<{ results: { exists: boolean }[] }>("POST", "/api/album/check", { items }).catch(() => null);
      if (r) { const keep = list.filter((_, i) => !r.results[i]?.exists); dup = list.length - keep.length; list = keep; }
      for (let i = 0; i < list.length; i++) {
        setFolderUp(`${i + 1}/${list.length} 올리는 중`);
        try {
          const fd = new FormData(); fd.append("file", list[i], list[i].name);
          const res = await api.form<{ duplicate?: boolean }>(`/api/album/upload?root=${dest}&sub=${encodeURIComponent(where)}`, fd);
          if (res?.duplicate) dup++; else ok++;
        } catch (e) { onError(e); }
      }
    } finally { setFolderUp(null); }
    if (dup) toast({ text: `이미 올린 사진 ${dup}개는 건너뛰었습니다` });
    if (sub === NEW && ok) { setSub(where); setNewName(""); void dirs.refetch(); }
    return ok;
  };
  return (
    <>
      <div className="page-head">
        <div><h1>사진첩</h1><p>연결한 PC 폴더와 일기에 붙인 사진·동영상을 촬영일별로 모아 봅니다.{rootList.length ? ` 폴더 ${rootList.length}개 연결됨.` : ""}</p></div>
        <span className="row" style={{ gap: 6 }}>
          {rootList.length > 0 && <Btn icon={RefreshCw} disabled={!!roots.data?.scan.running} onClick={async () => { await api.send("POST", "/api/album/rescan"); toast({ text: "폴더를 다시 읽습니다" }); qc.invalidateQueries({ queryKey: ["album-roots"] }); setTimeout(() => qc.invalidateQueries({ queryKey: ["album"] }), 4000); }}>{roots.data?.scan.running ? `읽는 중 ${roots.data.scan.done}` : "다시 읽기"}</Btn>}
          <Btn icon={CheckSquare} onClick={() => setSel(sel ? null : new Map())}>{sel ? "고르기 끝" : "고르기"}</Btn>
          <Btn icon={CloudUpload} onClick={() => setAuto(true)}>자동올리기</Btn>
          <Btn icon={FolderOpen} onClick={() => setFolders(true)}>폴더</Btn>
        </span>
      </div>
      {!rootList.length && !roots.isLoading && <p className="notice" style={{ marginBottom: 12 }}><FolderOpen size={16} aria-hidden /> 내 사진 폴더를 연결하면 그 안의 사진·동영상이 여기에 모입니다. <button type="button" className="linkish" onClick={() => setFolders(true)}>폴더 연결</button></p>}
      <section className="panel row" style={{ flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
        <div className="seg" role="tablist" aria-label="종류">
          <button type="button" className={!kind ? "on" : undefined} onClick={() => setKind("")}>전체 {counts.photo + counts.video}</button>
          <button type="button" className={kind === "photo" ? "on" : undefined} onClick={() => setKind("photo")}>사진 {counts.photo}</button>
          <button type="button" className={kind === "video" ? "on" : undefined} onClick={() => setKind("video")}>동영상 {counts.video}</button>
        </div>
        <span style={{ flex: 1 }} />
        {rootList.length > 0 && (
          <label className="row" style={{ gap: 6, fontSize: 13 }}>올릴 곳
            <select value={dest} onChange={(e) => { const v = e.target.value === "bmp" ? "bmp" : rootList[Number(e.target.value)] ?? "bmp"; setTarget(v); try { localStorage.setItem("bmp-album-target-path", v); } catch { /* 없어도 됨 */ } }}>
              {rootList.map((r, i) => <option key={r} value={String(i)}>{r.split(/[\\/]/).pop() || r}</option>)}
              <option value="bmp">BMP(일기용)</option>
            </select>
          </label>
        )}
        {dest !== "bmp" && (
          <label className="row" style={{ gap: 6, fontSize: 13 }}>안쪽 폴더
            <select value={sub} onChange={(e) => setSub(e.target.value)} style={{ maxWidth: 220 }}>
              <option value="">(바로 이 폴더)</option>
              {dirs.data?.dirs.map((d) => <option key={d} value={d}>{d.split("/").map((_, i, a) => (i < a.length - 1 ? "　" : "")).join("")}{d.split("/").pop()}</option>)}
              <option value={NEW}>＋ 새 폴더 만들기…</option>
            </select>
          </label>
        )}
        {dest !== "bmp" && sub === NEW && <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="새 폴더 이름(예: 2026 제주)" aria-label="새 폴더 이름" style={{ width: 180 }} />}
        {dest === "bmp" && <label className="row" style={{ gap: 6, fontSize: 13 }}>날짜 <input type="date" value={day} onChange={(e) => setDay(e.target.value || ymdToday())} /></label>}
        <Btn variant="primary" icon={ImagePlus} disabled={!!up.status || !!folderUp} onClick={() => file.current?.click()}>{up.status ?? folderUp ?? "사진·동영상 올리기"}</Btn>
        <input ref={file} type="file" accept="image/*,video/*" multiple hidden onChange={async (e) => {
          const fs = e.target.files ? [...e.target.files] : null; e.target.value = "";
          if (!fs?.length) return;
          const n = dest === "bmp" ? (await up.run(day, fs)).length : await uploadToFolder(fs);
          if (n) { toast({ text: `${n}개 올렸습니다` }); qc.invalidateQueries({ queryKey: ["album"] }); }
        }} />
      </section>
      <div className="row" style={{ gap: 8, margin: "0 0 10px", flexWrap: "wrap" }}>
        <div className="seg" role="tablist" aria-label="보기">
          <button type="button" className={view === "date" ? "on" : undefined} onClick={() => setView("date")}>날짜별</button>
          <button type="button" className={view === "folder" ? "on" : undefined} onClick={() => setView("folder")}>폴더별(트리)</button>
        </div>
        <div className="seg" role="tablist" aria-label="묶는 단위">
          {([["day", "일별"], ["week", "주별"], ["month", "월별"], ["year", "연별"]] as const).map(([k, l]) => <button key={k} type="button" className={unit === k ? "on" : undefined} onClick={() => setUnit(k)}>{l}</button>)}
        </div>
        {view === "folder" && (
          <nav className="row ph-crumbs" aria-label="폴더 위치" style={{ gap: 4, flexWrap: "wrap" }}>
            <button type="button" className="linkish" onClick={() => setCur(null)}>전체</button>
            {cur && <>›<button type="button" className="linkish" onClick={() => setCur({ root: cur.root, dir: "" })}>{cur.root === -1 ? "BMP(일기용)" : (rootList[cur.root] ?? "").split(/[\\/]/).pop()}</button></>}
            {cur?.dir && cur.dir.split("/").map((p, i, a) => <span key={i} className="row" style={{ gap: 4 }}>›<button type="button" className="linkish" onClick={() => setCur({ root: cur.root, dir: a.slice(0, i + 1).join("/") })}>{p}</button></span>)}
            {cur && cur.root >= 0 && cur.dir && <Btn small variant="ghost" icon={Pencil} onClick={() => void renameDir(cur.dir)}>이 폴더 이름 바꾸기</Btn>}
          </nav>
        )}
      </div>
      {view === "folder" && tree.length > 0 && (
        <details className="ph-tree" open>
          <summary>폴더 나무</summary>
          <ul>{treeRows(tree, 0)}</ul>
        </details>
      )}
      {view === "folder" && subDirs.size > 0 && (
        <div className="ph-folders">
          {[...subDirs].map(([k, f]) => (
            <div key={k} className="ph-folder">
              <button type="button" className="ph-folder-open" onClick={() => setCur(!cur ? { root: Number(k), dir: "" } : { root: cur.root, dir: cur.dir ? `${cur.dir}/${k}` : k })}>
                <span className="ph-folder-cover">{f.cover.type === "photo" || f.cover.thumb ? <img src={f.cover.thumb ?? f.cover.url} alt="" loading="lazy" /> : <FolderOpen size={28} />}</span>
                <b>{f.name}</b><small className="faint">{f.n.toLocaleString()}개</small>
              </button>
              {cur && cur.root >= 0 && <button type="button" className="ph-folder-ren" aria-label={`${f.name} 이름 바꾸기`} title="이름 바꾸기(원본 폴더도)" onClick={() => void renameDir(cur.dir ? `${cur.dir}/${k}` : k)}><Pencil size={13} /></button>}
            </div>
          ))}
        </div>
      )}
      {view === "folder" ? (!cur ? null : fq.isLoading ? <Loading /> : fq.error ? <ErrorNote error={fq.error} /> : !folderFiles.length ? <p className="faint">이 폴더에는 바로 들어 있는 사진이 없습니다{subDirs.size ? " — 위 폴더를 눌러 들어가세요" : ""}.</p> : (
        <div className="stack" style={{ gap: 18 }}>
          {[...folderMonths].map(([m, xs]) => <section key={m}>{block(m, xs, folderFiles)}</section>)}
        </div>
      )) : sum.isLoading ? <Loading /> : sum.error ? <ErrorNote error={sum.error} /> : !monthList.length ? (
        <Empty title="아직 사진·동영상이 없습니다.">위에서 올리거나, 일기에서 첨부하면 여기에 모입니다.</Empty>
      ) : (
        <div className="stack" style={{ gap: 18 }}>
          {unit === "year"
            ? [...new Set(monthList.map((m) => m.m.slice(0, 4)))].map((y) => {
                const ms = monthList.filter((m) => m.m.startsWith(y));
                const open = !closedYears.has(y);
                return (
                  <section key={y} className="ph-year">
                    <button type="button" className="ph-year-head" aria-expanded={open} onClick={() => setClosedYears((s) => { const n = new Set(s); if (n.has(y)) n.delete(y); else n.add(y); return n; })}>
                      {open ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />} {y}년 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>{ms.reduce((a, m) => a + nOf(m), 0).toLocaleString()}개 · {ms.length}개월</span>
                    </button>
                    {open && <div className="stack" style={{ gap: 18 }}>{ms.map((m) => <MonthSection key={m.m} m={m.m} n={nOf(m)} kind={kind}>{(xs) => block(m.m, xs.map((item, idx) => ({ item, idx })), xs)}</MonthSection>)}</div>}
                  </section>
                );
              })
            : monthList.map((m) => <MonthSection key={m.m} m={m.m} n={nOf(m)} kind={kind}>{(xs) => block(m.m, xs.map((item, idx) => ({ item, idx })), xs)}</MonthSection>)}
        </div>
      )}
      {folders && <FolderSheet onClose={() => setFolders(false)} />}
      {auto && <AutoUploadSheet onClose={() => setAuto(false)} />}
      {sel && <SelectBar sel={sel} setSel={setSel} onDone={() => setSel(null)} />}
      {open != null && (
        <Lightbox items={open.list.map((x) => ({ src: x.url, type: x.type }))} index={open.i} onClose={() => setOpen(null)} extra={(_a, i) => {
          const it = open.list[i];
          return <>
            <span className="faint" style={{ fontSize: 12.5 }}>{it.day.replace(/-/g, ".")} · {(it.size / 1048576).toFixed(1)}MB{it.where ? ` · ${it.where} › ${it.file}` : ""}</span>
            <Link className="btn btn-ghost btn-sm" to={`/diary?day=${it.diary ?? it.day}`}><NotebookPen size={15} /> 그날 일기</Link>
            {it.id != null && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void renameFile(it)} aria-label="이름 바꾸기" title="이름 바꾸기(원본 파일도)"><Pencil size={15} /></button>}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void del(it)} aria-label="지우기"><Trash2 size={15} /></button>
          </>;
        }} />
      )}
    </>
  );
}
