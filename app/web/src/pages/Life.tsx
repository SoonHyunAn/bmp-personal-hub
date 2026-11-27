import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ImagePlus, MapPin, RotateCcw, RotateCw, Search, Trash2, Type, X } from "lucide-react";
import { api, fmtDate } from "../api";
import { Btn, useConfirm, useErrorToast, useToast } from "../ui";
import { Lightbox, MediaThumb, useUploader, type Att } from "./Photos";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// ───────── 일기 (꾸미기)
type El = { id: string; type: "photo" | "video" | "sticker" | "text"; x: number; y: number; w: number; h: number; rot: number; src?: string; shape?: string; text?: string; color?: string; font?: string; size?: number; bg?: string };
type Entry = { day: string; mood: string | null; weather: string | null; body: string; tags: string | null; layout: string | null; paper: string | null; place: string | null; lat: number | null; lng: number | null; media: string | null; updated_at: string; who?: string; mine?: boolean; whoName?: string };
const MOODS = ["😀", "🙂", "😐", "😔", "😢", "😡", "😴", "🥳"];
const WEATHERS = ["맑음", "흐림", "비", "눈", "바람"];
const PAPERS: [string, string][] = [["plain", "흰 종이"], ["lined", "줄 노트"], ["grid", "모눈"], ["dot", "점"], ["kraft", "크라프트"], ["pink", "분홍"], ["sky", "하늘"], ["night", "밤"]];
const SHAPES: [string, string][] = [["rect", "네모"], ["round", "둥근"], ["circle", "원"], ["polaroid", "폴라로이드"], ["tape", "테이프"], ["heart", "하트"]];
const STICKERS = ["⭐", "🌸", "🍀", "☁️", "🌈", "💖", "🎀", "🔥", "☕", "🍰", "🐶", "🐱", "🎵", "✈️", "🌙", "☀️", "🍂", "❄️", "🎉", "📌", "✔️", "💡", "🧸", "🍓"];
const TAPES = ["#f7c6d0", "#c9e4de", "#fde68a", "#c7d2fe", "#e9d5ff"];
const FONTS: [string, string][] = [["", "기본"], ["'Gaegu', cursive", "손글씨(개구)"], ["'Nanum Pen Script', cursive", "펜글씨"], ["'Jua', sans-serif", "동글"], ["'Gowun Batang', serif", "바탕"]];
const PAGE_W = 600, PAGE_H = 820;
const uid = () => Math.random().toString(36).slice(2, 9);

