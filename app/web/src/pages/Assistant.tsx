import { useState } from "react";
import { Link, Navigate, NavLink, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, Eye, Plus, RefreshCw, Trash2 } from "lucide-react";
import { api, fmtDate, fmtTime } from "../api";
import { BRIEF_ITEMS, useIsOther, useSaveProfile } from "../me";
import { Btn, Empty, ErrorNote, Loading, useConfirm, useErrorToast, useToast } from "../ui";
import { linkHidden, useHiddenMenus } from "../Shell";

// ───────── 타입
export type Briefing = {
  date: string; lines: string[];
  conf: { enabled: boolean; time: string; items: Record<string, boolean> };
  /** 주인이 아닌 계정: 쓸 수 있는 항목·지금 고른 항목(주인은 null) */
  allowed?: string[] | null; chosen?: string[] | null;
  events: { id: string; title: string; start_time: string | null }[];
  todos: { id: number; text: string; due: string | null }[];
  urgent: { id: number; from: string; subject: string; date: string }[];
  watchHits: { at: string; summary: string; name: string; url: string }[];
  billSpikes: { service: string; last: { amount: number; currency: string; date: string } | null; avgPrev: number | null }[];
  failures: { what: string; error: string }[];
};
type Todo = { id: number; text: string; due: string | null; remind_at: string | null; done_at: string | null; source: string | null; link: string | null; overdue: boolean };
type Watch = { id: number; name: string; url: string; mode: "change" | "keyword"; keywords: string | null; interval_min: number; enabled: number; last_check: string | null; last_error: string | null; hits: { at: string; summary: string }[] };

const TABS: [string, string][] = [["", "브리핑"], ["todos", "할 일"], ["watch", "감시"]];
const money = (n: number, c = "KRW") => (c === "KRW" ? `${Math.round(n).toLocaleString()}원` : `$${n.toFixed(2)}`);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** 주인이 아닌 계정은 브리핑·할 일만 */
const OTHER_TABS = new Set(["", "todos"]);
export function AssistantPage() {
  const { tab = "" } = useParams();
  const other = useIsOther();
  const tabs = other ? TABS.filter(([k]) => OTHER_TABS.has(k)) : TABS;
  if (other && !OTHER_TABS.has(tab)) return <Navigate to="/assistant" replace />;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>비서</h1>
          <p>{other ? "아침 브리핑·할 일." : "아침 브리핑·할 일·사이트 감시."}</p>
        </div>
      </div>
      <nav className="tabs" aria-label="비서 보기">
        {tabs.map(([k, l]) => <NavLink key={k} to={k ? `/assistant/${k}` : "/assistant"} end className={({ isActive }) => `tab${isActive ? " active" : ""}`}>{l}</NavLink>)}
      </nav>
      {tab === "" && <BriefingView />}
      {tab === "todos" && <Todos />}
      {tab === "watch" && <Watches />}
    </>
  );
}

