import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Play, Trash2 } from "lucide-react";
import { MailToolsNav } from "./MailMore";
import { api, fmtDate } from "../api";
import { Btn, Empty, ErrorNote, Loading, SignButton, useConfirm, useErrorToast, useToast } from "../ui";

type Cond = { fromContains: string[]; subjectContains: string[]; bodyContains: string[]; olderThanDays: number | null; unreadOnly: boolean; accountId?: number | null };
type ActType = "move" | "archive" | "trash" | "markRead" | "flag";
type Act = { type: ActType; folder: string | null; markRead?: boolean; flag?: boolean };
type Preview = { matchCount: number; preview: { id: number; from: string; subject: string; date: string }[] };
type Rule = { id: number; natural_text: string; condition: string; action: string; enabled: number; applied_count: number; created_at: string };
type Account = { id: number; name: string; address: string };
type Folder = { account_id: number; path: string; name: string; special_use: string | null };

const ACT: Record<ActType, string> = { move: "폴더(라벨)로 옮기기", archive: "보관 (받은편지함에서 빼기)", trash: "삭제 (휴지통으로)", markRead: "읽음 표시", flag: "별표" };

function condText(c: Cond, accounts?: Account[]) {
  const parts: string[] = [];
  if (c.accountId) parts.push(`${accounts?.find((a) => a.id === c.accountId)?.name ?? "계정"} 계정`);
  if (c.fromContains.length) parts.push(`보낸 사람에 ${c.fromContains.map((x) => `"${x}"`).join(" 또는 ")}`);
  if (c.subjectContains.length) parts.push(`제목에 ${c.subjectContains.map((x) => `"${x}"`).join(" 또는 ")}`);
  if (c.bodyContains.length) parts.push(`본문에 ${c.bodyContains.map((x) => `"${x}"`).join(" 또는 ")}`);
  if (c.olderThanDays) parts.push(`${c.olderThanDays}일 지난 메일`);
  if (c.unreadOnly) parts.push("안 읽은 메일만");
  return parts.join(", ") || "(조건 없음)";
}
const actText = (a: Act) => (a.type === "move" ? `"${a.folder ?? "분류"}" 폴더로 옮기기` : ACT[a.type]) + (a.markRead && a.type !== "markRead" ? " + 읽음" : "") + (a.flag && a.type !== "flag" ? " + 별표" : "");

/** 폼 상태 — 키워드 칸은 쉼표로 나눈 글자로 다룬다. */
type Form = { name: string; accountId: string; from: string; subject: string; body: string; days: string; unreadOnly: boolean; act: ActType; folder: string; alsoRead?: boolean; alsoFlag?: boolean };
const EMPTY: Form = { name: "", accountId: "", from: "", subject: "", body: "", days: "", unreadOnly: false, act: "move", folder: "" };
const split = (s: string) => s.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
const toRule = (f: Form) => ({
  text: f.name.trim() || undefined,
  condition: { fromContains: split(f.from), subjectContains: split(f.subject), bodyContains: split(f.body), olderThanDays: f.days ? Number(f.days) : null, unreadOnly: f.unreadOnly, accountId: f.accountId ? Number(f.accountId) : null } satisfies Cond,
  action: { type: f.act, folder: f.act === "move" ? f.folder.trim() : null, markRead: !!f.alsoRead && ["move", "archive"].includes(f.act), flag: !!f.alsoFlag && ["move", "archive", "markRead"].includes(f.act) } satisfies Act,
});
const fromRule = (name: string, c: Cond, a: Act): Form => ({
  name, accountId: c.accountId ? String(c.accountId) : "", from: c.fromContains.join(", "), subject: c.subjectContains.join(", "), body: c.bodyContains.join(", "),
  days: c.olderThanDays ? String(c.olderThanDays) : "", unreadOnly: c.unreadOnly, act: a.type, folder: a.folder ?? "", alsoRead: !!a.markRead, alsoFlag: !!a.flag,
});

