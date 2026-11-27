import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Check, Send, Trash2 } from "lucide-react";
import { api, fmtDate } from "../api";
import { useHiddenMenus, linkHidden } from "../Shell";
import { currentSub, deviceLabel, isIos, isStandalone, pushSupported, subscribe, unsubscribe } from "../push";
import { Btn, Empty, ErrorNote, Loading, useConfirm, useErrorToast, useToast } from "../ui";

/** 알림 — 목록(전체·안 읽은 것·종류별)과 앱 알림 설정(이 기기 받기, 받을 종류, 야간). 설정은 사람마다 따로 */
type Note = { id: number; kind: string; title: string; body: string | null; link: string | null; read: number; created_at: string };
type Prefs = { kinds: Record<string, boolean>; quiet: { on: boolean; from: string; to: string; urgent: boolean } };
type Push = { publicKey: string; kinds: [string, string][]; prefs: Prefs; who: string; subs: { id: number; label: string | null; created_at: string; last_ok: string | null; last_error: string | null }[] };

export function NotificationsPage() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") === "settings" ? "settings" : "list";
  return (
    <>
      <div className="page-head"><div><h1>알림</h1><p>BMP 알림을 모아 보고, 폰 잠금 화면으로 받을 알림(앱 알림)을 정합니다. 설정은 사람마다 따로입니다.</p></div></div>
      <nav className="tabs" aria-label="알림">
        <button type="button" className={`tab${tab === "list" ? " active" : ""}`} onClick={() => setSp({}, { replace: true })}><Bell size={15} aria-hidden /> 알림 목록</button>
        <button type="button" className={`tab${tab === "settings" ? " active" : ""}`} onClick={() => setSp({ tab: "settings" }, { replace: true })}>앱 알림 설정</button>
      </nav>
      {tab === "list" ? <NoteList /> : <PushSettings />}
    </>
  );
}