// ───────── 브리핑
/** 홈 맨 위에 놓는 세 줄 요약. */
export function BriefCard() {
  const { data } = useQuery({ queryKey: ["briefing"], queryFn: () => api.get<Briefing>("/api/briefing"), refetchInterval: 300_000 });
  if (!data) return null;
  return (
    <section className="brief-card" aria-label="오늘 브리핑">
      <ul>{data.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      <Link to="/assistant">펼쳐 보기</Link>
    </section>
  );
}

function BriefingView() {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const other = useIsOther();
  const saveProfile = useSaveProfile();
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ["briefing"], queryFn: () => api.get<Briefing>("/api/briefing") });
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorNote error={error} onRetry={() => refetch()} />;
  const setConf = async (b: object) => { try { await api.send("PUT", "/api/briefing/config", b); qc.invalidateQueries({ queryKey: ["briefing"] }); } catch (e) { onError(e); } };
  const ITEMS: [string, string][] = [["events", "오늘 일정"], ["todos", "할 일"], ["urgent", "급한 메일"], ["watches", "감시 알림"], ["bills", "청구 급증"], ["failures", "수집 실패"]];
  return (
    <div className="assist-grid">
      <div className="stack">
        <section className="brief-card big">
          <ul>{data.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </section>
        {data.events.length > 0 && <Block title="오늘 일정" link="/calendar">{data.events.map((e) => <li key={e.id}>{e.start_time && <b>{e.start_time}</b>} {e.title}</li>)}</Block>}
        {data.urgent.length > 0 && <UrgentMail list={data.urgent} />}
        {data.todos.length > 0 && <Block title="오늘 할 일" link="/assistant/todos">{data.todos.map((t) => <li key={t.id}>{t.due && t.due < data.date && <span className="chip chip-sign">밀림</span>} {t.text}</li>)}</Block>}
        {data.watchHits.length > 0 && <Block title="감시 알림 (24시간)" link="/assistant/watch">{data.watchHits.map((h, i) => <li key={i}><b>{h.name}</b> <span className="faint">{h.summary}</span></li>)}</Block>}
        {data.billSpikes.length > 0 && <Block title="청구 금액 급증" link="/mail/bills">{data.billSpikes.map((b, i) => <li key={i}><b>{b.service}</b> {b.last && money(b.last.amount, b.last.currency)} <span className="faint">(이전 평균 {b.avgPrev ? money(b.avgPrev, b.last?.currency) : "-"})</span></li>)}</Block>}
        {data.failures.length > 0 && <Block title="수집 실패" link="/settings#collectors">{data.failures.map((f, i) => <li key={i}><b>{f.what}</b> <span className="faint">{f.error}</span></li>)}</Block>}
      </div>
      {other && data.allowed ? (
        <aside className="panel stack">
          <h2 className="h2">브리핑 설정</h2>
          <span className="faint" style={{ fontSize: 13 }}>넣을 항목(내 브리핑에만 적용)</span>
          {BRIEF_ITEMS.filter(([k]) => data.allowed!.includes(k)).map(([k, l]) => { const on = (data.chosen ?? []).includes(k); return (
            <label key={k} className="check"><input type="checkbox" checked={on} onChange={async () => { try { await saveProfile({ brief: on ? (data.chosen ?? []).filter((x) => x !== k) : [...(data.chosen ?? []), k] }); qc.invalidateQueries({ queryKey: ["briefing"] }); } catch (e) { onError(e); } }} /> {l}</label>); })}
        </aside>
      ) : (
      <aside className="panel stack">
        <h2 className="h2">브리핑 설정</h2>
        <label className="check"><input type="checkbox" checked={data.conf.enabled} onChange={(e) => void setConf({ enabled: e.target.checked })} /> 매일 알림으로 받기</label>
        <label className="field"><span>받을 시각</span><input type="time" value={data.conf.time} onChange={(e) => void setConf({ time: e.target.value })} /></label>
        <div className="stack" style={{ gap: 4 }}>
          <span className="faint" style={{ fontSize: 13 }}>넣을 항목</span>
          {ITEMS.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={data.conf.items[k] !== false} onChange={(e) => void setConf({ items: { [k]: e.target.checked } })} /> {l}</label>)}
        </div>
        <p className="faint" style={{ fontSize: 12 }}>급한 메일 기준은 메일 &gt; 가르치기 오른쪽에서 정합니다. 브리핑·급한 메일은 폰 앱 알림(알림 &gt; 앱 알림 설정)으로 받습니다.</p>
      </aside>
      )}
    </div>
  );
}