/** 원터치 예시 — 누르면 아래 폼이 채워지고 해당 메일을 바로 보여 준다. 저장은 확인 후. */
const PRESETS: { label: string; form: Form }[] = [
  { label: "광고", form: { ...EMPTY, name: "광고 메일 정리", subject: "(광고), [광고]", act: "move", folder: "광고" } },
  { label: "뉴스레터", form: { ...EMPTY, name: "뉴스레터 모으기", body: "수신거부, 수신 거부, unsubscribe", act: "move", folder: "뉴스레터" } },
  { label: "구글 보안 알림", form: { ...EMPTY, name: "구글 보안 알림 모으기", from: "accounts.google.com, google.com", subject: "보안 알림, Security alert, 로그인, sign-in", act: "move", folder: "구글 알림" } },
  { label: "게임", form: { ...EMPTY, name: "게임 메일 정리", from: "steampowered.com, epicgames.com, nexon, netmarble, ncsoft, plaync, hoyoverse, riotgames, playstation, nintendo, blizzard, battle.net, supercell, krafton, smilegate, roblox", act: "move", folder: "게임" } },
  { label: "GitHub 알림", form: { ...EMPTY, name: "GitHub 알림 모으기", from: "github.com", act: "move", folder: "GitHub" } },
  { label: "SNS 알림", form: { ...EMPTY, name: "SNS 알림 정리", from: "facebookmail.com, instagram.com, linkedin.com, x.com, twitter.com, threads.net, kakao", act: "move", folder: "SNS" } },
  { label: "쇼핑·배송", form: { ...EMPTY, name: "쇼핑·배송 메일", from: "coupang, 11st, gmarket, auction, ssg.com, musinsa, kurly, aliexpress, temu, amazon, naverpay", act: "move", folder: "쇼핑" } },
  { label: "오래된 메일 보관", form: { ...EMPTY, name: "1년 지난 메일 보관", days: "365", act: "archive" } },
];

function PresetBar({ onPick }: { onPick: (f: Form) => void }) {
  // 각 예시가 지금 몇 통에 해당하는지 미리 센다(이 PC 안에서만 계산, 토큰 없음).
  const { data } = useQuery({
    queryKey: ["mail", "rules", "preset-counts"],
    queryFn: async () => Object.fromEntries(await Promise.all(PRESETS.map(async (p) => {
      const r = await api.send<Preview>("POST", "/api/mail/rules/preview", toRule(p.form)).catch(() => null);
      return [p.label, r?.matchCount ?? null] as const;
    }))),
  });
  return (
    <div className="preset-bar">
      <span className="faint" style={{ fontSize: 13 }}>원터치 예시</span>
      {PRESETS.map((p) => (
        <button key={p.label} type="button" className="preset" onClick={() => onPick(p.form)}>
          {p.label}{data?.[p.label] != null && <b>{data[p.label]}</b>}
        </button>
      ))}
    </div>
  );
}