function NoteList() {
  const qc = useQueryClient();
  const [only, setOnly] = useState<"" | "unread">("");
  const [kind, setKind] = useState("");
  const { data, isLoading, error } = useQuery({ queryKey: ["notifications", "all"], queryFn: () => api.get<{ unread: number; items: Note[] }>("/api/notifications?all=1&limit=500") });
  const labels = useQuery({ queryKey: ["push"], queryFn: () => api.get<Push>("/api/push") });
  const kl = new Map(labels.data?.kinds ?? []);
  const hidden = useHiddenMenus();
  const read = async (b: object) => { await api.send("POST", "/api/notifications/read", b); qc.invalidateQueries({ queryKey: ["notifications"] }); };
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorNote error={error} />;
  const all = data.items.filter((n) => !linkHidden(n.link, hidden));
  const kinds = [...new Set(all.map((n) => n.kind))];
  const list = all.filter((n) => (!only || !n.read) && (!kind || n.kind === kind));
  return (
    <section>
      <div className="row" style={{ flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
        <div className="seg" role="tablist" aria-label="읽음">
          <button type="button" className={!only ? "on" : undefined} onClick={() => setOnly("")}>전체 {all.length}</button>
          <button type="button" className={only ? "on" : undefined} onClick={() => setOnly("unread")}>안 읽은 것 {all.filter((n) => !n.read).length}</button>
        </div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="종류"><option value="">모든 종류</option>{kinds.map((k) => <option key={k} value={k}>{kl.get(k) ?? k}</option>)}</select>
        <span style={{ flex: 1 }} />
        <Btn small variant="ghost" icon={Check} disabled={!data.unread} onClick={() => void read({ all: true })}>모두 읽음</Btn>
        <Btn small variant="ghost" icon={Trash2} onClick={() => void read({ clear: true })}>읽은 것 지우기</Btn>
      </div>
      {!list.length ? <Empty title="알림이 없습니다." /> : (
        <ul className="rows">
          {list.map((n) => (
            <li key={n.id} className={`note-row${n.read ? "" : " unread"}`}>
              <Link to={n.link ?? "/"} onClick={() => { if (!n.read) void read({ ids: [n.id] }); }} style={{ minWidth: 0, flex: 1, textDecoration: "none", color: "inherit" }}>
                <span className="chip">{kl.get(n.kind) ?? n.kind}</span> <b>{n.title}</b> <span className="faint" style={{ fontSize: 12 }}>{fmtDate(n.created_at)}</span>
                {n.body && <div className="sub" style={{ whiteSpace: "pre-wrap" }}>{n.body}</div>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PushSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const { data, isLoading, error } = useQuery({ queryKey: ["push"], queryFn: () => api.get<Push>("/api/push") });
  const [mine, setMine] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void currentSub().then((s) => setMine(!!s)); }, []);
  const reload = () => qc.invalidateQueries({ queryKey: ["push"] });
  const put = async (b: Partial<Prefs>) => { try { await api.send("PUT", "/api/push/prefs", b); reload(); } catch (e) { onError(e); } };
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorNote error={error} />;
  const p = data.prefs;
  const supported = pushSupported();
  const needHome = isIos() && !isStandalone();
  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="panel stack" style={{ gap: 8 }}>
        <h2 style={{ margin: 0 }}>이 기기에서 알림 받기 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>· {data.who.split("@")[0]} 의 알림</span></h2>
        {needHome ? (
          <p className="notice" style={{ margin: 0 }}>아이폰은 <b>홈 화면에 추가한 BMP</b>에서만 알림을 받을 수 있습니다. Safari 공유 → '홈 화면에 추가' 후, 홈 화면 BMP 를 열어 여기서 다시 누르세요.</p>
        ) : !supported ? (
          <p className="notice" style={{ margin: 0 }}>이 브라우저는 앱 알림을 받을 수 없습니다(아이폰은 iOS 16.4 이상, 갤럭시는 Chrome).</p>
        ) : (
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {mine ? (
              <>
                <span className="chip chip-ink"><Bell size={13} aria-hidden /> 이 기기는 받는 중</span>
                <Btn small icon={Send} onClick={async () => { try { const r = await api.send<{ ok: number; total: number }>("POST", "/api/push/test"); toast({ text: `시험 알림을 보냈습니다(${r.ok}/${r.total}대)` }); reload(); } catch (e) { onError(e); } }}>시험 알림</Btn>
                <Btn small variant="ghost" icon={BellOff} onClick={async () => { if (!(await confirm({ title: "이 기기에서 알림을 그만 받을까요?", confirmLabel: "그만 받기" }))) return; await unsubscribe(); setMine(false); reload(); }}>이 기기 끄기</Btn>
              </>
            ) : (
              <Btn variant="primary" icon={Bell} disabled={busy} onClick={async () => {
                setBusy(true);
                try { await subscribe(data.publicKey, deviceLabel()); setMine(true); toast({ text: "이 기기에서 알림을 받습니다 — '시험 알림'으로 확인해 보세요" }); reload(); } catch (e) { onError(e); } finally { setBusy(false); }
              }}>{busy ? "허용을 묻는 중…" : "이 기기에서 알림 받기"}</Btn>
            )}
          </div>
        )}
        <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>앱을 닫아도 잠금 화면으로 옵니다. 알림을 누르면 그 내용이 있는 화면으로 열고 그 자리까지 내려갑니다. PC 의 BMP 가 켜져 있어야 보낼 수 있습니다.</p>
        {data.subs.length > 0 && (
          <ul className="rows" style={{ margin: 0 }}>
            {data.subs.map((s) => (
              <li key={s.id} className="log-row">
                <span><b>{s.label ?? "기기"}</b> <span className="faint" style={{ fontSize: 12 }}>등록 {fmtDate(s.created_at)}{s.last_ok ? ` · 마지막 전달 ${fmtDate(s.last_ok)}` : ""}{s.last_error ? ` · 문제: ${s.last_error}` : ""}</span></span>
                <Btn small variant="ghost" icon={Trash2} aria-label="이 기기 빼기" onClick={async () => { await api.send("DELETE", `/api/push/subs/${s.id}`); reload(); }} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel stack" style={{ gap: 8 }}>
        <h2 style={{ margin: 0 }}>야간 알림</h2>
        <label className="check"><input type="checkbox" checked={p.quiet.on} onChange={(e) => void put({ quiet: { ...p.quiet, on: e.target.checked } })} /> <b>밤에는 앱 알림을 보내지 않기</b></label>
        <div className="row" style={{ gap: 8, flexWrap: "wrap", opacity: p.quiet.on ? 1 : 0.5 }}>
          <label className="row" style={{ gap: 6 }}>부터 <input type="time" value={p.quiet.from} disabled={!p.quiet.on} onChange={(e) => e.target.value && void put({ quiet: { ...p.quiet, from: e.target.value } })} /></label>
          <label className="row" style={{ gap: 6 }}>까지 <input type="time" value={p.quiet.to} disabled={!p.quiet.on} onChange={(e) => e.target.value && void put({ quiet: { ...p.quiet, to: e.target.value } })} /></label>
        </div>
        <label className="check" style={{ opacity: p.quiet.on ? 1 : 0.5 }}><input type="checkbox" checked={p.quiet.urgent} disabled={!p.quiet.on} onChange={(e) => void put({ quiet: { ...p.quiet, urgent: e.target.checked } })} /> 급한 메일·긴급 알림은 밤에도 받기</label>
        <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>밤에 보내지 않은 알림도 알림 목록에는 그대로 남습니다.</p>
      </section>

      <section className="panel stack" style={{ gap: 8 }}>
        <h2 style={{ margin: 0 }}>받을 알림</h2>
        <div className="push-kinds">
          {data.kinds.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={!!p.kinds[k]} onChange={(e) => void put({ kinds: { [k]: e.target.checked } })} /> {l}</label>)}
        </div>
      </section>
    </div>
  );
}
