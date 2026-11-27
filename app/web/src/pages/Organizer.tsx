import { useMemo, useRef, useState } from "react";
import { NavLink } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Copy, Download, FileDown, Pin, PinOff, Plus, Search, Trash2, Undo2, Upload } from "lucide-react";
import { api } from "../api";
import { Btn, Empty, ErrorNote, Loading, Sheet, useConfirm, useErrorToast, useToast } from "../ui";
import { addEvent, createMemo, deleteEvent, expandOccurrences, importEvents, loadCalendar, loadMemos, loadTrash, memoTitle, memosToMarkdown, purgeMemo, restoreMemo, searchMemos, sortMemos, todoToCalendar, trashMemo, updateEvent, updateMemo, type CalendarEvent, type Memo, type NewEvent } from "../lib/cal/store";
import { holidayMap } from "../lib/cal/holidays";
import { addMinutes, parseQuickAdd } from "../lib/cal/quick-add";
import { parseIcs, toIcs } from "../lib/cal/ics";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => ymd(new Date());
const Head = ({ title, desc }: { title: string; desc: string }) => <div className="page-head"><div><h1>{title}</h1><p>{desc}</p></div></div>;
/** 메모·일정을 고친 뒤 두 화면을 모두 새로 읽게 */
const refresh = (qc: ReturnType<typeof useQueryClient>) => { for (const k of [["cal"], ["memos"]]) void qc.invalidateQueries({ queryKey: k }); };