export function MailRulesPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const [form, setForm] = useState<Form>(EMPTY);
  const [editing, setEditing] = useState<number | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [applyNow, setApplyNow] = useState(true);
  const [busy, setBusy] = useState(false);
  const { data: rules, error, isLoading } = useQuery({ queryKey: ["mail", "rules"], queryFn: () => api.get<Rule[]>("/api/mail/rules") });
  const { data: accounts } = useQuery({ queryKey: ["mail", "accounts"], queryFn: () => api.get<Account[]>("/api/mail/accounts") });
  const { data: folders } = useQuery({ queryKey: ["mail", "folders"], queryFn: () => api.get<Folder[]>("/api/mail/folders") });
  const folderNames = [...new Set((folders ?? []).filter((f) => !f.special_use && f.path !== "INBOX" && (!form.accountId || f.account_id === Number(form.accountId))).map((f) => f.path))];
  const set = (patch: Partial<Form>) => { setForm({ ...form, ...patch }); setPreview(null); };
  const reset = () => { setForm(EMPTY); setEditing(null); setPreview(null); };
  const reload = () => qc.invalidateQueries({ queryKey: ["mail"] });

  const doPreview = async () => {
    setBusy(true);
    try { setPreview(await api.send<Preview>("POST", "/api/mail/rules/preview", toRule(form))); } catch (e) { onError(e); } finally { setBusy(false); }
  };

  const save = async () => {
    const body = toRule(form);
    setBusy(true);
    try {
      if (editing) {
        await api.send("PUT", `/api/mail/rules/${editing}`, body);
        toast({ text: "규칙을 고쳤습니다. 새 메일부터 적용합니다" });
      } else {
        const p = preview ?? (await api.send<Preview>("POST", "/api/mail/rules/preview", body));
        if (applyNow && p.matchCount > 0) {
          const destructive = form.act === "trash";
          const ok = await confirm({
            title: `지금 ${p.matchCount}통에 적용할까요?`,
            body: <>{condText(body.condition, accounts)} → <b>{actText(body.action)}</b>{destructive && <><br />삭제한 메일은 메일 서버 휴지통(Gmail 은 30일)에서 되살릴 수 있습니다.</>}</>,
            items: p.preview.map((x) => `${x.from} — ${x.subject}`),
            confirmLabel: "저장하고 적용", danger: destructive,
          });
          if (!ok) return;
        }
        const r = await api.send<{ applied: number }>("POST", "/api/mail/rules", { ...body, applyNow, expectedCount: applyNow ? p.matchCount : undefined });
        toast({ text: r.applied ? `규칙을 저장하고 ${r.applied}통에 적용했습니다` : "규칙을 저장했습니다. 새 메일부터 적용합니다" });
      }
      reset();
      reload();
    } catch (e) { onError(e); } finally { setBusy(false); }
  };

  const runNow = async (r: Rule) => {
    try {
      const p = await api.get<Preview>(`/api/mail/rules/${r.id}/preview`);
      if (!p.matchCount) { toast({ text: "지금 받은편지함에는 해당하는 메일이 없습니다" }); return; }
      const a: Act = JSON.parse(r.action);
      if (!(await confirm({ title: `${p.matchCount}통에 "${actText(a)}"를 할까요?`, body: r.natural_text, items: p.preview.map((x) => `${x.from} — ${x.subject}`), confirmLabel: "지금 실행", danger: a.type === "trash" }))) return;
      const res = await api.send<{ applied: number }>("POST", `/api/mail/rules/${r.id}/run`, { expectedCount: p.matchCount });
      toast({ text: `${res.applied}통에 적용했습니다` });
      reload();
    } catch (e) { onError(e); }
  };

  return (
    <div className="content">
      <div className="page-head">
        <div>
          <h1>자동 필터</h1>
          <p>조건에 맞는 메일을 폴더(Gmail 라벨)로 옮기거나, 보관·삭제·읽음·별표 처리합니다. 새 메일이 들어올 때마다 자동으로 돌고, 저장할 때 지금 있는 메일에도 한 번 적용할 수 있습니다.</p>
        </div>
      </div>
      <MailToolsNav />
      <div className="settings">
        <form className="panel stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2>{editing ? "필터 고치기" : "새 필터"}</h2>
            {editing && <Btn small variant="ghost" onClick={reset}>새로 만들기로</Btn>}
          </div>

          {!editing && (
            <PresetBar onPick={async (f) => {
              setForm(f); setEditing(null); setPreview(null);
              try { setPreview(await api.send<Preview>("POST", "/api/mail/rules/preview", toRule(f))); } catch (e) { onError(e); }
            }} />
          )}
          <div className="grid2">
            <label className="field"><span>이름</span><input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="예: 쿠팡 광고 정리" maxLength={80} /></label>
            <label className="field"><span>계정</span>
              <select value={form.accountId} onChange={(e) => set({ accountId: e.target.value })}>
                <option value="">모든 계정</option>
                {accounts?.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.address})</option>)}
              </select>
            </label>
          </div>
          <fieldset className="filter-cond">
            <legend>이런 메일이면 <small>(칸끼리는 모두 맞아야 하고, 한 칸 안에서는 쉼표로 여러 개 = 하나만 맞아도)</small></legend>
            <label className="field"><span>보낸 사람에</span><input value={form.from} onChange={(e) => set({ from: e.target.value })} placeholder="coupang.com, 네이버페이" /></label>
            <label className="field"><span>제목에</span><input value={form.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="(광고), 뉴스레터" /></label>
            <label className="field"><span>본문에</span><input value={form.body} onChange={(e) => set({ body: e.target.value })} placeholder="수신거부" /></label>
            <div className="row">
              <label className="field" style={{ width: 160 }}><span>며칠 지난 메일</span><input type="number" min={1} value={form.days} onChange={(e) => set({ days: e.target.value })} placeholder="예: 30" /></label>
              <label className="check" style={{ alignSelf: "flex-end", height: "var(--row)" }}><input type="checkbox" checked={form.unreadOnly} onChange={(e) => set({ unreadOnly: e.target.checked })} /> 안 읽은 메일만</label>
            </div>
          </fieldset>
          <fieldset className="filter-cond">
            <legend>이렇게 처리</legend>
            <div className="seg" role="radiogroup" aria-label="동작">
              {(Object.keys(ACT) as ActType[]).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={form.act === k} className={form.act === k ? "on" : undefined} onClick={() => set({ act: k })}>{ACT[k]}</button>
              ))}
            </div>
            {form.act === "move" && (
              <label className="field"><span>옮길 폴더(라벨) — 없으면 새로 만듭니다</span>
                <input list="rule-folders" value={form.folder} onChange={(e) => set({ folder: e.target.value })} placeholder="예: 쇼핑" required />
                <datalist id="rule-folders">{folderNames.map((f) => <option key={f} value={f} />)}</datalist>
              </label>
            )}
            {["move", "archive", "markRead"].includes(form.act) && (
              <div className="row" style={{ gap: 16 }}>
                <span className="muted" style={{ fontSize: 13 }}>함께</span>
                {form.act !== "markRead" && <label className="check"><input type="checkbox" checked={!!form.alsoRead} onChange={(e) => set({ alsoRead: e.target.checked })} /> 읽음으로</label>}
                <label className="check"><input type="checkbox" checked={!!form.alsoFlag} onChange={(e) => set({ alsoFlag: e.target.checked })} /> 별표</label>
              </div>
            )}
            {form.act === "archive" && <p className="muted" style={{ fontSize: 13 }}>Gmail 은 받은편지함 표시만 빼고 전체보관함에 남깁니다. 다른 메일 서버는 '보관' 폴더로 옮깁니다.</p>}
            {form.act === "trash" && <p className="muted" style={{ fontSize: 13 }}>휴지통으로 옮깁니다. 완전 삭제는 하지 않습니다.</p>}
          </fieldset>

          <div className="row">
            <Btn onClick={() => void doPreview()} disabled={busy}>해당 메일 미리 보기</Btn>
            {preview && <span><b>{preview.matchCount}</b>통 해당 <span className="faint">(받은편지함 기준)</span></span>}
          </div>
          {preview && preview.preview.length > 0 && (
            <ul className="rows">
              {preview.preview.map((p) => (
                <li key={p.id}><Link className="rowlink" to={`/mail?open=${p.id}`} style={{ gridTemplateColumns: "1fr auto" }}><span><span className="title" style={{ display: "block" }}>{p.subject}</span><span className="sub">{p.from}</span></span><span className="meta">{fmtDate(p.date)}</span></Link></li>
              ))}
            </ul>
          )}
          {!editing && <label className="check"><input type="checkbox" checked={applyNow} onChange={(e) => setApplyNow(e.target.checked)} /> 지금 있는 메일에도 적용 (끄면 새 메일부터)</label>}
          <div className="row">
            <SignButton type="submit" disabled={busy}>{editing ? "고친 내용 저장" : "필터 저장"}</SignButton>
            {editing && <Btn variant="ghost" onClick={reset}>취소</Btn>}
          </div>
        </form>

        <section>
          <div className="section-head"><h2><span className="num">{rules?.length ?? 0}</span>저장한 필터</h2></div>
          {isLoading ? <Loading /> : error ? <ErrorNote error={error} /> : (
            <ul className="rows">
              {!rules?.length && <li><Empty title="아직 필터가 없습니다." /></li>}
              {rules?.map((r) => {
                const c: Cond = JSON.parse(r.condition);
                const a: Act = JSON.parse(r.action);
                return (
                  <li key={r.id} className="rowlink" style={{ gridTemplateColumns: "auto 1fr auto", opacity: r.enabled ? 1 : 0.55 }}>
                    <label className="check" title="켜기/끄기"><input type="checkbox" checked={!!r.enabled} aria-label={`${r.natural_text} 켜기`} onChange={async (e) => { await api.send("PUT", `/api/mail/rules/${r.id}`, { enabled: e.target.checked }); qc.invalidateQueries({ queryKey: ["mail", "rules"] }); }} /></label>
                    <span style={{ minWidth: 0 }}>
                      <span className="title" style={{ display: "block" }}>{r.natural_text}</span>
                      <span className="sub" style={{ display: "block" }}>{condText(c, accounts)} → {actText(a)} · 지금까지 {r.applied_count}통</span>
                    </span>
                    <span className="row" style={{ gap: 2 }}>
                      <Btn small variant="ghost" icon={Play} aria-label="지금 실행" title="지금 받은편지함에 실행" onClick={() => void runNow(r)} />
                      <Btn small variant="ghost" icon={Pencil} aria-label="고치기" title="고치기" onClick={() => { setForm(fromRule(r.natural_text, c, a)); setEditing(r.id); setPreview(null); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
                      <Btn small variant="ghost" icon={Trash2} aria-label="필터 삭제" title="삭제" onClick={async () => {
                        if (await confirm({ title: "이 필터를 지울까요?", body: `${r.natural_text} — 이미 옮긴 메일은 그대로 둡니다.`, confirmLabel: "지우기", danger: true })) { await api.send("DELETE", `/api/mail/rules/${r.id}`); if (editing === r.id) reset(); qc.invalidateQueries({ queryKey: ["mail", "rules"] }); }
                      }} />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
