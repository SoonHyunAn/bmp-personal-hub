import { SyncBar } from "../components/SyncBar";
import { MailViewPicker } from "./AccountPickers";
import { useMe } from "../me";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FolderInput, ListPlus, Forward, ImageOff, MailOpen, Paperclip, PanelLeftClose, PanelLeftOpen, PanelRightClose, Pencil, ChevronLeft, ChevronRight, ArrowLeft, Menu, CheckSquare, PenSquare, Siren, RefreshCw, Reply, ReplyAll, Star, Trash2, Wand2, X, FolderPlus } from "lucide-react";
import { api, fmtDate, fmtSize, qs } from "../api";
import { Btn, Empty, ErrorNote, LoadBar, Loading, Sheet, SignButton, useAsk, useConfirm, useErrorToast, useToast } from "../ui";

type Account = { id: number; name: string; address: string; color: string | null; last_sync: string | null; last_error: string | null; signature: string | null };
type Folder = { account_id: number; path: string; name: string; special_use: string | null; unread: number | null; total: number | null; account_name: string; color: string | null };
type Row = { id: number; account_id: number; folder: string; from_name: string | null; from_addr: string | null; to_addrs: string | null; subject: string; snippet: string | null; date: string; seen: number; flagged: number; has_attach: number; project: string | null; account_name: string; color: string | null; is_ad?: number; risk?: number; risk_why?: string | null };
type Message = {
  id: number; accountId: number; folder: string; subject: string; date: string; from: { name?: string; address?: string }[]; to: { name?: string; address?: string }[]; cc: { name?: string; address?: string }[];
  messageId: string | null; references: string | string[] | null; html: string | null; blockedImages: number; text: string; attachments: { index: number; filename: string; size: number; contentType: string }[]; flagged: boolean; project: string | null;
  guard?: { ad: boolean; risk: number; level: string | null; why: string | null };
};

const SPECIAL: Record<string, string> = { "\\Inbox": "받은편지함", "\\Sent": "보낸편지함", "\\Drafts": "임시보관함", "\\Trash": "휴지통", "\\Junk": "스팸", "\\Archive": "보관함", "\\All": "전체 메일", "\\Flagged": "별표" };
const folderLabel = (f: Folder) => (f.path === "INBOX" ? "받은편지함" : (f.special_use && SPECIAL[f.special_use]) || f.name);
/** 통합 폴더 열쇠(서버 unifiedKey 와 같음): 받은편지함·스팸 같은 특수 폴더는 종류로, 나머지는 이름으로 묶는다. */
const ukey = (f: Folder) => (f.path.toUpperCase() === "INBOX" ? "\\Inbox" : f.special_use ?? `n:${f.name.trim().toLowerCase()}`);
const UORDER = ["\\Inbox", "\\Flagged", "\\Sent", "\\Drafts", "\\Archive", "\\All", "\\Junk", "\\Trash"];
const who = (a: { name?: string; address?: string }[]) => a.map((x) => (x.name ? `${x.name} <${x.address}>` : x.address)).join(", ");

type Compose = { accountId?: number; to?: string; cc?: string; subject?: string; text?: string; inReplyTo?: string; references?: string };

function ComposeSheet({ init, accounts, onClose }: { init: Compose; accounts: Account[]; onClose: () => void }) {
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const [f, setF] = useState({ accountId: init.accountId ?? accounts[0]?.id, to: init.to ?? "", cc: init.cc ?? "", bcc: "", subject: init.subject ?? "", text: init.text ?? "" });
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const acc = accounts.find((a) => a.id === f.accountId);
  useEffect(() => {
    if (acc?.signature && !init.text && !f.text) setF((x) => ({ ...x, text: `\n\n${acc.signature}` }));
  }, [acc?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    if (!(await confirm({ title: "메일을 보낼까요?", body: <>받는 사람: <b>{f.to}</b>{f.cc && <><br />참조: {f.cc}</>}<br />보내는 계정: {acc?.address}</>, items: files.map((x) => x.name), confirmLabel: "보내기" }))) return;
    setSending(true);
    const form = new FormData();
    Object.entries({ ...f, accountId: String(f.accountId), inReplyTo: init.inReplyTo ?? "", references: init.references ?? "" }).forEach(([k, v]) => form.append(k, String(v)));
    for (const file of files) form.append("file", file, file.name);
    try {
      await api.form("/api/mail/send", form);
      toast({ text: "보냈습니다" });
      onClose();
    } catch (e) { onError(e); } finally { setSending(false); }
  };
  return (
    <Sheet title={init.inReplyTo ? "답장" : "새 메일"} onClose={onClose} wide>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label className="field"><span>보내는 계정</span>
          <select value={f.accountId} onChange={(e) => setF({ ...f, accountId: Number(e.target.value) })}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} &lt;{a.address}&gt;</option>)}
          </select>
        </label>
        <label className="field"><span>받는 사람 <small>(쉼표로 여러 명)</small></span><input value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} required /></label>
        <div className="grid2">
          <label className="field"><span>참조</span><input value={f.cc} onChange={(e) => setF({ ...f, cc: e.target.value })} /></label>
          <label className="field"><span>숨은 참조</span><input value={f.bcc} onChange={(e) => setF({ ...f, bcc: e.target.value })} /></label>
        </div>
        <label className="field"><span>제목</span><input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></label>
        <label className="field"><span>내용</span><textarea rows={14} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} /></label>
        <div className="stack" style={{ gap: 8 }}>
          <div className="row">
            <Btn icon={Paperclip} onClick={() => fileRef.current?.click()}>PC 파일 첨부</Btn>
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) setFiles([...files, ...Array.from(e.target.files)]); e.target.value = ""; }} />
          </div>
          {files.length > 0 && (
            <div className="row">
              {files.map((x, i) => <span key={`f${i}`} className="attach">{x.name} <span className="muted">{fmtSize(x.size)}</span><Btn small variant="ghost" icon={X} aria-label="첨부 빼기" onClick={() => setFiles(files.filter((_, j) => j !== i))} /></span>)}
            </div>
          )}
        </div>
        <div><SignButton type="submit" disabled={sending || !f.to.trim()}>{sending ? "보내는 중" : "보내기"}</SignButton></div>
      </form>
    </Sheet>
  );
}

