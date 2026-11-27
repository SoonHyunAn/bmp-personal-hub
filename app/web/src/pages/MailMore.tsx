import { Fragment, useEffect, useState } from "react";
import { Link, NavLink } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Ban, Check, FolderInput, MailOpen, Plus, Star, Trash2, Undo2, X } from "lucide-react";
import { api, fmtDate } from "../api";
import { Btn, Empty, ErrorNote, Loading, useConfirm, useErrorToast, useToast } from "../ui";

/** 메일 도구 탭 — 자동 필터·가르치기·처리 기록·구독·청구. */
export function MailToolsNav() {
  const T: [string, string][] = [["/mail/guard", "메일 보호"], ["/mail/rules", "자동 필터"], ["/mail/teach", "가르치기"], ["/mail/log", "처리 기록"], ["/mail/bills", "구독·청구"]];
  return (
    <nav className="tabs" aria-label="메일 도구">
      <NavLink to="/mail" end className="tab">← 메일함</NavLink>
      {T.map(([to, l]) => <NavLink key={to} to={to} className={({ isActive }) => `tab${isActive ? " active" : ""}`}>{l}</NavLink>)}
    </nav>
  );
}

function Head({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <div className="page-head"><div><h1>{title}</h1><p>{children}</p></div></div>
      <MailToolsNav />
    </>
  );
}