// ───────── 메모장
const MC: Record<string, string> = { yellow: "#fff5c2", green: "#dcf5dc", blue: "#dcecff", pink: "#ffe1ea", gray: "#ececec" };
/** 캘린더·메모 머리(한 메뉴, 탭 두 개) */
const CalMemoHead = ({ desc }: { desc: string }) => (
  <>
    <Head title="캘린더·메모" desc={desc} />
    <nav className="tabs" aria-label="캘린더·메모">
      <NavLink to="/calendar" className={({ isActive }) => `tab${isActive ? " active" : ""}`}>캘린더</NavLink>
      <NavLink to="/memo" className={({ isActive }) => `tab${isActive ? " active" : ""}`}>메모</NavLink>
    </nav>
  </>
);
export function MemoPage() {
  return <><CalMemoHead desc="색·고정·검색·휴지통이 있는 메모장입니다. 이 PC 에 저장되고 휴대폰에서도 같은 메모가 보입니다." /><Memos /></>;
}
function Memos() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const [q, setQ] = useState("");
  const [trash, setTrash] = useState(false);
  const [edit, setEdit] = useState<{ base: Memo | null; title: string; body: string; color: string; pinned: boolean } | null>(null);
  const list = useQuery({ queryKey: ["memos", trash], queryFn: () => (trash ? loadTrash() : loadMemos()) });
  const shown = useMemo(() => sortMemos(searchMemos(list.data ?? [], q)), [list.data, q]);
  const save = async () => {
    if (!edit) return;
    const draft = { title: edit.title, body: edit.body, color: edit.color as Memo["color"], pinned: edit.pinned };
    try {
      if (!edit.base) await createMemo(draft); else await updateMemo(edit.base, draft);
      refresh(qc); setEdit(null);
    } catch (e) { onError(e); }
  };
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <Btn variant="primary" icon={Plus} onClick={() => setEdit({ base: null, title: "", body: "", color: "yellow", pinned: false })}>새 메모</Btn>
        <label className="row" style={{ gap: 4 }}><Search size={14} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="낱말 여러 개로 찾기" /></label>
        <div className="seg"><button type="button" className={!trash ? "on" : ""} onClick={() => setTrash(false)}>메모</button><button type="button" className={trash ? "on" : ""} onClick={() => setTrash(true)}>휴지통</button></div>
        <Btn small icon={FileDown} onClick={() => { const blob = new Blob([memosToMarkdown(shown)], { type: "text/markdown" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `메모_${today()}.md`; a.click(); }}>마크다운으로 받기</Btn>
      </div>
      {list.isLoading ? <Loading /> : list.error ? <ErrorNote error={list.error} onRetry={() => list.refetch()} /> : !shown.length ? <Empty title={trash ? "휴지통이 비어 있습니다." : "메모가 없습니다."} /> : (
        <div className="lg-memos">{shown.map((m) => (
          <article key={m.id} className="lg-memo" style={{ background: MC[m.color] ?? MC.yellow }} onClick={() => !trash && setEdit({ base: m, title: m.title, body: m.body, color: m.color, pinned: m.pinned })}>
            {m.pinned && <Pin size={13} className="lg-pin" />}
            <b>{memoTitle(m)}</b>
            <p>{m.body.slice(0, 500)}</p>
            <small className="faint">{new Date(m.updated_at).toLocaleString("ko-KR")}</small>
            {trash && <div className="row" style={{ gap: 4 }}><Btn small icon={Undo2} onClick={async (e) => { e.stopPropagation(); await restoreMemo(m); refresh(qc); }}>되살리기</Btn><Btn small variant="ghost" icon={Trash2} onClick={async (e) => { e.stopPropagation(); await purgeMemo(m.id); refresh(qc); }}>영구 삭제</Btn></div>}
          </article>))}</div>
      )}
      {edit && (
        <Sheet title={edit.base ? memoTitle(edit.base) : "새 메모"} onClose={() => setEdit(null)} wide>
          <div className="stack">
            <input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} placeholder="제목(선택)" style={{ fontWeight: 700 }} />
            <textarea rows={16} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} autoFocus style={{ background: MC[edit.color] }} />
            <div className="row" style={{ gap: 6 }}>
              {Object.entries(MC).map(([k, c]) => <button key={k} type="button" aria-label={k} className={`lg-swatch${edit.color === k ? " on" : ""}`} style={{ background: c }} onClick={() => setEdit({ ...edit, color: k })} />)}
              <Btn small variant="ghost" icon={edit.pinned ? PinOff : Pin} onClick={() => setEdit({ ...edit, pinned: !edit.pinned })}>{edit.pinned ? "고정 풀기" : "위에 고정"}</Btn>
              <Btn small variant="ghost" icon={Copy} onClick={async () => { try { await navigator.clipboard.writeText(`${edit.title}\n${edit.body}`.trim()); toast({ text: "복사했습니다" }); } catch (e) { onError(e); } }}>복사</Btn>
            </div>
            {(() => {
              const p = parseQuickAdd(`${edit.title} ${edit.body.split("\n")[0] ?? ""}`.trim(), today());
              if (!p.parts.some((x) => x.kind === "date" || x.kind === "time")) return null;
              const d = p.startDate ?? today();
              return (
                <div className="row" style={{ gap: 6, flexWrap: "wrap", fontSize: 13 }}>
                  <span className="chip">📅 {d.slice(5).replace("-", "/")}{p.startTime ? ` ${p.startTime}` : ""}{p.location ? ` · ${p.location}` : ""}</span>
                  <Btn small onClick={async () => {
                    try {
                      await addEvent({ title: (p.title || edit.title || memoTitle({ title: edit.title, body: edit.body })).slice(0, 80), start_date: d, end_date: p.endDate ?? d, start_time: p.startTime ?? null, end_time: p.startTime ? (p.endTime ?? addMinutes(p.startTime, 60)) : null, location: p.location ?? null, recurrence: p.recurrence ?? null, description: edit.body.slice(0, 2000) || null });
                      refresh(qc); toast({ text: "캘린더에 일정으로 넣었습니다" });
                    } catch (e) { onError(e); }
                  }}>일정으로 넣기</Btn>
                  <span className="faint" style={{ fontSize: 12 }}>메모 제목·첫 줄에서 날짜·시간을 찾았습니다</span>
                </div>
              );
            })()}
            <div className="row"><Btn variant="primary" onClick={() => void save()}>저장</Btn>
              {edit.base && <Btn variant="ghost" icon={Trash2} onClick={async () => { await trashMemo(edit.base!.id); refresh(qc); setEdit(null); }}>휴지통으로</Btn>}
              {edit.base && <Btn variant="ghost" onClick={async () => { try { await api.send("POST", "/api/todos", { text: memoTitle({ title: edit.title, body: edit.body }), source: "메모" }); toast({ text: "BMP 할 일에 넣었습니다" }); } catch (e) { onError(e); } }}>할 일로</Btn>}</div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

// ───────── 캘린더
export function CalendarPage() {
  return <><CalMemoHead desc="일정·공휴일·기한 있는 할 일을 한 달력에. 네이버·구글 캘린더도 읽어서 함께 보여 줍니다." /><Cal /></>;
}
type EvForm = NewEvent & { id?: string };
type ExtEv = { id: string; owner: string; cal: string; title: string; start_date: string; end_date: string; start_time: string | null; end_time: string | null; location: string | null; recurrence: string | null; recur_until: string | null };
type ExtSrc = { accountId: number; name: string; address: string; kind: "naver" | "google"; owner: string; on: boolean; google: boolean | null; error: string | null };
/** 네이버·구글 캘린더 연결 — 메일 계정마다 켜기(모든 기기 공통) */
function ExtCalendars({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const src = useQuery({ queryKey: ["calsync"], queryFn: () => api.get<ExtSrc[]>("/api/calsync") });
  const put = async (id: number, b: object) => { try { await api.send("PUT", `/api/calsync/${id}`, b); qc.invalidateQueries({ queryKey: ["calsync"] }); qc.invalidateQueries({ queryKey: ["calext"] }); } catch (e) { onError(e); } };
  return (
    <Sheet title="네이버·구글 캘린더 함께 보기" onClose={onClose}>
      <div className="stack">
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>메일 계정과 같은 계정의 캘린더를 이 달력에 함께 보여 줍니다(읽기 전용). 이 설정은 모든 기기에 함께 적용됩니다.</p>
        {src.isLoading ? <Loading /> : src.error ? <ErrorNote error={src.error} onRetry={() => src.refetch()} /> : !src.data?.length ? <p className="faint">네이버·지메일 메일 계정이 없습니다. 설정 &gt; 메일 계정에서 먼저 연결하세요.</p> : (
          <ul className="rows">{src.data.map((a) => (
            <li key={a.accountId} className="stack" style={{ gap: 4, padding: "8px 0", borderBottom: "1px solid var(--hair)" }}>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <label className="check"><input type="checkbox" checked={a.on} onChange={(e) => void put(a.accountId, { on: e.target.checked })} /> <b>{a.name}</b></label>
                <span className="faint" style={{ fontSize: 12.5 }}>{a.address} · {a.kind === "naver" ? "네이버 캘린더" : "구글 캘린더"}</span>
              </div>
              {a.kind === "google" && !a.google && <span className="faint" style={{ fontSize: 12 }}>이 지메일은 구글로 연결돼 있지 않습니다 — 설정 &gt; 구글 캘린더 &gt; 계정 추가로 이 계정을 연결하면 캘린더를 읽습니다.</span>}
              {a.error && <span style={{ fontSize: 12, color: "var(--danger)" }}>{a.error}</span>}
            </li>
          ))}</ul>
        )}
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>네이버는 메일에 쓰는 애플리케이션 비밀번호로 그대로 읽습니다. 구글은 설정 &gt; 구글 캘린더에서 같은 계정을 연결하면 읽습니다(읽기 전용).</p>
      </div>
    </Sheet>
  );
}
function autoFill(ev: EvForm, text: string, fromTitle: boolean): EvForm {
  const next = { ...ev, ...(fromTitle ? { title: text } : {}) };
  const p = parseQuickAdd(text, today());
  if (!p.parts.length) return next;
  const fill = <K extends keyof EvForm>(k: K, v: EvForm[K] | undefined) => { if (v != null && v !== "" && (fromTitle || !next[k])) next[k] = v; };
  if (p.parts.some((x) => x.kind === "date")) { fill("start_date", p.startDate as never); fill("end_date", (p.endDate ?? p.startDate) as never); }
  if (p.startTime) { fill("start_time", p.startTime as never); fill("end_time", (p.endTime ?? addMinutes(p.startTime, 60)) as never); }
  if (p.recurrence) fill("recurrence", p.recurrence as never);
  if (p.location) fill("location", p.location as never);
  return next;
}
function Cal() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const [cur, setCur] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [sel, setSel] = useState(today());
  const [quick, setQuick] = useState("");
  const [edit, setEdit] = useState<EvForm | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const from = ymd(new Date(cur.getFullYear(), cur.getMonth(), 1 - cur.getDay()));
  const to = ymd(new Date(cur.getFullYear(), cur.getMonth() + 1, 6 - new Date(cur.getFullYear(), cur.getMonth() + 1, 0).getDay()));
  const data = useQuery({
    queryKey: ["cal", from, to],
    queryFn: () => loadCalendar(from, to),
  });
  // 외부 캘린더(네이버·구글, 메일 계정과 같은 계정) — 읽기 전용
  const ext = useQuery({ queryKey: ["calext", from, to], queryFn: () => api.get<{ events: ExtEv[]; errors: string[] }>(`/api/calsync/events?from=${from}&to=${to}`), staleTime: 5 * 60_000 });
  const extEvents = useMemo(() => (ext.data?.events ?? []).map((e) => ({ ...e, id: `ext:${e.id}`, title: e.owner ? `${e.owner}: ${e.title}` : e.title, description: null, source_name: e.cal, created_at: "" }) as unknown as CalendarEvent), [ext.data]);
  const [extOpen, setExtOpen] = useState(false);
  const occ = useMemo(() => expandOccurrences([...(data.data?.events ?? []), ...extEvents], from, to), [data.data, extEvents, from, to]);
  const hol = useMemo(() => holidayMap(from, to), [from, to]);
  const days = useMemo(() => { const out: string[] = []; const d = new Date(`${from}T00:00:00`); while (ymd(d) <= to) { out.push(ymd(d)); d.setDate(d.getDate() + 1); } return out; }, [from, to]);
  if (data.isLoading) return <Loading />;
  if (data.error || !data.data) return <ErrorNote error={data.error} onRetry={() => data.refetch()} />;
  const D = data.data;
  const on = (d: string) => occ.filter((o) => o.start <= d && o.end >= d);
  const month = ymd(cur).slice(0, 7);
  const reload = () => refresh(qc);
  const save = async () => {
    if (!edit) return;
    try {
      const { id, ...input } = edit;
      if (!id) { const p = parseQuickAdd(input.title, today()); if (p.parts.length && p.title.trim()) input.title = p.title.trim(); }
      if (id) await updateEvent(id, input); else await addEvent(input); reload(); setEdit(null);
    } catch (e) { onError(e); }
  };
  const addQuick = () => {
    const p = parseQuickAdd(quick, today());
    setEdit({ title: p.title, start_date: p.startDate ?? sel, end_date: p.endDate ?? p.startDate ?? sel, start_time: p.startTime ?? null, end_time: p.endTime ?? null, location: p.location ?? null, recurrence: p.recurrence ?? null });
    setQuick("");
  };
  const exportIcs = () => {
    const blob = new Blob([toIcs(D.events.map((e) => ({ id: e.id, title: e.title, start_date: e.start_date, end_date: e.end_date, start_time: e.start_time, end_time: e.end_time, location: e.location, description: e.description, recurrence: e.recurrence, recur_until: e.recur_until })) as never, "BMP 캘린더")], { type: "text/calendar" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `캘린더_${month}.ics`; a.click();
  };
  return (
    <div className="lg-cal-wrap">
      <section className="panel stack">
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
          <div className="row" style={{ gap: 4 }}><Btn small variant="ghost" icon={ChevronLeft} aria-label="이전 달" onClick={() => setCur(new Date(cur.getFullYear(), cur.getMonth() - 1, 1))} /><h2 className="h2" style={{ margin: 0 }}>{cur.getFullYear()}년 {cur.getMonth() + 1}월</h2><Btn small variant="ghost" icon={ChevronRight} aria-label="다음 달" onClick={() => setCur(new Date(cur.getFullYear(), cur.getMonth() + 1, 1))} /></div>
          <div className="row" style={{ gap: 4 }}><Btn small onClick={() => setExtOpen(true)}>네이버·구글 캘린더</Btn><Btn small icon={Upload} onClick={() => fileRef.current?.click()}>.ics 가져오기</Btn><Btn small icon={Download} onClick={exportIcs}>.ics 내보내기</Btn></div>
          <input ref={fileRef} type="file" accept=".ics,text/calendar" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; try { const r = parseIcs(await f.text()); const n = await importEvents(r.events); toast({ text: `일정 ${n}개를 넣었습니다` }); reload(); } catch (er) { onError(er); } }} />
        </div>
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (quick.trim()) addQuick(); }}><input value={quick} onChange={(e) => setQuick(e.target.value)} placeholder="빠르게: '내일 오후 3시 치과', '매주 화 7시 운동', '12/24~26 부산 여행'" style={{ flex: 1 }} /><Btn type="submit" icon={Plus} disabled={!quick.trim()}>넣기</Btn></form>
        <div className="cal-grid">
          {["일", "월", "화", "수", "목", "금", "토"].map((w, i) => <b key={w} className="cal-w" style={{ color: i === 0 ? "#d92d20" : i === 6 ? "#1570ef" : undefined }}>{w}</b>)}
          {days.map((d) => { const h = hol.get(d); const dow = new Date(`${d}T00:00:00`).getDay(); return (
            <button type="button" key={d} className={`cal-day lg-cday${d.startsWith(month) ? "" : " out"}${d === today() ? " today" : ""}${sel === d ? " on" : ""}`} onClick={() => setSel(d)} onDoubleClick={() => setEdit({ title: "", start_date: d, end_date: d })}>
              <span className="cal-n" style={{ color: h || dow === 0 ? "#d92d20" : dow === 6 ? "#1570ef" : undefined }}>{Number(d.slice(8))}{h ? <small> {h[0]}</small> : null}</span>
              {on(d).slice(0, 3).map((o, i) => <span key={i} className="cal-item ev">{o.event.start_time && o.start === d ? `${o.event.start_time} ` : ""}{o.event.title}</span>)}
              {on(d).length > 3 && <span className="faint" style={{ fontSize: 11 }}>+{on(d).length - 3}</span>}
              {D.bmp.filter((x) => x.date === d).slice(0, 2).map((x) => <span key={`${x.kind}${x.id}`} className="cal-item bmp">✔ {x.title}</span>)}
            </button>); })}
        </div>
        <p className="faint" style={{ fontSize: 11.5, margin: 0 }}>파랑: 일정 · 초록: 기한 있는 할 일 · 빨강 숫자: 일요일·공휴일 · 두 번 누르면 일정 넣기</p>
      </section>
      <section className="panel stack">
        <div className="row" style={{ justifyContent: "space-between" }}><h2 style={{ margin: 0 }}>{Number(sel.slice(5, 7))}월 {Number(sel.slice(8))}일 {hol.get(sel)?.join(", ") ?? ""}</h2><Btn small variant="primary" icon={Plus} onClick={() => setEdit({ title: "", start_date: sel, end_date: sel })}>일정</Btn></div>
        <ul className="rows">
          {on(sel).map((o, i) => <li key={i} className="lg-tx" onClick={() => !o.event.id.startsWith("ext:") && setEdit({ id: o.event.id, title: o.event.title, start_date: o.event.start_date, end_date: o.event.end_date, start_time: o.event.start_time, end_time: o.event.end_time, location: o.event.location, description: o.event.description, recurrence: o.event.recurrence })}>
            <span className="chip chip-mini">{o.event.start_time ?? "종일"}</span><span>{o.event.title} <small className="faint">{[o.event.location, o.event.recurrence && { daily: "매일", weekly: "매주", monthly: "매달", yearly: "매년" }[o.event.recurrence], o.event.source_name].filter(Boolean).join(" · ")}</small></span>
            <span /></li>)}
          {D.bmp.filter((x) => x.date === sel).map((x) => <li key={`${x.kind}${x.id}`} className="lg-tx" style={{ cursor: "default" }}><span className="chip chip-mini">할 일</span><span>{x.title}</span>
            <Btn small variant="ghost" onClick={async () => { try { await todoToCalendar(x.id); reload(); } catch (e) { onError(e); } }}>일정으로도</Btn></li>)}
          {!on(sel).length && !D.bmp.some((x) => x.date === sel) && <li className="faint" style={{ padding: "8px 4px" }}>이날 일정이 없습니다.</li>}
        </ul>
      </section>
      {edit && (
        <Sheet title={edit.id ? "일정 고치기" : "일정 넣기"} onClose={() => setEdit(null)}>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label className="field"><span>이름 <small className="faint">날짜·시간·장소를 같이 쓰면 아래 칸을 알아서 채웁니다 — 예: 내일 오후 3시 강남역 모임</small></span><input value={edit.title} onChange={(e) => setEdit(autoFill(edit, e.target.value, !edit.id))} autoFocus /></label>
            {!edit.id && (() => { const p = parseQuickAdd(edit.title, today()); return p.parts.length ? <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>{p.parts.map((x, i) => <span key={i} className="chip">{{ date: "날짜", time: "시간", repeat: "반복", place: "장소" }[x.kind]}: {x.text}</span>)}<span className="faint" style={{ fontSize: 12 }}>저장할 이름: {p.title || edit.title}</span></div> : null; })()}
            <div className="grid2">
              <label className="field"><span>시작</span><input type="date" value={edit.start_date} onChange={(e) => setEdit({ ...edit, start_date: e.target.value })} /></label>
              <label className="field"><span>끝</span><input type="date" value={edit.end_date ?? ""} onChange={(e) => setEdit({ ...edit, end_date: e.target.value })} /></label>
              <label className="field"><span>시작 시각(비우면 종일)</span><input type="time" value={edit.start_time ?? ""} onChange={(e) => setEdit({ ...edit, start_time: e.target.value || null })} /></label>
              <label className="field"><span>끝 시각</span><input type="time" value={edit.end_time ?? ""} onChange={(e) => setEdit({ ...edit, end_time: e.target.value || null })} /></label>
              <label className="field"><span>반복</span><select value={edit.recurrence ?? ""} onChange={(e) => setEdit({ ...edit, recurrence: (e.target.value || null) as never })}><option value="">없음</option><option value="daily">매일</option><option value="weekly">매주</option><option value="monthly">매달</option><option value="yearly">매년</option></select></label>
            </div>
            <label className="field"><span>장소</span><input value={edit.location ?? ""} onChange={(e) => setEdit({ ...edit, location: e.target.value || null })} /></label>
            {edit.location && <a href={`https://map.naver.com/p/search/${encodeURIComponent(edit.location)}`} target="_blank" rel="noreferrer noopener" className="faint" style={{ fontSize: 12 }}>네이버 지도에서 보기</a>}
            <label className="field"><span>메모 <small className="faint">시간·날짜·장소를 쓰면 빈 칸을 채웁니다</small></span><textarea rows={3} value={edit.description ?? ""} onChange={(e) => setEdit(autoFill({ ...edit, description: e.target.value || null }, e.target.value, false))} /></label>
            <div className="row"><Btn type="submit" variant="primary" disabled={!edit.title.trim()}>저장</Btn>
              {edit.id && <Btn variant="ghost" icon={Trash2} onClick={async () => { if (await confirm({ title: "이 일정을 지울까요?", confirmLabel: "지우기", danger: true })) { await deleteEvent(edit.id!); reload(); setEdit(null); } }}>지우기</Btn>}</div>
          </form>
        </Sheet>
      )}
      {extOpen && <ExtCalendars onClose={() => { setExtOpen(false); qc.invalidateQueries({ queryKey: ["calext"] }); }} />}
      {ext.data?.errors.length ? <p className="faint" style={{ fontSize: 12 }}>외부 캘린더: {ext.data.errors.join(" / ")}</p> : null}
    </div>
  );
}