/** 이 메일을 급한 메일로 — 보낸 사람·제목 키워드 후보를 골라 급한 메일 기준에 넣는다. */
function UrgentPick({ id, onClose }: { id: number; onClose: () => void }) {
  const toast = useToast();
  const onError = useErrorToast();
  const qc = useQueryClient();
  type Sug = { subject: string; from: string; senders: { value: string; kind: string; already: boolean }[]; keywords: { value: string; already: boolean }[] };
  const { data, isLoading } = useQuery({ queryKey: ["mail", "urgent-suggest", id], queryFn: () => api.get<Sug>(`/api/mail/messages/${id}/urgent-suggest`) });
  const [pick, setPick] = useState<Set<string> | null>(null);
  const [extra, setExtra] = useState("");
  const chosen = pick ?? new Set(data ? [`s:${data.senders[0]?.value}`] : []);
  const toggle = (k: string) => { const n = new Set(chosen); n.has(k) ? n.delete(k) : n.add(k); setPick(n); };
  const save = async () => {
    try {
      const cur = await api.get<{ senders: string[]; keywords: string[] }>("/api/mail/urgent");
      const s = [...chosen].filter((k) => k.startsWith("s:")).map((k) => k.slice(2));
      const kw = [...chosen].filter((k) => k.startsWith("k:")).map((k) => k.slice(2)).concat(extra.split(",").map((x) => x.trim()).filter(Boolean));
      await api.send("PUT", "/api/mail/urgent", { senders: [...cur.senders, ...s], keywords: [...cur.keywords, ...kw] });
      toast({ text: `급한 메일 기준에 ${s.length + kw.length}개 넣었습니다` }); qc.invalidateQueries({ queryKey: ["mail", "urgent"] }); onClose();
    } catch (e) { onError(e); }
  };
  return (
    <Sheet title="급한 메일로 지정" onClose={onClose}>
      {isLoading || !data ? <Loading /> : (
        <div className="stack">
          <p className="faint" style={{ margin: 0 }}>'{data.subject}' — 앞으로 아래 고른 것에 맞는 새 메일은 화면을 보고 있어도 바로 알림이 뜹니다.</p>
          <b>보낸 사람</b>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {data.senders.map((x) => <button key={x.value} type="button" disabled={x.already} className={`chip chip-btn${chosen.has(`s:${x.value}`) ? " on" : ""}`} onClick={() => toggle(`s:${x.value}`)}>{x.value} <small>· {x.kind}{x.already ? " · 이미 있음" : ""}</small></button>)}
          </div>
          <b>제목 키워드 <small className="faint">(제목에서 자동으로 뽑음)</small></b>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {!data.keywords.length && <span className="faint">뽑을 만한 낱말이 없습니다.</span>}
            {data.keywords.map((x) => <button key={x.value} type="button" disabled={x.already} className={`chip chip-btn${chosen.has(`k:${x.value}`) ? " on" : ""}`} onClick={() => toggle(`k:${x.value}`)}>{x.value}{x.already ? " · 이미 있음" : ""}</button>)}
          </div>
          <label className="field"><span>직접 더 적기 <small>쉼표로</small></span><input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="예: 계약, 견적" /></label>
          <div className="row"><Btn variant="primary" onClick={() => void save()} disabled={!chosen.size && !extra.trim()}>{chosen.size + (extra.trim() ? extra.split(",").filter((x) => x.trim()).length : 0)}개 넣기</Btn><span className="faint" style={{ fontSize: 12 }}>메일 &gt; 가르치기 오른쪽에서 고치거나 뺄 수 있습니다.</span></div>
        </div>
      )}
    </Sheet>
  );
}