// ───────── 메일 보호(광고·위험)
type Guard = { ads: "off" | "mark" | "folder" | "trash"; adsRead: boolean; adFolder: string; risky: "off" | "mark" | "junk" | "trash"; notifyRisky: boolean; allow: string[] };
type GuardInfo = { conf: Guard; db: { count: number; updatedAt: string | null; error?: string }; pending: { risky: number; ads: number }; stats: { ads: number; risky: number; suspect: number } };
export function MailGuardPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ["mail", "guard"], queryFn: () => api.get<GuardInfo>("/api/mail/guard") });
  const [allow, setAllow] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (isLoading) return <div className="content"><Loading /></div>;
  if (error || !data) return <div className="content"><ErrorNote error={error} onRetry={() => refetch()} /></div>;
  const g = data.conf;
  const save = async (p: Partial<Guard>) => { try { await api.send("PUT", "/api/mail/guard", p); qc.invalidateQueries({ queryKey: ["mail", "guard"] }); toast({ text: "저장했습니다" }); } catch (e) { onError(e); } };
  const run = async (label: string, url: string, after?: (r: any) => string) => {
    setBusy(label);
    try { const r = await api.send("POST", url, {}); toast({ text: after ? after(r) : `${label} 끝` }); qc.invalidateQueries({ queryKey: ["mail"] }); } catch (e) { onError(e); } finally { setBusy(null); }
  };
  return (
    <div className="content">
      <Head title="메일 보호">광고는 걸러 두고, 피싱·사칭이 의심되는 메일은 받은편지함에서 빼 둡니다. 판정은 이 PC 에서만 합니다.</Head>
      <div className="grid2" style={{ alignItems: "start" }}>
        <section className="panel stack">
          <h2>광고</h2>
          <p className="muted" style={{ margin: 0 }}>제목의 <b>(광고)</b> 표시(법적 의무 표기), 수신거부 머리글(List-Unsubscribe), 대량 발송 표시로 알아봅니다. 결제·영수증·청구 메일과 급한 메일 기준에 맞는 메일은 광고로 보지 않습니다.</p>
          <label className="field"><span>광고 메일은</span>
            <select value={g.ads} onChange={(e) => void save({ ads: e.target.value as Guard["ads"] })}>
              <option value="off">그대로 둠(표시도 안 함)</option>
              <option value="mark">'광고' 표시만(목록에서 걸러 보기)</option>
              <option value="folder">광고 폴더로 옮김</option>
              <option value="trash">휴지통으로</option>
            </select>
          </label>
          {g.ads === "folder" && <label className="field"><span>폴더 이름</span><input defaultValue={g.adFolder} onBlur={(e) => e.target.value.trim() && e.target.value !== g.adFolder && void save({ adFolder: e.target.value.trim() })} /></label>}
          <label className="check"><input type="checkbox" checked={g.adsRead} onChange={(e) => void save({ adsRead: e.target.checked })} /> 광고는 읽음으로 처리</label>
        </section>
        <section className="panel stack">
          <h2>위험 메일</h2>
          <p className="muted" style={{ margin: 0 }}>공개 피싱 도메인 DB(Phishing.Database · {data.db.count.toLocaleString()}개{data.db.updatedAt ? ` · ${fmtDate(data.db.updatedAt)} 받음` : ""})에 보낸 곳이나 본문 링크가 있는지, SPF·DKIM·DMARC 인증 실패, 메일 서버의 스팸 판정, 이름에 다른 주소를 넣은 사칭, 실행 파일 첨부를 봅니다. 점수 5 이상은 <b>위험</b>, 3~4 는 <b>의심</b>(표시만).</p>
          {data.db.error && <p className="err" style={{ margin: 0 }}>DB 받기 실패: {data.db.error}</p>}
          <label className="field"><span>위험 메일은</span>
            <select value={g.risky} onChange={(e) => void save({ risky: e.target.value as Guard["risky"] })}>
              <option value="off">그대로 둠</option>
              <option value="mark">'위험' 표시만</option>
              <option value="junk">스팸함으로 옮김(없으면 '위험 메일' 폴더)</option>
              <option value="trash">휴지통으로</option>
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={g.notifyRisky} onChange={(e) => void save({ notifyRisky: e.target.checked })} /> 새 위험 메일이 오면 알림</label>
          <div className="row"><Btn small disabled={!!busy} onClick={() => void run("DB 새로 받기", "/api/mail/guard/db", (r) => `피싱 DB ${r.count?.toLocaleString?.() ?? ""}개`)}>피싱 DB 지금 받기</Btn></div>
        </section>
      </div>
      <section className="panel stack" style={{ marginTop: 16 }}>
        <h2>받은편지함에 적용</h2>
        <p className="muted" style={{ margin: 0 }}>새로 오는 메일은 받을 때마다 자동으로 처리합니다. 이미 받아 둔 메일은 아래에서 다시 판정하고 한 번에 옮길 수 있습니다. 옮긴 것은 '처리 기록'에서 되돌립니다.</p>
        <div className="row" style={{ gap: 16 }}>
          <span className="chip">광고 {data.stats.ads}통</span><span className="chip chip-sign">의심 {data.stats.suspect}통</span><span className="chip" style={{ background: "var(--danger-soft, #fde8e8)" }}>위험 {data.stats.risky}통</span>
          <span className="faint">지금 받은편지함에서 처리 대상: 위험 {data.pending.risky} · 광고 {data.pending.ads}</span>
        </div>
        <div className="row">
          <Btn small disabled={!!busy} onClick={() => void run("다시 판정", "/api/mail/guard/rescan", (r) => `${r.checked}통 다시 판정했습니다`)}>{busy === "다시 판정" ? "판정하는 중…" : "받아 둔 메일 다시 판정"}</Btn>
          <Btn small variant="primary" disabled={!!busy || (!data.pending.risky && !data.pending.ads) || (g.ads !== "folder" && g.ads !== "trash" && (g.risky === "off" || g.risky === "mark"))} onClick={async () => {
            if (!(await confirm({ title: "받은편지함에 지금 적용할까요?", body: `위험 ${data.pending.risky}통${g.ads === "folder" || g.ads === "trash" ? `, 광고 ${data.pending.ads}통` : ""}을(를) 설정대로 옮깁니다. 처리 기록에서 되돌릴 수 있습니다.`, confirmLabel: "적용" }))) return;
            void run("적용", "/api/mail/guard/apply", (r) => `위험 ${r.risky}통 · 광고 ${r.ads}통 처리했습니다`);
          }}>지금 적용</Btn>
        </div>
      </section>
      <section className="panel stack" style={{ marginTop: 16 }}>
        <h2>예외(항상 믿을 보낸 곳)</h2>
        <p className="muted" style={{ margin: 0 }}>여기 적은 주소·도메인은 광고·위험으로 보지 않습니다. 한 줄에 하나(예: newsletter@company.com, @mybank.co.kr).</p>
        <textarea rows={5} value={allow ?? g.allow.join("\n")} onChange={(e) => setAllow(e.target.value)} />
        <div><Btn small disabled={allow === null} onClick={() => { void save({ allow: (allow ?? "").split(/\n|,/).map((x) => x.trim()).filter(Boolean) }); setAllow(null); }}>예외 저장</Btn></div>
      </section>
      <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>출처: <a href="https://github.com/Phishing-Database/Phishing.Database" target="_blank" rel="noreferrer">Phishing.Database</a> (MIT) — 하루 한 번 받아 이 PC 에 둡니다. <Link to="/mail?kind=risk">위험·의심 메일 보기</Link></p>
    </div>
  );
}