function DiaryCanvas({ els, setEls, paper, day }: { els: El[]; setEls: (f: (x: El[]) => El[]) => void; paper: string; day: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1.4, el.clientWidth / PAGE_W)));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const upd = (id: string, p: Partial<El>) => setEls((xs) => xs.map((e) => (e.id === id ? { ...e, ...p } : e)));
  const drag = (e: React.PointerEvent, el: El, mode: "move" | "size") => {
    if (editing === el.id && mode === "move") return;
    e.preventDefault(); e.stopPropagation(); setSel(el.id);
    const x0 = e.clientX, y0 = e.clientY, s = { ...el };
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / scale, dy = (ev.clientY - y0) / scale;
      if (mode === "move") upd(el.id, { x: Math.round(Math.max(-s.w / 2, Math.min(PAGE_W - s.w / 2, s.x + dx))), y: Math.round(Math.max(-s.h / 2, Math.min(PAGE_H - s.h / 2, s.y + dy))) });
      else { const r = s.w / s.h; const w = Math.max(30, s.w + dx); upd(el.id, { w: Math.round(w), h: Math.round(el.type === "text" ? Math.max(24, s.h + dy) : w / r) }); }
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  const cur = els.find((e) => e.id === sel);
  const z = (d: number) => { if (!cur) return; setEls((xs) => { const i = xs.findIndex((e) => e.id === cur.id); const j = Math.max(0, Math.min(xs.length - 1, i + d)); const n = [...xs]; [n[i], n[j]] = [n[j], n[i]]; return n; }); };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {cur && (
        <div className="row diary-sel-tools" style={{ gap: 4, flexWrap: "wrap" }}>
          <Btn small variant="ghost" icon={RotateCcw} aria-label="왼쪽으로 돌리기" onClick={() => upd(cur.id, { rot: cur.rot - 8 })} />
          <Btn small variant="ghost" icon={RotateCw} aria-label="오른쪽으로 돌리기" onClick={() => upd(cur.id, { rot: cur.rot + 8 })} />
          <Btn small variant="ghost" icon={ArrowUp} aria-label="앞으로" onClick={() => z(1)} />
          <Btn small variant="ghost" icon={ArrowDown} aria-label="뒤로" onClick={() => z(-1)} />
          {(cur.type === "photo" || cur.type === "video") && <select value={cur.shape ?? "rect"} onChange={(e) => upd(cur.id, { shape: e.target.value })} aria-label="사진 모양">{SHAPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
          {cur.type === "text" && <>
            <select value={cur.font ?? ""} onChange={(e) => upd(cur.id, { font: e.target.value })} aria-label="글꼴">{FONTS.map(([k, l]) => <option key={l} value={k}>{l}</option>)}</select>
            <input type="number" min={10} max={80} value={cur.size ?? 20} onChange={(e) => upd(cur.id, { size: Number(e.target.value) })} style={{ width: 60 }} aria-label="글자 크기" />
            <input type="color" value={cur.color ?? "#333333"} onChange={(e) => upd(cur.id, { color: e.target.value })} aria-label="글자 색" />
            <select value={cur.bg ?? ""} onChange={(e) => upd(cur.id, { bg: e.target.value })} aria-label="글상자 바탕"><option value="">바탕 없음</option><option value="memo">메모지</option><option value="bubble">말풍선</option><option value="label">라벨</option></select>
          </>}
          <Btn small variant="danger" icon={Trash2} onClick={() => { setEls((xs) => xs.filter((e) => e.id !== cur.id)); setSel(null); }}>빼기</Btn>
        </div>
      )}
      <div ref={wrap} className="diary-wrap" style={{ height: PAGE_H * scale }} onPointerDown={() => { setSel(null); setEditing(null); }}>
        <div className={`diary-page paper-${paper}`} style={{ width: PAGE_W, height: PAGE_H, transform: `scale(${scale})` }}>
          <div className="diary-date">{day.replace(/-/g, ". ")}</div>
          {els.map((el) => (
            <div key={el.id} className={`d-el d-${el.type}${el.shape ? ` sh-${el.shape}` : ""}${el.bg ? ` tb-${el.bg}` : ""}${sel === el.id ? " on" : ""}`}
              style={{ left: el.x, top: el.y, width: el.w, height: el.h, transform: `rotate(${el.rot}deg)`, color: el.color, fontFamily: el.font || undefined, fontSize: el.type === "sticker" ? el.h * 0.8 : el.size }}
              onPointerDown={(e) => drag(e, el, "move")} onDoubleClick={() => el.type === "text" && setEditing(el.id)}>
              {el.type === "photo" && <img src={el.src} alt="" draggable={false} />}
              {el.type === "video" && <video src={el.src} muted loop autoPlay playsInline />}
              {el.type === "sticker" && (el.src?.startsWith("tape:") ? <span className="d-tape" style={{ background: el.src.slice(5) }} /> : <span>{el.src}</span>)}
              {el.type === "text" && (editing === el.id
                ? <textarea autoFocus value={el.text ?? ""} onChange={(e) => upd(el.id, { text: e.target.value })} onPointerDown={(e) => e.stopPropagation()} style={{ fontFamily: "inherit", fontSize: "inherit", color: "inherit" }} />
                : <div className="d-text">{el.text || "두 번 눌러 쓰기"}</div>)}
              {sel === el.id && <span className="d-handle" onPointerDown={(e) => drag(e, el, "size")} aria-label="크기" />}
            </div>
          ))}
        </div>
      </div>
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>끌어서 옮기고, 오른쪽 아래 점으로 크기를 바꿉니다. 글상자는 두 번 눌러 씁니다.</p>
    </div>
  );
}

export function DiaryPage() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const onError = useErrorToast();
  const [month, setMonth] = useState(() => { const d = new URLSearchParams(window.location.search).get("day"); return d && /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : ymd(new Date()).slice(0, 7); });
  const [q, setQ] = useState("");
  const [sp] = useSearchParams();
  const [day, setDay] = useState(() => (/^\d{4}-\d{2}-\d{2}$/.test(sp.get("day") ?? "") ? sp.get("day")! : ymd(new Date())));
  useEffect(() => { const d = sp.get("day"); if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) { setDay(d); setMonth(d.slice(0, 7)); } }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState<"write" | "deco">(() => { try { return (localStorage.getItem("bmp-diary-mode") as "write" | "deco") || "write"; } catch { return "write"; } });
  const list = useQuery({ queryKey: ["diary", month, q], queryFn: () => api.get<Entry[]>(q ? `/api/diary?q=${encodeURIComponent(q)}` : `/api/diary?month=${month}`) });
  // 쓰는 건 내 일기, 같은 날 상대 일기는 아래에 같이 보임(2026-11-19 사람별)
  const cur = list.data?.find((e) => e.day === day && e.mine !== false);
  const others = (list.data ?? []).filter((e) => e.day === day && e.mine === false);
  const [f, setF] = useState({ mood: "", weather: "", body: "", tags: "", paper: "plain", place: "", lat: null as number | null, lng: null as number | null });
  const [els, setEls] = useState<El[]>([]);
  const [att, setAtt] = useState<Att[]>([]);
  const [view, setView] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const attRef = useRef<HTMLInputElement>(null);
  const up = useUploader();
  useEffect(() => {
    setF({ mood: cur?.mood ?? "", weather: cur?.weather ?? "", body: cur?.body ?? "", tags: cur?.tags ?? "", paper: cur?.paper ?? "plain", place: cur?.place ?? "", lat: cur?.lat ?? null, lng: cur?.lng ?? null });
    try { setEls(cur?.layout ? JSON.parse(cur.layout) : []); } catch { setEls([]); }
    try { setAtt(cur?.media ? JSON.parse(cur.media) : []); } catch { setAtt([]); }
  }, [day, cur?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (over?: { media?: Att[]; layout?: El[] }) => { try { await api.send("PUT", `/api/diary/${day}`, { ...f, layout: over?.layout ?? els, media: over?.media ?? att }); toast({ text: "저장했습니다" }); qc.invalidateQueries({ queryKey: ["diary"] }); qc.invalidateQueries({ queryKey: ["album"] }); } catch (e) { onError(e); } };
  /** 첨부 — 개수 제한 없이 사진·동영상. 올리면 바로 저장해 사진첩에도 보인다 */
  const attach = async (files: FileList | File[]) => {
    const r = await up.run(day, files);
    if (!r.length) return;
    const next = [...att, ...r];
    setAtt(next);
    await save({ media: next });
  };
  const setM = (m: "write" | "deco") => { setMode(m); try { localStorage.setItem("bmp-diary-mode", m); } catch { /* 없어도 됨 */ } };
  const add = (e: Omit<El, "id" | "x" | "y" | "rot"> & Partial<El>) => setEls((xs) => [...xs, { id: uid(), x: 80 + Math.round(Math.random() * 200), y: 90 + Math.round(Math.random() * 300), rot: Math.round(Math.random() * 10 - 5), ...e }]);
  const addPhotos = async (files: FileList) => {
    for (const a of await up.run(day, files)) {
      let ratio = 4 / 3;
      if (a.type === "video") {
        const v = document.createElement("video"); v.preload = "metadata"; v.src = a.src;
        await new Promise((ok) => { v.onloadedmetadata = ok; v.onerror = ok; setTimeout(ok, 4000); });
        if (v.videoWidth && v.videoHeight) ratio = v.videoWidth / v.videoHeight;
      } else {
        const img = new Image(); img.src = a.src; await img.decode().catch(() => {});
        if (img.naturalWidth && img.naturalHeight) ratio = img.naturalWidth / img.naturalHeight;
      }
      add({ type: a.type, src: a.src, shape: "polaroid", w: 220, h: Math.round(220 / ratio) });
      setM("deco");
    }
  };
  const locate = () => {
    if (!navigator.geolocation) { toast({ text: "이 브라우저는 위치를 알 수 없습니다", tone: "error" }); return; }
    navigator.geolocation.getCurrentPosition(async (p) => {
      try { const r = await api.get<{ place: string | null }>(`/api/diary/geocode?lat=${p.coords.latitude}&lng=${p.coords.longitude}`); setF((x) => ({ ...x, place: r.place ?? x.place, lat: p.coords.latitude, lng: p.coords.longitude })); } catch (e) { onError(e); }
    }, () => toast({ text: "위치 권한이 없어 가져오지 못했습니다. 장소를 직접 적어 주세요.", tone: "error" }), { timeout: 10_000 });
  };
  const shift = (n: number) => { const [y, m] = month.split("-").map(Number); setMonth(ymd(new Date(y, m - 1 + n, 1)).slice(0, 7)); };
  const [y, m] = month.split("-").map(Number);
  const first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate();
  const has = new Map<string, Entry>();
  for (const e of list.data ?? []) if (e.mine !== false || !has.has(e.day)) has.set(e.day, e); // 날짜 칸은 내 것 우선, 없으면 상대 것
  const otherDays = new Set((list.data ?? []).filter((e) => e.mine === false).map((e) => e.day));
  return (
    <>
      <div className="page-head"><div><h1>일기</h1><p>하루 한 편씩 각자 씁니다. 서로의 일기는 같이 볼 수 있고(고치기는 내 것만), 사진·동영상·스티커·글상자로 꾸밀 수 있습니다. 이 PC 에만 저장됩니다.</p></div></div>
      <div className="diary">
        <aside className="panel stack">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <Btn small variant="ghost" icon={ChevronLeft} aria-label="이전 달" onClick={() => shift(-1)} />
            <b>{y}년 {m}월</b>
            <Btn small variant="ghost" icon={ChevronRight} aria-label="다음 달" onClick={() => shift(1)} />
          </div>
          <div className="cal-grid">
            {["일", "월", "화", "수", "목", "금", "토"].map((w) => <b key={w} className="cal-w">{w}</b>)}
            {Array.from({ length: first.getDay() }).map((_, i) => <span key={`b${i}`} />)}
            {Array.from({ length: days }, (_, i) => ymd(new Date(y, m - 1, i + 1))).map((d) => (
              <button key={d} type="button" className={`diary-day${d === day ? " on" : ""}${d === ymd(new Date()) ? " today" : ""}`} onClick={() => { setDay(d); setQ(""); }}>
                <span>{Number(d.slice(8))}</span>{has.get(d)?.mood ?? (has.has(d) ? "•" : "")}{otherDays.has(d) && <i className="diary-other-dot" title="상대 일기 있음" />}
              </button>
            ))}
          </div>
          <label className="row" style={{ gap: 6 }}><Search size={14} aria-hidden /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="일기 검색" aria-label="일기 검색" style={{ flex: 1 }} /></label>
          {q && <ul className="brief-list">{(list.data ?? []).map((e) => <li key={`${e.day}-${e.who ?? ""}`}><button type="button" className="linkish" onClick={() => { setDay(e.day); setMonth(e.day.slice(0, 7)); setQ(""); }}>{e.day}</button>{e.whoName && <span className="chip chip-mini" style={{ marginLeft: 4 }}>{e.whoName}</span>} {e.mood} <span className="faint">{e.body.slice(0, 60)}</span></li>)}</ul>}
        </aside>
        <section className="panel stack">
          <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
            <h2 className="h2" style={{ margin: 0 }}>{day.replace(/-/g, ". ")}.</h2>
            <div className="seg" role="tablist" aria-label="일기 보기"><button type="button" className={mode === "write" ? "on" : ""} onClick={() => setM("write")}>쓰기</button><button type="button" className={mode === "deco" ? "on" : ""} onClick={() => setM("deco")}>꾸미기</button></div>
          </div>
          <div className="row" style={{ flexWrap: "wrap", gap: 4 }}>
            {MOODS.map((x) => <button key={x} type="button" className={`mood${f.mood === x ? " on" : ""}`} onClick={() => setF({ ...f, mood: f.mood === x ? "" : x })} aria-label={`기분 ${x}`}>{x}</button>)}
            <span style={{ width: 12 }} />
            {WEATHERS.map((x) => <button key={x} type="button" className={`chip chip-btn${f.weather === x ? " on" : ""}`} onClick={() => setF({ ...f, weather: f.weather === x ? "" : x })}>{x}</button>)}
          </div>
          <div className="row" style={{ gap: 6 }}>
            <MapPin size={15} aria-hidden />
            <input value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} placeholder="어디서(장소)" aria-label="장소" style={{ flex: 1 }} />
            <Btn small variant="ghost" onClick={locate}>지금 위치</Btn>
            {f.lat != null && f.lng != null && <a className="faint" style={{ fontSize: 12 }} href={`https://www.openstreetmap.org/?mlat=${f.lat}&mlon=${f.lng}#map=16/${f.lat}/${f.lng}`} target="_blank" rel="noreferrer noopener">지도</a>}
          </div>
          {mode === "write" ? (
            <textarea className="diary-body" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} placeholder="오늘은…" aria-label="일기" />
          ) : (
            <>
              <div className="row diary-tools" style={{ gap: 6, flexWrap: "wrap" }}>
                <Btn small icon={ImagePlus} disabled={!!up.status} onClick={() => fileRef.current?.click()}>{up.status ?? "사진·동영상"}</Btn>
                <Btn small icon={Type} onClick={() => add({ type: "text", text: "", w: 240, h: 90, size: 22, font: "'Gaegu', cursive", color: "#333333" })}>글상자</Btn>
                {f.body.trim() && <Btn small variant="ghost" onClick={() => add({ type: "text", text: f.body, w: 420, h: 260, size: 20, font: "'Gaegu', cursive", color: "#333333", bg: "memo" })}>쓴 글을 글상자로</Btn>}
                <select value={f.paper} onChange={(e) => setF({ ...f, paper: e.target.value })} aria-label="종이">{PAPERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <input ref={fileRef} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { if (e.target.files) void addPhotos(e.target.files); e.target.value = ""; }} />
              </div>
              <div className="sticker-bar" aria-label="스티커">
                {STICKERS.map((s) => <button key={s} type="button" onClick={() => add({ type: "sticker", src: s, w: 64, h: 64 })}>{s}</button>)}
                {TAPES.map((c) => <button key={c} type="button" aria-label="마스킹 테이프" onClick={() => add({ type: "sticker", src: `tape:${c}`, w: 150, h: 34 })}><span className="d-tape" style={{ background: c, width: 34, height: 12, display: "inline-block" }} /></button>)}
              </div>
              <DiaryCanvas els={els} setEls={setEls} paper={f.paper} day={day} />
            </>
          )}
          <div className="stack" style={{ gap: 6 }}>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <b style={{ fontSize: 13 }}>첨부</b><span className="faint" style={{ fontSize: 12 }}>{att.length ? `${att.length}개` : "사진·동영상을 몇 개든 붙일 수 있습니다"}</span>
              <span style={{ flex: 1 }} />
              <Btn small icon={ImagePlus} disabled={!!up.status} onClick={() => attRef.current?.click()}>{up.status ?? "사진·동영상 첨부"}</Btn>
              <input ref={attRef} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { const fs = e.target.files ? [...e.target.files] : null; e.target.value = ""; if (fs?.length) void attach(fs); }} />
            </div>
            {att.length > 0 && (
              <div className="diary-att">
                {att.map((a, i) => (
                  <div key={a.src} className="ph-cell">
                    <MediaThumb a={a} onClick={() => setView(i)} />
                    <button type="button" className="diary-att-x" aria-label="첨부에서 빼기" title="첨부에서 빼기(사진첩에는 남음)" onClick={() => { const next = att.filter((x) => x.src !== a.src); setAtt(next); void save({ media: next }); }}><X size={12} /></button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="row">
            <input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="태그(쉼표)" aria-label="태그" style={{ flex: 1 }} />
            <Btn variant="primary" onClick={() => void save()}>저장</Btn>
            {cur && <Btn variant="ghost" icon={Trash2} aria-label="이 일기 지우기" title="이 일기 지우기" onClick={async () => {
              if (!(await confirm({ title: `${day.replace(/-/g, ". ")}. 일기를 지울까요?`, body: "글·기분·꾸미기가 지워집니다. 붙인 사진·동영상은 사진첩에 남습니다.", confirmLabel: "지우기", danger: true }))) return;
              try { await api.send("DELETE", `/api/diary/${day}`); toast({ text: "일기를 지웠습니다" }); qc.invalidateQueries({ queryKey: ["diary"] }); qc.invalidateQueries({ queryKey: ["album"] }); } catch (e) { onError(e); }
            }}>지우기</Btn>}
          </div>
          {cur && <p className="faint" style={{ fontSize: 12, margin: 0 }}>마지막 저장 {fmtDate(cur.updated_at)} · 글·기분·꾸미기를 모두 비우고 저장하면 그날 일기가 지워집니다.</p>}
          {view != null && <Lightbox items={att} index={view} onClose={() => setView(null)} extra={(a) => <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setView(null); void (async () => {
            let ratio = 4 / 3;
            if (a.type === "photo") { const img = new Image(); img.src = a.src; await img.decode().catch(() => {}); if (img.naturalWidth) ratio = img.naturalWidth / img.naturalHeight; }
            else { const v = document.createElement("video"); v.preload = "metadata"; v.src = a.src; await new Promise((ok) => { v.onloadedmetadata = ok; v.onerror = ok; setTimeout(ok, 4000); }); if (v.videoWidth) ratio = v.videoWidth / v.videoHeight; }
            add({ type: a.type, src: a.src, shape: "polaroid", w: 220, h: Math.round(220 / ratio) }); setM("deco");
          })(); }}>꾸미기에 놓기</button>} />}
          {others.map((o) => <OtherDiary key={o.who} e={o} />)}
          <p className="faint" style={{ fontSize: 12, margin: 0 }}><Link to="/photos">사진첩</Link>에서 모든 사진·동영상을 모아 볼 수 있습니다.</p>
        </section>
      </div>
    </>
  );
}

/** 같은 날 상대가 쓴 일기 — 보기만 */
function OtherDiary({ e }: { e: Entry }) {
  let media: Att[] = [];
  try { media = e.media ? JSON.parse(e.media) : []; } catch { media = []; }
  return (
    <section className="diary-other">
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <b>{e.whoName ?? "상대"}의 일기 {e.mood ?? ""}{e.weather ? ` · ${e.weather}` : ""}</b>
        <span className="faint" style={{ fontSize: 12 }}>{e.place ? `${e.place} · ` : ""}{fmtDate(e.updated_at)}</span>
      </div>
      {e.body && <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{e.body}</p>}
      {media.length > 0 && <div className="diary-other-media">{media.slice(0, 12).map((m) => m.type === "video" ? <video key={m.src} src={m.src} controls preload="metadata" /> : <img key={m.src} src={m.src} alt="" loading="lazy" />)}</div>}
      {e.tags && <span className="faint" style={{ fontSize: 12 }}>#{e.tags.split(/[\s,]+/).filter(Boolean).join(" #")}</span>}
    </section>
  );
}