function Reader({ id, accounts, onCompose, onGone }: { id: number; accounts: Account[]; onCompose: (c: Compose) => void; onGone: (deleted?: boolean) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const [images, setImages] = useState(false);
  const [urgentOpen, setUrgentOpen] = useState(false);
  const { data, error, isLoading, isFetching } = useQuery({ queryKey: ["mail", "msg", id, images], queryFn: () => api.get<Message>(`/api/mail/messages/${id}${qs({ images: images ? 1 : undefined })}`) });
  useEffect(() => { qc.invalidateQueries({ queryKey: ["mail", "list"] }); }, [id, qc]);
  const srcDoc = useMemo(() => (data?.html ? `<!doctype html><meta charset="utf-8"><base target="_blank"><style>body{font-family:system-ui,sans-serif;font-size:15px;line-height:1.55;margin:20px;color:#111;word-break:break-word}img{max-width:100%;height:auto}*{box-sizing:border-box}table,td,th,div,img,center{max-width:100%!important}@media (max-width:640px){body{margin:10px;font-size:14px}table{width:100%!important;height:auto!important}td,th{height:auto!important}img{height:auto!important}}</style>${data.html}` : ""), [data]);
  if (isLoading) return <><LoadBar active label="본문 불러오는 중" /><Loading label="메일 서버에서 본문을 가져오는 중" /></>;
  if (error || !data) return <div style={{ padding: 20 }}><ErrorNote error={error} /></div>;
  const reload = () => { qc.invalidateQueries({ queryKey: ["mail"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); };
  const flags = async (b: object) => { try { await api.send("POST", "/api/mail/flags", { ids: [id], ...b }); reload(); } catch (e) { onError(e); } };
  const quote = `\n\n${fmtDate(data.date)}, ${who(data.from)} 작성:\n${data.text.split("\n").map((l) => `> ${l}`).join("\n")}`;
  const refs = [...(Array.isArray(data.references) ? data.references : data.references ? [data.references] : []), data.messageId].filter(Boolean).join(" ");
  const me = accounts.find((a) => a.id === data.accountId)?.address.toLowerCase();
  const reply = (all: boolean) => onCompose({
    accountId: data.accountId, to: data.from.map((x) => x.address).join(", "),
    cc: all ? [...data.to, ...data.cc].map((x) => x.address).filter((a) => a && a.toLowerCase() !== me).join(", ") : "",
    subject: /^re:/i.test(data.subject) ? data.subject : `Re: ${data.subject}`, text: quote, inReplyTo: data.messageId ?? undefined, references: refs,
  });
  return (
    <>
      <LoadBar active={isFetching} label="본문 새로 고치는 중" />
      {urgentOpen && <UrgentPick id={id} onClose={() => setUrgentOpen(false)} />}
      <div className="reader-head">
        <h2>{data.subject}</h2>
        <div className="reader-meta">
          <span>보낸 사람 <b style={{ color: "var(--ink)" }}>{who(data.from)}</b></span>
          <span>받는 사람 {who(data.to)}{data.cc.length ? ` · 참조 ${who(data.cc)}` : ""}</span>
          <span>{new Date(data.date).toLocaleString("ko-KR")}</span>
        </div>
      </div>
      <div>
        <div className="reader-actions">
          <Btn small icon={Reply} onClick={() => reply(false)}>답장</Btn>
          <Btn small icon={ReplyAll} onClick={() => reply(true)}>전체 답장</Btn>
          <Btn small icon={Forward} onClick={() => onCompose({ accountId: data.accountId, subject: `Fwd: ${data.subject}`, text: `\n\n---------- 전달 메일 ----------\n보낸 사람: ${who(data.from)}\n날짜: ${fmtDate(data.date)}\n제목: ${data.subject}\n\n${data.text}` })}>전달</Btn>
          <Btn small icon={Star} onClick={() => flags({ flagged: !data.flagged })}>{data.flagged ? "별표 빼기" : "별표"}</Btn>
          <Btn small icon={MailOpen} onClick={() => flags({ seen: false })}>안 읽음으로</Btn>
          <Btn small icon={Siren} onClick={() => setUrgentOpen(true)}>급한 메일로</Btn>
          <Btn small icon={ListPlus} onClick={async () => {
            try { await api.send("POST", "/api/todos", { text: `${data.subject} (${who(data.from)})`, source: "메일", link: `/mail?open=${id}` }); toast({ text: "할 일에 넣었습니다" }); } catch (e) { onError(e); }
          }}>할 일로</Btn>
          <Btn small variant="danger" icon={Trash2} onClick={async () => {
            if (!(await confirm({ title: "이 메일을 휴지통으로 옮길까요?", items: [data.subject], confirmLabel: "휴지통으로", danger: true }))) return;
            try { await api.send("POST", "/api/mail/delete", { ids: [id] }); toast({ text: "휴지통으로 옮겼습니다" }); reload(); onGone(true); } catch (e) { onError(e); }
          }}>삭제</Btn>
        </div>
        {data.attachments.length > 0 && (
          <div className="attachments">
            {data.attachments.map((a) => (
              <span key={a.index} className="attach">
                <Paperclip size={14} aria-hidden /> {a.filename} <span className="muted">{fmtSize(a.size)}</span>
                <a className="btn btn-sm btn-ghost" href={`/api/mail/messages/${id}/attachments/${a.index}`} aria-label={`${a.filename} 내려받기`}><Download size={14} /></a>
              </span>
            ))}
          </div>
        )}
        {data.guard?.level && (
          <div className="notice" style={{ background: data.guard.level === "위험" ? "var(--danger-soft, #fde8e8)" : undefined }}><Siren size={16} aria-hidden /> <b>{data.guard.level} 메일</b> — {data.guard.why}. 링크를 누르거나 첨부를 열지 마세요. <Link to="/mail/guard">메일 보호</Link></div>
        )}
        {data.blockedImages > 0 && !images && (
          <div className="notice"><ImageOff size={16} aria-hidden /> 외부 이미지 {data.blockedImages}개를 막았습니다(추적 방지). <Btn small onClick={() => setImages(true)}>이 메일만 이미지 보기</Btn></div>
        )}
      </div>
      <div className="reader-body">
        {data.html ? (
          <iframe title="메일 본문" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={srcDoc} />
        ) : (
          <div className="reader-text">{data.text || "(본문 없음)"}</div>
        )}
      </div>
    </>
  );
}

// ───────── 영역 접기·크기 (이 PC 에 기억)
type Layout = { side: number; list: number; sideOff: boolean; listOff: boolean; readerOff: boolean };
const LAYOUT_DEFAULT: Layout = { side: 230, list: 380, sideOff: false, listOff: false, readerOff: false };
const LIMITS = { side: [160, 420], list: [260, 760] } as const;
function useLayout() {
  const [l, setL] = useState<Layout>(() => { try { return { ...LAYOUT_DEFAULT, ...JSON.parse(localStorage.getItem("bmp-mail-layout") ?? "{}") }; } catch { return LAYOUT_DEFAULT; } });
  useEffect(() => { try { localStorage.setItem("bmp-mail-layout", JSON.stringify(l)); } catch { /* 저장 못 해도 동작 */ } }, [l]);
  return [l, (p: Partial<Layout>) => setL((x) => ({ ...x, ...p }))] as const;
}

/** 두 영역 사이 손잡이: 끌어서 크기, 두 번 눌러 기본값, 키보드 ←/→. */
function Resizer({ which, value, onChange, label }: { which: "side" | "list"; value: number; onChange: (v: number) => void; label: string }) {
  const [min, max] = LIMITS[which];
  const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v)));
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX, v0 = value;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
    const move = (ev: PointerEvent) => onChange(clamp(v0 + ev.clientX - x0));
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.classList.remove("dragging"); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return (
    <div className="mail-resizer" role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0}
      title="끌어서 크기 조정 · 두 번 눌러 기본값"
      onPointerDown={start}
      onDoubleClick={() => onChange(LAYOUT_DEFAULT[which])}
      onKeyDown={(e) => { if (e.key === "ArrowLeft") onChange(clamp(value - 16)); if (e.key === "ArrowRight") onChange(clamp(value + 16)); }} />
  );
}