// ───────── 가르치기
type Card = { id: number; account_id: number; from_name: string | null; from_addr: string | null; subject: string | null; snippet: string | null; date: string | null; sameSender: number };
type ActType = "archive" | "trash" | "move" | "markRead" | "flag" | "block" | "keep";
const ACTS: [ActType, string, typeof Archive][] = [["archive", "보관", Archive], ["trash", "삭제", Trash2], ["move", "폴더로", FolderInput], ["markRead", "읽음", MailOpen], ["flag", "중요(별표)", Star], ["block", "차단", Ban], ["keep", "그대로 둠", Check]];
const REASONS = ["광고", "뉴스레터", "알림만", "필요 없음", "나중에 볼 것", "업무", "중요한 사람"];

export function MailTeachPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ["mail", "teach"], queryFn: () => api.get<{ cards: Card[]; remainingSenders: number; taught: number }>("/api/mail/teach?limit=10") });
  const [act, setAct] = useState<ActType>("archive");
  const [folder, setFolder] = useState("");
  const [reason, setReason] = useState("");
  const [scope, setScope] = useState<"sender" | "one">("sender");
  const [makeRule, setMakeRule] = useState(true);
  const [alsoRead, setAlsoRead] = useState(false);
  const [alsoFlag, setAlsoFlag] = useState(false);
  const [busy, setBusy] = useState(false);
  const card = data?.cards[0];
  useEffect(() => { setReason(""); }, [card?.id]);
  const submit = async () => {
    if (!card) return;
    setBusy(true);
    try {
      const r = await api.send<{ done: number; rule: { name: string } | null }>("POST", "/api/mail/teach", { id: card.id, action: { type: act, folder: act === "move" ? folder : null, markRead: alsoRead && ["move", "archive"].includes(act), flag: alsoFlag && ["move", "archive", "markRead"].includes(act) }, reason, scope, makeRule: makeRule && act !== "keep" });
      toast({ text: act === "keep" ? "이 보낸 사람은 그대로 두기로 했습니다" : act === "block" ? `차단했습니다 · ${r.done}통 휴지통, 앞으로 오는 메일도 휴지통으로` : `${r.done}통 처리${r.rule ? ` · 규칙 저장: ${r.rule.name}` : ""}` });
      qc.invalidateQueries({ queryKey: ["mail"] });
    } catch (e) { onError(e); } finally { setBusy(false); }
  };
  return (
    <div className="content">
      <Head title="메일 가르치기">보낸 사람별로 한 통씩 보여 드립니다. 처리 방법과 이유를 고르면 그 사람 메일을 한꺼번에 정리하고, 다음부터 자동으로 하도록 규칙을 남깁니다.</Head>
      <div className="assist-grid">
        <div className="stack">
          {isLoading ? <Loading /> : error ? <ErrorNote error={error} onRetry={() => refetch()} /> : !card ? (
            <Empty title="가르칠 메일이 없습니다.">받은편지함의 모든 보낸 사람을 한 번씩 봤습니다.</Empty>
          ) : (
            <>
              <p className="faint" style={{ fontSize: 13 }}>남은 보낸 사람 {data!.remainingSenders}명 · 지금까지 {data!.taught}명 가르침</p>
              <article className="teach-card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <b>{card.from_name || card.from_addr}</b>
                  <span className="chip">{card.sameSender}통 받음</span>
                </div>
                <div className="sub mono">{card.from_addr}</div>
                <h2 className="h2" style={{ marginTop: 10 }}>{card.subject}</h2>
                <p className="teach-snippet">{card.snippet}</p>
                <div className="sub">{fmtDate(card.date)} · <Link to={`/mail?open=${card.id}`}>메일 열기</Link></div>
              </article>
              <div className="stack" style={{ gap: 10 }}>
                <div className="seg wrap" role="radiogroup" aria-label="처리">
                  {ACTS.map(([k, l, Icon]) => <button key={k} type="button" className={act === k ? "on" : undefined} onClick={() => setAct(k)}><Icon size={14} aria-hidden /> {l}</button>)}
                </div>
                {act === "move" && <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="폴더(라벨) 이름 — 없으면 만듭니다" aria-label="폴더 이름" />}
                {["move", "archive", "markRead"].includes(act) && (
                  <div className="row" style={{ gap: 16 }}>
                    <span className="faint" style={{ fontSize: 13 }}>함께</span>
                    {act !== "markRead" && <label className="check"><input type="checkbox" checked={alsoRead} onChange={(e) => setAlsoRead(e.target.checked)} /> 읽음으로</label>}
                    <label className="check"><input type="checkbox" checked={alsoFlag} onChange={(e) => setAlsoFlag(e.target.checked)} /> 별표</label>
                  </div>
                )}
                {act === "block" && <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>이 보낸 사람 메일 {card.sameSender}통을 휴지통으로 옮기고, 앞으로 오는 메일도 자동으로 휴지통에 넣습니다(자동 필터에 '차단' 규칙으로 남아 끄거나 지울 수 있음). 메일 서버 자체의 수신 차단은 아닙니다.</p>}
                <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                  <span className="faint" style={{ fontSize: 13 }}>이유</span>
                  {REASONS.map((r) => <button key={r} type="button" className={`chip chip-btn${reason === r ? " on" : ""}`} onClick={() => setReason(reason === r ? "" : r)}>{r}</button>)}
                  <input value={REASONS.includes(reason) ? "" : reason} onChange={(e) => setReason(e.target.value)} placeholder="직접 적기" aria-label="이유 직접 적기" style={{ width: 160 }} />
                </div>
                {act !== "keep" && act !== "block" && (
                  <div className="row" style={{ gap: 16 }}>
                    <label className="check"><input type="radio" checked={scope === "sender"} onChange={() => setScope("sender")} /> 이 사람 메일 {card.sameSender}통 모두</label>
                    <label className="check"><input type="radio" checked={scope === "one"} onChange={() => setScope("one")} /> 이 한 통만</label>
                    <label className="check"><input type="checkbox" checked={makeRule} onChange={(e) => setMakeRule(e.target.checked)} /> 앞으로도 자동으로(규칙 저장)</label>
                  </div>
                )}
                <div className="row">
                  <Btn variant="primary" onClick={() => void submit()} disabled={busy || (act === "move" && !folder.trim())}>{busy ? "처리 중" : "이렇게 하기"}</Btn>
                  <span className="faint" style={{ fontSize: 12 }}>처리한 메일은 처리 기록에서 되돌릴 수 있습니다.</span>
                </div>
              </div>
            </>
          )}
        </div>
        <UrgentBox />
      </div>
    </div>
  );
}