/** 급한 메일 — 열면 읽음으로 빠지고, 열지 않고 '읽음'·'모두 읽음'으로도 뺀다(메일 서버에도 읽음으로 알림) */
function UrgentMail({ list }: { list: Briefing["urgent"] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const read = async (ids: number[]) => {
    try {
      await api.send("POST", "/api/mail/flags", { ids, seen: true });
      qc.invalidateQueries({ queryKey: ["briefing"] });
      toast({ text: ids.length > 1 ? `${ids.length}통 읽음으로 했습니다` : "읽음으로 했습니다", action: { label: "되돌리기", run: () => void api.send("POST", "/api/mail/flags", { ids, seen: false }).then(() => qc.invalidateQueries({ queryKey: ["briefing"] })) } });
    } catch (e) { onError(e); }
  };
  return (
    <section className="section">
      <div className="section-head"><h2>급한 메일</h2><span className="row" style={{ gap: 10 }}>{list.length > 1 && <button type="button" className="linkish" onClick={() => void read(list.map((m) => m.id))}>모두 읽음</button>}<Link to="/mail?unread=1">열기</Link></span></div>
      <ul className="brief-list">
        {list.map((m) => (
          <li key={m.id} className="row" style={{ justifyContent: "space-between", flexWrap: "nowrap", gap: 8 }}>
            <Link to={`/mail?open=${m.id}`} style={{ minWidth: 0 }}><b>{m.from}</b> {m.subject}</Link>
            <button type="button" className="linkish" style={{ flex: "none", fontSize: 12.5 }} onClick={() => void read([m.id])}>읽음</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Block({ title, link, children }: { title: string; link: string; children: React.ReactNode }) {
  return (
    <section className="section">
      <div className="section-head"><h2>{title}</h2><Link to={link}>열기</Link></div>
      <ul className="brief-list">{children}</ul>
    </section>
  );
}

// ───────── 할 일
function Todos() {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const { data: all, error, isLoading } = useQuery({ queryKey: ["todos"], queryFn: () => api.get<Todo[]>("/api/todos") });
  // 이 계정이 숨긴 메뉴에 걸린 할 일은 빼고 보여 준다
  const hiddenM = useHiddenMenus();
  const data = all?.filter((x) => !linkHidden((x as { link?: string | null }).link, hiddenM));
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const [remind, setRemind] = useState("");
  const reload = () => { qc.invalidateQueries({ queryKey: ["todos"] }); qc.invalidateQueries({ queryKey: ["briefing"] }); };
  const add = async () => {
    try { await api.send("POST", "/api/todos", { text, due: due || null, remindAt: remind ? new Date(remind).toISOString() : null }); setText(""); setDue(""); setRemind(""); reload(); } catch (e) { onError(e); }
  };
  const patch = async (id: number, b: object) => { try { await api.send("PATCH", `/api/todos/${id}`, b); reload(); } catch (e) { onError(e); } };
  const t = todayStr();
  const open = (data ?? []).filter((x) => !x.done_at);
  const groups: [string, Todo[]][] = [["밀린 것", open.filter((x) => x.overdue)], ["오늘", open.filter((x) => x.due === t)], ["다음", open.filter((x) => x.due && x.due > t)], ["언제든", open.filter((x) => !x.due)], ["방금 끝낸 것", (data ?? []).filter((x) => x.done_at)]];
  return (
    <div className="stack">
      <form className="todo-add" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void add(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="할 일을 적고 Enter — 예: 부가세 자료 정리" aria-label="할 일" autoFocus />
        <label className="field-inline"><span>기한</span><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
        <label className="field-inline"><span>알림</span><input type="datetime-local" value={remind} onChange={(e) => setRemind(e.target.value)} /></label>
        <Btn type="submit" variant="primary" icon={Plus} disabled={!text.trim()}>추가</Btn>
      </form>
      <p className="faint" style={{ fontSize: 12 }}>기한이 지난 할 일은 자정이 지나면 '밀린 것'으로 올라옵니다. 메일 읽기 화면의 '할 일로'로도 넣을 수 있습니다.</p>
      {isLoading ? <Loading /> : error ? <ErrorNote error={error} /> : !data?.length ? <Empty title="할 일이 없습니다.">위 칸에 적어 넣으세요.</Empty> : groups.filter(([, xs]) => xs.length).map(([g, xs]) => (
        <section key={g} className="section">
          <div className="section-head"><h2><span className="num">{xs.length}</span>{g}</h2></div>
          <ul className="rows">
            {xs.map((x) => (
              <li key={x.id} id={`todo-${x.id}`} className={`todo${x.done_at ? " done" : ""}`}>
                <button type="button" className="todo-box" aria-label={x.done_at ? "다시 열기" : "끝냄"} onClick={() => void patch(x.id, { done: !x.done_at })}>{x.done_at && <Check size={14} />}</button>
                <span style={{ minWidth: 0 }}>
                  <span className="title" style={{ display: "block", whiteSpace: "normal" }}>{x.text}</span>
                  <span className="sub">{[x.due && `기한 ${x.due.slice(5).replace("-", ".")}`, x.remind_at && `알림 ${fmtTime(x.remind_at)}`, x.source && x.source !== "직접" && x.source].filter(Boolean).join(" · ")}{x.link && <> · <Link to={x.link}>원본</Link></>}</span>
                </span>
                <Btn small variant="ghost" icon={Trash2} aria-label="지우기" onClick={async () => { await api.send("DELETE", `/api/todos/${x.id}`); reload(); }} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ───────── 감시
function Watches() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const { data, error, isLoading } = useQuery({ queryKey: ["watches"], queryFn: () => api.get<Watch[]>("/api/watches") });
  const [f, setF] = useState({ name: "", url: "", mode: "keyword" as "change" | "keyword", keywords: "", intervalMin: 360 });
  const [busy, setBusy] = useState(false);
  const reload = () => qc.invalidateQueries({ queryKey: ["watches"] });
  const add = async () => {
    setBusy(true);
    try {
      const r = await api.send<{ last_error: string | null }>("POST", "/api/watches", f);
      toast(r.last_error ? { text: `추가했지만 첫 확인 실패: ${r.last_error}`, tone: "error" } : { text: "감시를 시작했습니다. 지금 내용을 기준으로 바뀌면 알려 드립니다" });
      setF({ ...f, name: "", url: "", keywords: "" });
      reload();
    } catch (e) { onError(e); } finally { setBusy(false); }
  };
  const check = async (id: number) => {
    try { const r = await api.send<{ changed: boolean; summary: string | null; error: string | null }>("POST", `/api/watches/${id}/check`); toast(r.error ? { text: r.error, tone: "error" } : { text: r.changed ? `바뀜: ${r.summary}` : "바뀐 내용이 없습니다" }); reload(); } catch (e) { onError(e); }
  };
  return (
    <div className="assist-grid">
      <div className="stack">
        {isLoading ? <Loading /> : error ? <ErrorNote error={error} /> : !data?.length ? (
          <Empty title="감시 중인 페이지가 없습니다.">지원사업 공고 목록, 공모전 페이지, 가격 페이지 주소를 넣으면 주기적으로 열어 보고 바뀌거나 키워드가 새로 나오면 알려 드립니다.</Empty>
        ) : (
          <ul className="rows">
            {data.map((w) => (
              <li key={w.id} className="watch">
                <div style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <b>{w.name}</b>
                    <span className="chip">{w.mode === "keyword" ? `키워드: ${w.keywords}` : "바뀌면"}</span>
                    <span className="chip">{w.interval_min >= 1440 ? `${w.interval_min / 1440}일` : `${Math.round(w.interval_min / 60 * 10) / 10}시간`}마다</span>
                    {!w.enabled && <span className="chip">멈춤</span>}
                    {w.last_error && <span className="chip chip-sign" title={w.last_error}>실패</span>}
                  </div>
                  <a className="sub mono" href={w.url} target="_blank" rel="noreferrer noopener">{w.url} <ExternalLink size={11} aria-hidden /></a>
                  <div className="sub">마지막 확인 {w.last_check ? fmtDate(w.last_check) : "-"}{w.last_error ? ` · ${w.last_error}` : ""}</div>
                  {w.hits.length > 0 && <ul className="brief-list" style={{ marginTop: 6 }}>{w.hits.map((h, i) => <li key={i}><span className="faint">{fmtDate(h.at)}</span> {h.summary}</li>)}</ul>}
                </div>
                <div className="row" style={{ gap: 4, alignSelf: "start" }}>
                  <Btn small icon={RefreshCw} onClick={() => void check(w.id)}>지금 확인</Btn>
                  <Btn small variant="ghost" onClick={async () => { await api.send("PATCH", `/api/watches/${w.id}`, { enabled: !w.enabled }); reload(); }}>{w.enabled ? "멈춤" : "다시 시작"}</Btn>
                  <Btn small variant="ghost" icon={Trash2} aria-label="지우기" onClick={async () => { if (await confirm({ title: "감시를 지울까요?", body: w.name, confirmLabel: "지우기", danger: true })) { await api.send("DELETE", `/api/watches/${w.id}`); reload(); } }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <form className="panel stack" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <h2 className="h2">페이지 감시 추가</h2>
        <label className="field"><span>주소</span><input className="mono" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://www.k-startup.go.kr/…" required /></label>
        <label className="field"><span>이름 <small>비우면 사이트 이름</small></span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="K-스타트업 공고" /></label>
        <div className="seg" role="radiogroup" aria-label="알림 조건">
          <button type="button" className={f.mode === "keyword" ? "on" : undefined} onClick={() => setF({ ...f, mode: "keyword" })}>키워드가 새로 나오면</button>
          <button type="button" className={f.mode === "change" ? "on" : undefined} onClick={() => setF({ ...f, mode: "change" })}>내용이 바뀌면</button>
        </div>
        {f.mode === "keyword" && <label className="field"><span>키워드 <small>쉼표로 여러 개</small></span><input value={f.keywords} onChange={(e) => setF({ ...f, keywords: e.target.value })} placeholder="예비창업, 마감, 품절 해제" /></label>}
        <label className="field"><span>확인 주기</span>
          <select value={f.intervalMin} onChange={(e) => setF({ ...f, intervalMin: Number(e.target.value) })}>
            {[[60, "1시간"], [180, "3시간"], [360, "6시간"], [720, "12시간"], [1440, "하루"], [10080, "일주일"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <Btn type="submit" variant="primary" icon={Eye} disabled={busy || !f.url.trim()}>{busy ? "첫 확인 중" : "감시 시작"}</Btn>
        <p className="faint" style={{ fontSize: 12 }}>공개 페이지 글자만 비교합니다. 로그인해야 보이는 페이지나 스크립트로 그리는 페이지는 잘 안 될 수 있습니다.</p>
      </form>
    </div>
  );
}