/** 접힌 영역: 세로 띠를 누르면 다시 펼친다. */
function Strip({ label, onOpen, side = "left" }: { label: string; onOpen: () => void; side?: "left" | "right" }) {
  return (
    <button type="button" className="mail-strip" onClick={onOpen} aria-label={`${label} 펼치기`} title={`${label} 펼치기`}>
      {side === "left" ? <PanelLeftOpen size={16} aria-hidden /> : <PanelLeftOpen size={16} aria-hidden style={{ transform: "scaleX(-1)" }} />}
      <span>{label}</span>
    </button>
  );
}

export function MailPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const ask = useAsk();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const [box, setBox] = useState<{ account?: number; folder: string; uf?: string }>({ folder: "INBOX" });
  const [kind, setKind] = useState<string>(params.get("kind") ?? "");
  const [unified, setUnifiedRaw] = useState(() => { try { return localStorage.getItem("bmp-mail-view") === "unified"; } catch { return false; } });
  const setUnified = (v: boolean) => { setUnifiedRaw(v); setBox(v ? { folder: "INBOX", uf: "\\Inbox" } : { folder: "INBOX" }); try { localStorage.setItem("bmp-mail-view", v ? "unified" : "account"); } catch { /* 저장 못 해도 동작 */ } };
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [unread, setUnread] = useState(params.get("unread") === "1");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [compose, setCompose] = useState<Compose | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [drawer, setDrawer] = useState(false); // 폰: 메일함(폴더) 서랍
  const press = useRef<{ t: ReturnType<typeof setTimeout> | undefined; fired: boolean }>({ t: undefined, fired: false });
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const toggle = (id: number) => setChecked((c) => { const n = new Set(c); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const openId = params.get("open") ? Number(params.get("open")) : null;
  const [lay, setLay] = useLayout();
  // 본문을 접어 둔 상태에서 메일을 고르면 본문을 다시 연다
  const prevOpen = useRef(openId);
  useEffect(() => { if (openId && openId !== prevOpen.current && lay.readerOff) setLay({ readerOff: false }); prevOpen.current = openId; }, [openId]); // eslint-disable-line react-hooks/exhaustive-deps
  const setOpen = (id: number | null) => { if (id) params.set("open", String(id)); else params.delete("open"); setParams(params, { replace: true }); };

  const { data: accounts } = useQuery({ queryKey: ["mail", "accounts"], queryFn: () => api.get<Account[]>("/api/mail/accounts") });
  const { data: folders } = useQuery({ queryKey: ["mail", "folders"], queryFn: () => api.get<Folder[]>("/api/mail/folders") });
  const list = useQuery({
    queryKey: ["mail", "list", box, query, unread, kind],
    queryFn: () => api.get<{ rows: Row[]; total: number; syncing?: boolean }>(`/api/mail/messages${qs({ account: box.uf ? undefined : box.account, folder: box.uf ? undefined : box.folder, uf: box.uf, kind: kind || undefined, q: query, unread: unread ? 1 : undefined, limit: 200 })}`),
    refetchInterval: (qq) => (qq.state.data?.syncing ? 3000 : false),
  });
  useEffect(() => setChecked(new Set()), [box, query, unread, kind]);
  useEffect(() => { const t = setTimeout(() => setQuery(q), 250); return () => clearTimeout(t); }, [q]);

  // 훅은 아래 이른 return 보다 먼저(계정을 불러오기 전·후로 훅 개수가 달라지면 React 오류 #310)
  const [shut, setShut] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem("bmp-mail-shut") ?? "[]")); } catch { return new Set(); } });
  const toggleShut = (k: string) => setShut((s0) => { const n = new Set(s0); if (n.has(k)) n.delete(k); else n.add(k); try { localStorage.setItem("bmp-mail-shut", JSON.stringify([...n])); } catch { /* 없어도 됨 */ } return n; });
  if (!accounts) return <Loading />;
  if (!accounts.length)
    return (
      <div className="content">
        <div style={{ maxWidth: 420, margin: "0 auto 12px" }}><MailViewPicker /></div>
        <Empty title={me.data?.login ? "고른 메일 계정이 없습니다(위에서 고르세요)." : "연결된 메일 계정이 없습니다."} action={<Link className="btn btn-primary" to="/settings#mail" style={{ textDecoration: "none" }}>설정에서 계정 연결</Link>}>
          Gmail·네이버·다음 등 IMAP 을 지원하는 계정을 앱 비밀번호로 연결합니다. 여러 계정을 한 받은편지함에서 봅니다.
        </Empty>
      </div>
    );

  const reload = () => { qc.invalidateQueries({ queryKey: ["mail"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); };
  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api.send<{ failed?: number }>("POST", "/api/mail/sync", box.account ? { accountId: box.account, folder: box.folder } : {});
      if (r.failed) toast({ text: `${r.failed}개 계정 동기화 실패 — 설정에서 확인하세요`, tone: "error" });
      reload();
    } catch (e) { onError(e); } finally { setSyncing(false); }
  };
  const ids = [...checked];
  const bulk = async (kind: "read" | "unread" | "trash" | "perm" | "move") => {
    try {
      if (kind === "trash" || kind === "perm") {
        const subjects = list.data!.rows.filter((r) => checked.has(r.id)).map((r) => r.subject);
        const ok = await confirm(kind === "perm"
          ? { title: `${ids.length}통을 영구 삭제할까요?`, body: "서버에서 바로 지워지며 되돌릴 수 없습니다.", items: subjects, confirmLabel: "영구 삭제", danger: true, typeToConfirm: "영구 삭제" }
          : { title: `${ids.length}통을 휴지통으로 옮길까요?`, items: subjects, confirmLabel: "휴지통으로", danger: true });
        if (!ok) return;
        await api.send("POST", "/api/mail/delete", { ids, permanent: kind === "perm" });
      } else if (kind === "move") {
        const folder = await ask({ title: `${ids.length}통을 옮길 폴더`, label: "폴더 이름 (없으면 새로 만듭니다)", confirmLabel: "옮기기" });
        if (!folder) return;
        await api.send("POST", "/api/mail/move", { ids, folder });
      } else {
        await api.send("POST", "/api/mail/flags", { ids, seen: kind === "read" });
      }
      setChecked(new Set());
      reload();
    } catch (e) { onError(e); }
  };
  const byAccount = accounts.map((a) => ({ a, fs: (folders ?? []).filter((f) => f.account_id === a.id) }));
  const ufolders = (() => {
    const m = new Map<string, { key: string; label: string; unread: number; accounts: Set<number>; custom: boolean }>();
    for (const f of folders ?? []) {
      const k = ukey(f);
      const g = m.get(k) ?? { key: k, label: folderLabel(f), unread: 0, accounts: new Set<number>(), custom: !f.special_use && f.path !== "INBOX" };
      g.unread += f.unread ?? 0; g.accounts.add(f.account_id); m.set(k, g);
    }
    return [...m.values()].sort((a, b) => { const ia = UORDER.indexOf(a.key), ib = UORDER.indexOf(b.key); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.label.localeCompare(b.label, "ko"); });
  })();
  const unifiedUnread = (folders ?? []).filter((f) => f.path === "INBOX").reduce((s, f) => s + (f.unread ?? 0), 0);
  // 접기: 계정째(a1) 또는 하위 폴더 묶음째(a1:게임) — 이 기기에 기억
  const rows = list.data?.rows ?? [];
  // 본문에서 이전·다음 메일(목록 순서), 지운 뒤엔 다음 메일로
  const at = openId ? rows.findIndex((r) => r.id === openId) : -1;
  const prevRow = at > 0 ? rows[at - 1] : undefined;
  const nextRow = at >= 0 ? rows[at + 1] : undefined;
  const newCut = Date.now() - 3 * 86400_000;
  const boxLabel = box.uf ? (ufolders.find((u) => u.key === box.uf)?.label ?? "메일함") : !box.account && box.folder === "INBOX" ? "모든 받은편지함" : `${accounts.find((a) => a.id === box.account)?.name ?? ""} · ${folderLabel((folders ?? []).find((f) => f.account_id === box.account && f.path === box.folder) ?? ({ path: box.folder, name: box.folder } as Folder))}`;

  const STRIP = "34px";
  const cols = [
    lay.sideOff ? STRIP : `${lay.side}px`, lay.sideOff ? "0px" : "6px",
    lay.listOff ? STRIP : lay.readerOff ? "minmax(0, 1fr)" : `${lay.list}px`, lay.listOff || lay.readerOff ? "0px" : "6px",
    lay.readerOff ? STRIP : "minmax(0, 1fr)",
  ].join(" ");

  return (
    <div className={`mail${openId ? " reading" : ""}${drawer ? " drawer" : ""}`} style={{ "--mail-cols": cols } as React.CSSProperties} onClickCapture={(e) => { if (drawer && (e.target as HTMLElement).closest(".mail-folder")) setTimeout(() => setDrawer(false), 0); }}>
      {drawer && <div className="mail-scrim" onClick={() => setDrawer(false)} aria-hidden />}
      <LoadBar active={syncing} label="새 메일 받는 중" />
      {lay.sideOff ? <Strip label="메일함" onOpen={() => setLay({ sideOff: false })} /> : (
      <nav className="mail-side" aria-label="메일함">
        <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6, borderBottom: "1px solid var(--frame)" }}>
          <div className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
            <div style={{ flex: 1 }}><SignButton onClick={() => setCompose({})}>새 메일</SignButton></div>
            <Btn small variant="ghost" icon={PanelLeftClose} aria-label="메일함 접기" title="메일함 접기" onClick={() => setLay({ sideOff: true })} />
          </div>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <Btn small icon={RefreshCw} onClick={sync} disabled={syncing} style={{ flex: 1 }}>{syncing ? "받는 중" : "새 메일 받기"}</Btn>
            <Link className="btn btn-sm" to="/mail/rules" style={{ textDecoration: "none" }} title="자동 필터"><Wand2 size={14} /> <span>자동 필터</span></Link>
          </div>
          <MailViewPicker />
          <div className="mail-tools">
            <button type="button" className="linkish" onClick={async () => {
              if (!(await confirm({ title: "모든 메일을 받을까요?", body: "평소에는 받은편지함·보낸편지함의 최근 1,000통만 받습니다. 전체 받기는 처음부터 끝까지 받아서 오래 걸릴 수 있습니다(진행은 아래 막대).", confirmLabel: "전체 받기" }))) return;
              try { await api.send("POST", "/api/mail/sync", { full: true }); toast({ text: "전체 받기를 시작했습니다" }); } catch (e) { onError(e); }
            }}>전체 받기</button>
            <Link to="/mail/guard">메일 보호</Link><Link to="/mail/teach">가르치기</Link><Link to="/mail/log">처리 기록</Link><Link to="/mail/bills">구독·청구</Link>
          </div>
          <SyncBar />
          <div className="seg" role="tablist" aria-label="폴더 보기" style={{ alignSelf: "flex-start" }}>
            <button type="button" className={!unified ? "on" : ""} onClick={() => setUnified(false)} title="계정마다 폴더를 따로 봅니다">계정별</button>
            <button type="button" className={unified ? "on" : ""} onClick={() => setUnified(true)} title="같은 종류·이름의 폴더를 계정 구분 없이 한데 봅니다">통합 폴더</button>
          </div>
        </div>
        {unified ? (
          <div>
            <div className="mail-acc"><span style={{ flex: 1 }}>모든 계정</span>
              <Btn small variant="ghost" icon={FolderPlus} aria-label="모든 계정에 폴더 만들기" title="모든 계정에 같은 이름으로 만들기" onClick={async () => {
                const name = await ask({ title: "모든 계정에 새 폴더", label: "폴더 이름 (계정마다 같은 이름으로 만들어 한데 보입니다)", confirmLabel: "만들기" });
                if (!name) return;
                try { const r = await api.send<{ created: string[] }>("POST", "/api/mail/folders/all", { name }); toast({ text: `${r.created.join(", ")}에 만들었습니다` }); reload(); } catch (e) { onError(e); }
              }} />
            </div>
            {ufolders.map((u) => (
              <button key={u.key} type="button" className={`mail-folder${box.uf === u.key ? " active" : ""}`} onClick={() => { setBox({ folder: "INBOX", uf: u.key }); setOpen(null); }} title={`${u.accounts.size}개 계정`}>
                <span>{u.label} {u.accounts.size > 1 && <small className="faint">· {u.accounts.size}</small>}</span>{u.unread > 0 && <b>{u.unread}</b>}
              </button>
            ))}
            <p className="faint" style={{ padding: "12px", fontSize: 12 }}>받은편지함·보낸편지함·스팸처럼 종류가 같은 폴더와, 이름이 같은 내 폴더를 계정 구분 없이 묶어 봅니다. 목록의 점 색이 계정입니다.</p>
          </div>
        ) : (<>
        <button type="button" className={`mail-folder${!box.account && box.folder === "INBOX" ? " active" : ""}`} style={{ paddingLeft: 12, fontWeight: 700 }} onClick={() => { setBox({ folder: "INBOX" }); setOpen(null); }}>
          <span>모든 받은편지함</span>{unifiedUnread > 0 && <b>{unifiedUnread}</b>}
        </button>
        {byAccount.map(({ a, fs }) => (
          <div key={a.id}>
            <div className="mail-acc">
              <button type="button" className="mail-fold" aria-expanded={!shut.has(`a${a.id}`)} aria-label={`${a.name} ${shut.has(`a${a.id}`) ? "펼치기" : "접기"}`} onClick={() => toggleShut(`a${a.id}`)}>{shut.has(`a${a.id}`) ? "▸" : "▾"}</button>
              <span className="dot" style={{ background: a.color ?? "var(--sign)" }} aria-hidden />
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }} title={a.address}>{a.name}</span>
              <Btn small variant="ghost" icon={Pencil} aria-label={`${a.name} 이름 바꾸기`} title="계정 이름 바꾸기" onClick={async () => {
                const name = await ask({ title: "메일 계정 이름 바꾸기", label: `${a.address} 에 보일 이름`, initial: a.name, confirmLabel: "바꾸기" });
                if (!name || name === a.name) return;
                try { await api.send("PUT", `/api/mail/accounts/${a.id}`, { name }); reload(); toast({ text: `'${name}'(으)로 바꿨습니다` }); } catch (e) { onError(e); }
              }} />
              <Btn small variant="ghost" icon={FolderPlus} aria-label={`${a.name}에 폴더 만들기`} onClick={async () => {
                const name = await ask({ title: `${a.name}에 새 폴더`, label: "폴더 이름", confirmLabel: "만들기" });
                if (!name) return;
                try { await api.send("POST", "/api/mail/folders", { accountId: a.id, name }); reload(); } catch (e) { onError(e); }
              }} />
            </div>
            {a.last_error && <p className="mail-acc err" style={{ paddingTop: 0 }} title={a.last_error}>동기화 실패 — 설정 확인</p>}
            {!shut.has(`a${a.id}`) && fs.map((f) => {
              const active = box.account === a.id && box.folder === f.path;
              const custom = f.path !== "INBOX" && !f.special_use;
              // 하위 폴더(게임/Twitch): 위 폴더가 접혀 있으면 숨김, 자식이 있으면 접기 단추
              const parts = f.path.startsWith("[Gmail]/") ? [f.path] : f.path.split("/");
              if (parts.slice(0, -1).some((_, i) => shut.has(`a${a.id}:${parts.slice(0, i + 1).join("/")}`))) return null;
              const kids = !f.path.startsWith("[Gmail]") && fs.some((x) => x.path.startsWith(`${f.path}/`));
              const kidUnread = kids ? fs.filter((x) => x.path.startsWith(`${f.path}/`)).reduce((n, x) => n + (x.unread ?? 0), 0) : 0;
              const gk = `a${a.id}:${f.path}`;
              return (
                <div key={f.path} style={{ display: "flex", paddingLeft: (parts.length - 1) * 12 }}>
                  {kids ? <button type="button" className="mail-fold" aria-expanded={!shut.has(gk)} aria-label={`${f.name} ${shut.has(gk) ? "펼치기" : "접기"}`} onClick={() => toggleShut(gk)} title={shut.has(gk) && kidUnread ? `안쪽 안 읽음 ${kidUnread}` : undefined}>{shut.has(gk) ? "▸" : "▾"}</button> : parts.length > 1 || fs.some((x) => x.path.includes("/") && !x.path.startsWith("[Gmail]")) ? <span className="mail-fold" aria-hidden /> : null}
                  <button type="button" className={`mail-folder${active ? " active" : ""}`}
                    onClick={() => { setBox({ account: a.id, folder: f.path }); setOpen(null); }}
                    onContextMenu={async (e) => {
                      e.preventDefault();
                      if (!custom) return;
                      const next = await ask({ title: `"${f.name}" 폴더 이름 바꾸기`, label: "새 이름", initial: f.name, confirmLabel: "이름 바꾸기" });
                      if (!next || next === f.name) return;
                      try { await api.send("PUT", "/api/mail/folders", { accountId: a.id, path: f.path, newName: next }); reload(); } catch (err) { onError(err); }
                    }}>
                    <span>{folderLabel(f)}</span>{!!f.unread && <b>{f.unread}</b>}
                  </button>
                  {active && custom && (
                    <Btn small variant="ghost" icon={Trash2} aria-label={`${f.name} 폴더 지우기`} onClick={async () => {
                      if (!(await confirm({ title: `"${f.name}" 폴더를 지울까요?`, body: "폴더 안 메일도 메일 서버에서 함께 지워집니다.", confirmLabel: "폴더 지우기", danger: true, typeToConfirm: f.name }))) return;
                      try { await api.send("DELETE", "/api/mail/folders", { accountId: a.id, path: f.path }); setBox({ folder: "INBOX" }); reload(); } catch (err) { onError(err); }
                    }} />
                  )}
                </div>
              );
            })}
            {!fs.length && <p className="faint" style={{ padding: "4px 12px 8px 30px", fontSize: 13 }}>{a.last_sync ? "폴더 없음" : "처음 받는 중…"}</p>}
          </div>
        ))}
        <p className="faint" style={{ padding: "12px", fontSize: 12 }}>내가 만든 폴더는 우클릭으로 이름을 바꾸고, 고른 뒤 휴지통 버튼으로 지웁니다.</p>
        </>)}
      </nav>
      )}
      {lay.sideOff ? <span /> : <Resizer which="side" value={lay.side} onChange={(v) => setLay({ side: v })} label="메일함 너비" />}

      {lay.listOff ? <Strip label="목록" onOpen={() => setLay({ listOff: false })} /> : (
      <section className="mail-list" aria-label="메일 목록">
        <LoadBar active={list.isFetching} label="목록 불러오는 중" />
        <div className="mail-list-head">
          <div className="mail-mobilebar">
            <Btn small icon={Menu} onClick={() => setDrawer(true)} aria-label="메일함 열기">{boxLabel}</Btn>
            <span style={{ flex: 1 }} />
            <Btn small icon={RefreshCw} onClick={sync} disabled={syncing} aria-label="새 메일 받기" />
            <Btn small variant="primary" icon={PenSquare} onClick={() => setCompose({})}>새 메일</Btn>
          </div>
          <div className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
            <input type="search" placeholder="보낸 사람·제목·내용 검색" value={q} onChange={(e) => setQ(e.target.value)} aria-label="메일 검색" style={{ flex: 1, minWidth: 0 }} />
            <Btn small variant="ghost" icon={PanelLeftClose} aria-label="목록 접기" title="목록 접기" onClick={() => setLay({ listOff: true, readerOff: false })} />
          </div>
          <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
            {([["", "전체"], ["clean", "광고 빼고"], ["ad", "광고"], ["risk", "위험·의심"]] as const).map(([k, l]) => (
              <button key={k} type="button" className={`chip chip-btn${kind === k ? " on" : ""}`} onClick={() => setKind(k)}>{l}</button>
            ))}
          </div>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span className="row" style={{ gap: 10 }}>
              <label className="check" style={{ fontSize: 13 }}><input type="checkbox" aria-label="모두 선택" checked={rows.length > 0 && rows.every((r) => checked.has(r.id))} ref={(el) => { if (el) el.indeterminate = checked.size > 0 && !rows.every((r) => checked.has(r.id)); }} onChange={(e) => setChecked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /> 모두</label>
              <label className="check" style={{ fontSize: 13 }}><input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} /> 안 읽은 것만</label>
            </span>
            <span className="muted" style={{ fontSize: 13 }}>{list.data ? `${list.data.total}통` : ""}</span>
          </div>
          {checked.size > 0 && (
            <div className="row mail-bulk">
              <b style={{ fontSize: 13 }}>{checked.size}통 선택</b>
              <Btn small onClick={() => bulk("read")}>읽음</Btn>
              <Btn small onClick={() => bulk("unread")}>안 읽음</Btn>
              <Btn small icon={FolderInput} onClick={() => bulk("move")}>이동</Btn>
              <Btn small variant="danger" onClick={() => bulk("trash")}>삭제</Btn>
              <Btn small variant="ghost" onClick={() => bulk("perm")}>영구 삭제</Btn>
              <Btn small variant="ghost" icon={X} onClick={() => setChecked(new Set())}>선택 해제</Btn>
              <span className="faint" style={{ fontSize: 12, width: "100%" }}>선택하는 동안에는 메일을 눌러도 열리지 않고 선택만 바뀝니다.</span>
            </div>
          )}
        </div>
        {list.isLoading ? <Loading /> : list.error ? <ErrorNote error={list.error} onRetry={() => list.refetch()} /> : (
          <ul className="mail-items">
            {!rows.length && <li><Empty title={list.data?.syncing ? "이 폴더 메일을 처음 받아 오는 중입니다…" : query ? "찾는 메일이 없습니다." : unread ? "안 읽은 메일이 없습니다." : "메일이 없습니다."}>{list.data?.syncing ? "받은편지함·보낸편지함 말고는 처음 열 때 받아 옵니다. 잠시만 기다리세요." : null}</Empty></li>}
            {rows.map((r) => (
              <li key={r.id} className={`mail-item${r.seen ? "" : " unread"}${openId === r.id ? " open" : ""}${checked.has(r.id) ? " picked" : ""}`}
                onClick={() => { if (press.current.fired) { press.current.fired = false; return; } if (checked.size) toggle(r.id); else setOpen(r.id); }}
                onPointerDown={(e) => { if (e.pointerType !== "touch") return; press.current.fired = false; clearTimeout(press.current.t); press.current.t = setTimeout(() => { press.current.fired = true; toggle(r.id); navigator.vibrate?.(15); }, 500); }}
                onPointerUp={() => clearTimeout(press.current.t)} onPointerCancel={() => clearTimeout(press.current.t)} onPointerMove={(e) => { if (Math.abs(e.movementY) > 2) clearTimeout(press.current.t); }}
                onContextMenu={(e) => { if (press.current.fired) e.preventDefault(); }}>
                <label className="mail-check" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label="선택" checked={checked.has(r.id)} onChange={() => toggle(r.id)} /></label>
                <span className="from">{(!box.account || box.uf) && <span className="dot" style={{ background: r.color ?? "var(--sign)", marginRight: 6, width: 8, height: 8 }} aria-label={r.account_name} />}{r.from_name || r.from_addr}</span>
                <span className="date">{r.has_attach ? <Paperclip size={12} aria-label="첨부 있음" /> : null} {r.flagged ? <Star size={12} aria-label="별표" /> : null} {fmtDate(r.date)}</span>
                <span className="subj">{!r.seen && new Date(r.date).getTime() >= newCut && <span className="tag-new">NEW</span>}{(r.risk ?? 0) >= 3 && <span className={`tag-risk${(r.risk ?? 0) >= 5 ? " hi" : ""}`} title={r.risk_why ?? ""}>{(r.risk ?? 0) >= 5 ? "위험" : "의심"}</span>}{!!r.is_ad && <span className="tag-ad">광고</span>}{r.subject}</span>
                {r.snippet && <span className="snip">{r.snippet}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      )}
      {lay.listOff || lay.readerOff ? <span /> : <Resizer which="list" value={lay.list} onChange={(v) => setLay({ list: v })} label="목록 너비" />}

      {lay.readerOff ? <Strip label="본문" side="right" onOpen={() => setLay({ readerOff: false })} /> : (
      <section className="reader" aria-label="메일 본문"
        onTouchStart={(e) => { const t = e.touches[0]; swipe.current = { x: t.clientX, y: t.clientY }; }}
        onTouchEnd={(e) => {
          const s0 = swipe.current; swipe.current = null; if (!s0 || !openId) return;
          const t = e.changedTouches[0], dx = t.clientX - s0.x, dy = t.clientY - s0.y;
          if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
          const to = dx < 0 ? nextRow : prevRow; if (to) setOpen(to.id);
        }}>
        {openId ? (
          <>
            <div className="row" style={{ padding: "6px 12px", borderBottom: "1px solid var(--hair)", justifyContent: "space-between", flexWrap: "nowrap" }}>
              <span className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
                <Btn small variant="ghost" icon={ArrowLeft} onClick={() => setOpen(null)}>목록</Btn>
                <Btn small variant="ghost" icon={ChevronLeft} disabled={!prevRow} onClick={() => prevRow && setOpen(prevRow.id)} aria-label="이전 메일" title="이전 메일" />
                <Btn small variant="ghost" icon={ChevronRight} disabled={!nextRow} onClick={() => nextRow && setOpen(nextRow.id)} aria-label="다음 메일" title="다음 메일" />
                {at >= 0 && <span className="faint" style={{ fontSize: 12 }}>{at + 1}/{rows.length}</span>}
              </span>
              <Btn small variant="ghost" icon={PanelRightClose} aria-label="본문 접기" title="본문 접기(목록 넓게)" onClick={() => setLay({ readerOff: true, listOff: false })} />
            </div>
            <Reader key={openId} id={openId} accounts={accounts} onCompose={setCompose} onGone={(del) => setOpen(del && nextRow ? nextRow.id : null)} />
            {/* 폰: 본문만 보일 때 아래에서 바로 이전·다음(옆으로 밀어도 넘어감) */}
            <nav className="reader-nav" aria-label="이전·다음 메일">
              <button type="button" disabled={!prevRow} onClick={() => prevRow && setOpen(prevRow.id)}><ChevronLeft size={20} aria-hidden /><span><small>이전</small>{prevRow ? prevRow.subject || "(제목 없음)" : "처음 메일"}</span></button>
              <span className="reader-nav-pos">{at >= 0 ? `${at + 1}/${rows.length}` : ""}</span>
              <button type="button" disabled={!nextRow} onClick={() => nextRow && setOpen(nextRow.id)}><span><small>다음</small>{nextRow ? nextRow.subject || "(제목 없음)" : "마지막 메일"}</span><ChevronRight size={20} aria-hidden /></button>
            </nav>
          </>
        ) : (
          <div style={{ display: "grid", placeItems: "center", height: "100%", color: "var(--muted)", gridRow: "1 / 4" }}>
            <div style={{ textAlign: "center" }}>
              <PenSquare size={28} aria-hidden /><p style={{ marginTop: 8 }}>메일을 고르면 여기에 본문이 열립니다.</p>
              <Btn small variant="ghost" icon={PanelRightClose} onClick={() => setLay({ readerOff: true, listOff: false })} style={{ marginTop: 10 }}>본문 칸 접고 목록 넓게</Btn>
            </div>
          </div>
        )}
      </section>
      )}
      {compose && <ComposeSheet init={compose} accounts={accounts} onClose={() => setCompose(null)} />}
    </div>
  );
}