/** 급한 메일 기준(F-074) — 맞는 새 메일만 바탕화면 알림·폰 앱 알림으로. */
export function UrgentBox() {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["mail", "urgent"], queryFn: () => api.get<{ senders: string[]; keywords: string[] }>("/api/mail/urgent") });
  const [s, setS] = useState("");
  const [k, setK] = useState("");
  const save = async (b: { senders: string[]; keywords: string[] }) => { try { await api.send("PUT", "/api/mail/urgent", b); qc.invalidateQueries({ queryKey: ["mail", "urgent"] }); } catch (e) { onError(e); } };
  if (!data) return null;
  const List = ({ items, field }: { items: string[]; field: "senders" | "keywords" }) => (
    <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
      {items.map((x) => <span key={x} className="chip">{x} <button type="button" className="chip-x" aria-label={`${x} 빼기`} onClick={() => void save({ ...data, [field]: items.filter((y) => y !== x) })}><X size={12} /></button></span>)}
      {!items.length && <span className="faint" style={{ fontSize: 12 }}>없음</span>}
    </div>
  );
  return (
    <aside className="panel stack">
      <h2 className="h2">급한 메일만 알림</h2>
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>여기 맞는 새 메일은 다른 알림과 따로, 화면을 보고 있어도 바탕화면 알림으로 띄웁니다.</p>
      <span style={{ fontWeight: 600, fontSize: 13 }}>중요한 보낸 사람</span>
      <List items={data.senders} field="senders" />
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (s.trim()) { void save({ ...data, senders: [...data.senders, s.trim()] }); setS(""); } }}>
        <input value={s} onChange={(e) => setS(e.target.value)} placeholder="이름·주소·도메인 일부" aria-label="보낸 사람 추가" style={{ flex: 1 }} />
        <Btn small type="submit" icon={Plus} disabled={!s.trim()} aria-label="추가" />
      </form>
      <span style={{ fontWeight: 600, fontSize: 13 }}>제목·본문 키워드</span>
      <List items={data.keywords} field="keywords" />
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (k.trim()) { void save({ ...data, keywords: [...data.keywords, k.trim()] }); setK(""); } }}>
        <input value={k} onChange={(e) => setK(e.target.value)} placeholder="예: 긴급, 계약, 세금계산서" aria-label="키워드 추가" style={{ flex: 1 }} />
        <Btn small type="submit" icon={Plus} disabled={!k.trim()} aria-label="추가" />
      </form>
    </aside>
  );
}

// ───────── 처리 기록
type LogRow = { id: number; at: string; batch: string; from_text: string | null; subject: string | null; action: string; src_folder: string; dest_folder: string | null; dest_uid: number | null; reason: string | null; undone: number };
const ACT_LABEL: Record<string, string> = { move: "옮김", archive: "보관", trash: "휴지통", "delete-flag": "삭제 표시", markRead: "읽음", flag: "별표" };

export function MailLogPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const { data, error, isLoading } = useQuery({ queryKey: ["mail", "log"], queryFn: () => api.get<LogRow[]>("/api/mail/log?limit=500") });
  const batches = new Map<string, LogRow[]>();
  for (const r of data ?? []) batches.set(r.batch, [...(batches.get(r.batch) ?? []), r]);
  const undo = async (b: { ids?: number[]; batch?: string }, n: number) => {
    if (n > 1 && !(await confirm({ title: `${n}통을 원래 자리로 되돌릴까요?`, confirmLabel: "되돌리기" }))) return;
    try { const r = await api.send<{ done: number; skipped: number }>("POST", "/api/mail/log/undo", b); toast({ text: `${r.done}통 되돌림${r.skipped ? ` · ${r.skipped}통은 되돌릴 수 없음` : ""}` }); qc.invalidateQueries({ queryKey: ["mail"] }); }
    catch (e) { onError(e); }
  };
  return (
    <div className="content">
      <Head title="처리 기록">필터·가르치기·직접 처리로 무엇을 왜 옮겼는지 남깁니다. 묶음째 또는 한 통씩 되돌릴 수 있습니다.</Head>
      {isLoading ? <Loading /> : error ? <ErrorNote error={error} /> : !batches.size ? <Empty title="아직 처리한 메일이 없습니다." /> : (
        <div className="stack">
          {[...batches.values()].map((rows) => {
            const live = rows.filter((r) => !r.undone && r.dest_uid != null);
            const r0 = rows[0];
            return (
              <section key={r0.batch} className="section">
                <div className="section-head">
                  <h2><span className="num">{rows.length}</span>{ACT_LABEL[r0.action] ?? r0.action}{r0.dest_folder && r0.action === "move" ? ` → ${r0.dest_folder}` : ""}</h2>
                  <span className="row" style={{ gap: 8 }}>
                    <span className="faint" style={{ fontSize: 12 }}>{fmtDate(r0.at)} · {r0.reason}</span>
                    {live.length > 0 && <Btn small icon={Undo2} onClick={() => void undo({ batch: r0.batch }, live.length)}>묶음 되돌리기</Btn>}
                  </span>
                </div>
                <ul className="rows">
                  {rows.slice(0, 20).map((r) => (
                    <li key={r.id} className="log-row">
                      <span style={{ minWidth: 0 }}><b>{r.from_text}</b> <span className="faint">{r.subject}</span></span>
                      {r.undone ? <span className="chip">되돌림</span> : r.dest_uid != null ? <Btn small variant="ghost" icon={Undo2} onClick={() => void undo({ ids: [r.id] }, 1)}>되돌리기</Btn> : <span className="faint" style={{ fontSize: 12 }}>되돌릴 수 없음</span>}
                    </li>
                  ))}
                  {rows.length > 20 && <li className="faint" style={{ fontSize: 12, padding: 8 }}>외 {rows.length - 20}통</li>}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ───────── 구독·청구
type Bill = { service: string; domain: string; count: number; last: { id: number; date: string; subject: string; amount: number; currency: string } | null; avgPrev: number | null; spike: boolean; items: { id: number; date: string | null; subject: string | null; amount: number | null; currency: string | null }[] };
const money = (n: number, c: string | null) => (c === "USD" ? `$${n.toFixed(2)}` : `${Math.round(n).toLocaleString()}원`);

export function MailBillsPage() {
  const { data, error, isLoading } = useQuery({ queryKey: ["mail", "bills"], queryFn: () => api.get<Bill[]>("/api/mail/bills") });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="content">
      <Head title="구독·청구">결제·영수증·청구 메일에서 서비스와 금액을 뽑아 모읍니다. 마지막 금액이 이전 평균보다 1.5배 넘게 오르면 표시합니다. 금액은 메일 글에서 찾은 첫 숫자라 틀릴 수 있습니다.</Head>
      {isLoading ? <Loading /> : error ? <ErrorNote error={error} /> : !data?.length ? <Empty title="결제·청구 메일을 찾지 못했습니다." /> : (
        <div className="table-wrap"><table className="tbl">
          <thead><tr><th>서비스</th><th>메일</th><th>마지막 금액</th><th>이전 평균</th><th>마지막</th></tr></thead>
          <tbody>
            {data.map((b) => (
              <Fragment key={b.domain}>
                <tr onClick={() => setOpen(open === b.domain ? null : b.domain)} style={{ cursor: "pointer" }}>
                  <td>{b.spike && <span className="chip chip-sign">급증</span>} <b>{b.service}</b> <span className="faint mono" style={{ fontSize: 12 }}>{b.domain}</span></td>
                  <td>{b.count}</td>
                  <td>{b.last ? money(b.last.amount, b.last.currency) : "-"}</td>
                  <td>{b.avgPrev ? money(b.avgPrev, b.last?.currency ?? null) : "-"}</td>
                  <td>{fmtDate(b.last?.date ?? b.items[0]?.date)}</td>
                </tr>
                {open === b.domain && (
                  <tr><td colSpan={5} style={{ whiteSpace: "normal", maxWidth: "none", height: "auto", padding: "8px 12px" }}>
                    <ul className="brief-list">{b.items.map((i) => <li key={i.id}><Link to={`/mail?open=${i.id}`}>{fmtDate(i.date)} {i.subject}</Link> {i.amount != null && <b>{money(i.amount, i.currency)}</b>}</li>)}</ul>
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
