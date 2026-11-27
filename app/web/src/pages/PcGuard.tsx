import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, ShieldAlert, ShieldCheck, ScanSearch, Trash2, Check } from "lucide-react";
import { api, fmtDate } from "../api";
import { useMe } from "../me";
import { Btn, Empty, ErrorNote, Loading, useConfirm, useErrorToast, useToast } from "../ui";
import { WifiTab, What } from "./pcguard/Wifi";
import { explain } from "./pcguard/known";

/** 항목 이름 아래 '이게 뭔지' 한 줄(사전에 있는 것만) */
const Explain = ({ name }: { name: string }) => { const t = explain(name); return t ? <div style={{ fontSize: 12.5, whiteSpace: "normal" }}>{t}</div> : null; };
type Batch = { running: boolean; names: string[]; result: string | null };
type Startup = { name: string; cmd: string; where: string };
type Removed = Startup & { id: string; at: string };
/** HKLM·모든 사용자 시작 폴더는 지울 때 PC 화면에 관리자 승인 창이 뜬다 */
const needsAdmin = (where: string) => /HKLM|Common Startup/i.test(where);

/** PC 지킴이 — Defender 상태·빠른 검사, 새로 생긴 시작 프로그램·서비스·예약 작업·설치 프로그램, 은행 보안 프로그램 정리 */
type Program = { name: string; publisher: string | null; version: string | null; date: string | null; key: string; banking: boolean; uninstall: boolean };
type Status = {
  at: string | null; unseen: number; scan: { running: boolean; started: string | null; ended: string | null; result: string | null };
  defender?: { on: boolean; realtime: boolean; sig: string | null; quick: string | null; full: string | null } | null;
  threats?: { at: string; id: string; threat: string | null; res: string; action: string }[];
  startup?: Startup[]; tasks?: { name: string; state: string; exec: string }[];
  services?: { name: string; display: string; path: string | null; mode: string; state: string }[]; programs?: Program[];
};
type Ev = { id: number; at: string; kind: string; action: string; name: string; detail: string | null; seen: number };
/** 서비스·예약 작업 상태(PowerShell 영어 값) → 쉬운 말 */
const STATE: Record<string, string> = { Running: "실행 중", Stopped: "멈춤", Ready: "대기", Disabled: "꺼짐", Queued: "차례 기다림", Auto: "PC 켜면 자동 시작", Manual: "필요할 때 시작", Boot: "부팅 때 시작", System: "부팅 때 시작" };
const ko = (x: string) => STATE[x] ?? x;
const KIND: Record<string, string> = { startup: "시작 프로그램", service: "서비스", task: "예약 작업", program: "설치 프로그램", threat: "Defender 탐지", defender: "Defender" };

export function PcGuardPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const me = useMe();
  const remote = !!me.data?.remote;
  const st = useQuery({ queryKey: ["pc", "status"], queryFn: () => api.get<Status>("/api/pc/status"), refetchInterval: (q) => (q.state.data?.scan.running ? 5000 : 60_000) });
  const ev = useQuery({ queryKey: ["pc", "events"], queryFn: () => api.get<Ev[]>("/api/pc/events") });
  const [tab, setTab] = useState<"events" | "programs" | "startup" | "tasks" | "services" | "wifi">("events");
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const bt = useQuery({ queryKey: ["pc", "batch"], queryFn: () => api.get<Batch>("/api/pc/uninstall-batch"), refetchInterval: (q) => (q.state.data?.running ? 3000 : false) });
  const toggle = (k: string) => setPick((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const pickBox = (p: Program) => (remote || !p.uninstall ? null : <input type="checkbox" aria-label={`${p.name} 고르기`} checked={pick.has(p.key)} onChange={() => toggle(p.key)} style={{ marginRight: 8, flex: "none" }} />);
  // 일괄 삭제가 끝나면 목록을 다시 읽는다
  const wasRunning = useRef(false);
  useEffect(() => { if (wasRunning.current && !bt.data?.running) reload(); wasRunning.current = !!bt.data?.running; }, [bt.data?.running]);
  const removeBatch = async () => {
    const list = (s?.programs ?? []).filter((p) => pick.has(p.key));
    if (!list.length) return;
    if (!(await confirm({ title: `${list.length}개를 한 번에 지울까요?`, body: `${list.map((p) => p.name).join(", ")}\n\nPC 화면에 관리자 승인 창이 한 번 뜹니다. 조용히 지울 수 있는 것은 창 없이, 아닌 것은 그 프로그램의 제거 창이 차례로 뜹니다. 끝나면 지워진 것과 남은 것을 알려 드립니다.`, confirmLabel: "한 번에 지우기", danger: true }))) return;
    try { await api.send("POST", "/api/pc/uninstall-batch", { keys: [...pick] }); setPick(new Set()); toast({ text: "지우는 중 — PC 화면의 관리자 승인 창에서 '예'를 누르세요" }); void bt.refetch(); } catch (e) { onError(e); }
  };
  const reload = () => qc.invalidateQueries({ queryKey: ["pc"] });
  const refresh = async () => { setBusy(true); try { const r = await api.send<{ first: boolean; added: number }>("POST", "/api/pc/refresh"); toast({ text: r.first ? "처음 스냅샷을 기준으로 저장했습니다" : `다시 확인했습니다 — 새로 생긴 것 ${r.added}개` }); reload(); } catch (e) { onError(e); } finally { setBusy(false); } };
  const scan = async () => { try { await api.send("POST", "/api/pc/scan"); toast({ text: "Defender 빠른 검사를 시작했습니다(몇 분)" }); reload(); } catch (e) { onError(e); } };
  const uninstall = async (p: Program) => {
    if (!(await confirm({ title: `${p.name} 제거 도구를 띄울까요?`, body: "이 프로그램이 등록해 둔 제거 창이 뜹니다. 그 창에서 진행하세요(관리자 권한을 물을 수 있습니다). 은행·공공 사이트에 다시 들어가면 또 설치를 요구할 수 있습니다.", confirmLabel: "제거 창 띄우기", danger: true }))) return;
    try { await api.send("POST", "/api/pc/uninstall", { key: p.key }); toast({ text: `${p.name} 제거 창을 띄웠습니다 — 끝나면 '다시 확인'` }); } catch (e) { onError(e); }
  };
  const removed = useQuery({ queryKey: ["pc", "startup", "removed"], queryFn: () => api.get<Removed[]>("/api/pc/startup/removed"), enabled: tab === "startup" });
  const [suBusy, setSuBusy] = useState(false);
  const removeStartup = async (x: Startup) => {
    if (!(await confirm({ title: `${x.name} 을(를) 시작 프로그램에서 뺄까요?`, body: `레지스트리 값은 지우고, 시작 폴더 바로가기는 보관 폴더로 옮깁니다. 프로그램 자체는 지우지 않으며, 아래 '삭제한 시작 프로그램'에서 되살릴 수 있습니다.${needsAdmin(x.where) ? "\n\n모든 사용자용 항목이라 PC 화면에 관리자 승인 창이 뜹니다." : ""}`, confirmLabel: "삭제", danger: true }))) return;
    setSuBusy(true);
    try { await api.send("POST", "/api/pc/startup/remove", { name: x.name, where: x.where }); toast({ text: `${x.name} 을(를) 시작 프로그램에서 뺐습니다` }); reload(); } catch (e) { onError(e); } finally { setSuBusy(false); }
  };
  const restoreStartup = async (r: Removed) => {
    setSuBusy(true);
    try { await api.send("POST", "/api/pc/startup/restore", { id: r.id }); toast({ text: `${r.name} 을(를) 되살렸습니다` }); reload(); } catch (e) { onError(e); } finally { setSuBusy(false); }
  };
  const s = st.data;
  if (st.isLoading) return <Loading />;
  if (st.error || !s) return <ErrorNote error={st.error} />;
  const d = s.defender;
  const banking = (s.programs ?? []).filter((p) => p.banking);
  const events = ev.data ?? [];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>PC 지킴이</h1>
          <p>바이러스나 나도 모르게 깔린 프로그램이 없는지 지켜봅니다. 윈도 기본 백신(Defender)으로 검사하고, 30분마다 PC 를 둘러보다 새로 생긴 게 있으면 알려 줍니다. 보기만 하고 설정은 바꾸지 않습니다.</p>
        </div>
        {!remote && <Btn icon={RefreshCw} disabled={busy} onClick={() => void refresh()}>{busy ? "확인 중…" : "다시 확인"}</Btn>}
      </div>
      <div className="grid2" style={{ marginBottom: 16 }}>
        <section className="panel stack" style={{ gap: 6 }}>
          <h2 style={{ margin: 0 }}>{d?.realtime ? <ShieldCheck size={18} aria-hidden style={{ verticalAlign: -3 }} /> : <ShieldAlert size={18} aria-hidden style={{ verticalAlign: -3 }} />} Windows Defender</h2>
          <What>윈도에 기본으로 들어 있는 무료 백신입니다. 실시간 보호는 파일을 열 때마다 바이러스를 바로 검사하는 기능이라 늘 켜져 있어야 합니다.</What>
          {!d ? <p className="faint" style={{ margin: 0 }}>상태를 읽지 못했습니다{s.at ? "" : " — 서버가 뜨고 2분 뒤 첫 확인을 합니다"}.</p> : (
            <>
              <div>실시간 보호 <b className={d.realtime ? "" : "danger-text"}>{d.realtime ? "켜짐" : "꺼짐"}</b> · 백신 {d.on ? "켜짐" : "꺼짐"}</div>
              <div className="faint" style={{ fontSize: 13 }}>바이러스 목록(정의) 업데이트 {d.sig ? fmtDate(d.sig) : "—"} · 마지막 빠른 검사 {d.quick ? fmtDate(d.quick) : "—"} · 정밀 검사 {d.full ? fmtDate(d.full) : "안 함"}</div>
            </>
          )}
          <What>빠른 검사는 바이러스가 잘 숨는 곳만 몇 분 동안 훑고, 정밀 검사는 모든 파일을 보느라 오래 걸립니다. 바이러스 목록은 새 바이러스를 알아보는 사전이라 최근 날짜일수록 좋습니다.</What>
          {!remote && <div className="row" style={{ gap: 8 }}><Btn small icon={ScanSearch} disabled={s.scan.running} onClick={() => void scan()}>{s.scan.running ? "빠른 검사 중…" : "빠른 검사"}</Btn>{s.scan.result && <span className="faint" style={{ fontSize: 12.5 }}>{fmtDate(s.scan.ended ?? "")} · {s.scan.result}</span>}</div>}
        </section>
        <section className="panel stack" style={{ gap: 6 }}>
          <h2 style={{ margin: 0 }}>최근 탐지</h2>
          <What>Defender 가 위험하다고 보고 막거나 지운 파일 기록입니다.</What>
          {!s.threats?.length ? <p className="faint" style={{ margin: 0 }}>Defender 탐지 기록이 없습니다.</p> : (
            <ul className="rows" style={{ margin: 0 }}>{s.threats.slice(0, 5).map((t) => <li key={`${t.id}-${t.at}`} className="log-row"><span style={{ minWidth: 0 }}><b>{t.threat ?? t.id}</b> <span className="faint" style={{ fontSize: 12 }}>{fmtDate(t.at)} · {t.action === "True" ? "처리됨" : "처리 안 됨"}</span><div className="sub mono" style={{ overflowWrap: "anywhere" }}>{t.res.split(";")[0].replace(/^file:_/, "")}</div></span></li>)}</ul>
          )}
        </section>
      </div>
      {banking.length > 0 && (
        <section className="panel" style={{ marginBottom: 16 }}>
          <h2 style={{ marginTop: 0 }}>은행·공공 사이트 보안 프로그램 {banking.length}개</h2>
          <What>은행·관공서 사이트가 들어갈 때 깔게 하는 보안 프로그램입니다. 평소엔 뒤에서 PC 를 느리게 해 구라제거기로 흔히 지우고, 필요하면 사이트가 다시 설치를 요구합니다. 체크하고 '한 번에 지우기'를 누르면 구라제거기처럼 차례로 지웁니다.</What>
          {!remote && <div className="row" style={{ gap: 8, marginBottom: 6 }}><Btn small variant="ghost" onClick={() => setPick(new Set(banking.filter((p) => p.uninstall).map((p) => p.key)))}>보안 프로그램 모두 고르기</Btn></div>}
          <ul className="rows">{banking.map((p) => <li key={p.key} className="log-row"><span style={{ display: "flex", alignItems: "flex-start", minWidth: 0 }}>{pickBox(p)}<span><b>{p.name}</b> <span className="faint" style={{ fontSize: 12 }}>{p.publisher ?? ""} {p.version ?? ""}</span></span></span>{!remote && p.uninstall && <Btn small variant="ghost" icon={Trash2} onClick={() => void uninstall(p)}>제거</Btn>}</li>)}</ul>
        </section>
      )}
      {remote && banking.length > 0 && <p className="faint" style={{ fontSize: 12.5 }}>지우기는 PC 앞에서만 됩니다(관리자 승인 창이 PC 화면에 뜸).</p>}
      {(pick.size > 0 || bt.data?.running || bt.data?.result) && (
        <div className="panel row" style={{ position: "sticky", top: 8, zIndex: 5, gap: 8, marginBottom: 12, alignItems: "center", flexWrap: "wrap" }} role="status">
          {bt.data?.running ? <span>지우는 중: {bt.data.names.join(", ")} — PC 화면의 승인 창·제거 창을 확인하세요</span> : (
            <>
              {pick.size > 0 && <><b>{pick.size}개 고름</b><Btn small icon={Trash2} onClick={() => void removeBatch()}>한 번에 지우기</Btn><Btn small variant="ghost" onClick={() => setPick(new Set())}>고르기 취소</Btn></>}
              {!pick.size && bt.data?.result && <span className="faint">지난 일괄 삭제: {bt.data.result}</span>}
            </>
          )}
        </div>
      )}
      <nav className="tabs" aria-label="PC 지킴이">
        {([["events", `바뀐 것${s.unseen ? ` ${s.unseen}` : ""}`], ["programs", `설치 프로그램 ${s.programs?.length ?? 0}`], ["startup", `시작 프로그램 ${s.startup?.length ?? 0}`], ["tasks", `예약 작업 ${s.tasks?.length ?? 0}`], ["services", `타사 서비스 ${s.services?.length ?? 0}`], ["wifi", "와이파이"]] as const).map(([k, l]) => (
          <button key={k} type="button" className={`tab${tab === k ? " active" : ""}`} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>
        ))}
      </nav>
      {tab === "events" && (
        <section id="pc-events">
          <What>30분마다 PC 를 둘러보고 지난번에 없던 프로그램·자동 실행이 생기거나 없어지면 적어 둡니다. 직접 설치한 적 없는데 '새로'가 보이면 확인해 보세요.</What>
          {s.unseen > 0 && <div style={{ marginBottom: 8 }}><Btn small variant="ghost" icon={Check} onClick={async () => { await api.send("POST", "/api/pc/events/seen"); reload(); }}>모두 확인함</Btn></div>}
          {!events.length ? <Empty title="아직 바뀐 것이 없습니다.">첫 확인을 기준으로 저장하고, 그 뒤 새로 생기거나 없어진 것을 여기에 남깁니다.</Empty> : (
            <ul className="rows">{events.map((e) => <li key={e.id} className="log-row" style={{ opacity: e.seen ? 0.7 : 1 }}><span style={{ minWidth: 0 }}><span className={`chip${e.action === "새로" || e.action === "탐지" || e.action === "꺼짐" ? " chip-sign" : ""}`}>{KIND[e.kind] ?? e.kind} · {e.action}</span> <b>{e.name}</b> <span className="faint" style={{ fontSize: 12 }}>{fmtDate(e.at)}</span>{e.detail && <div className="sub mono" style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{e.detail}</div>}</span></li>)}</ul>
          )}
        </section>
      )}
      {tab === "programs" && <What>이 PC 에 깔린 프로그램 전체입니다(윈도 설정 &gt; 앱 목록과 같음). 모르는 이름이 있으면 검색해 보고 필요 없으면 지우세요. 여러 개를 체크해 한 번에 지울 수 있습니다(구라제거기처럼).</What>}
      {tab === "programs" && (
        <ul className="rows">{(s.programs ?? []).map((p) => <li key={p.key + p.name} className="log-row"><span style={{ display: "flex", alignItems: "flex-start", minWidth: 0 }}>{pickBox(p)}<span style={{ minWidth: 0 }}><b>{p.name}</b> {p.banking && <span className="chip chip-sign">은행·공공 보안</span>}<Explain name={p.name} /><div className="sub">{p.publisher ?? ""} {p.version ?? ""}{p.date ? ` · 설치 ${p.date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3")}` : ""}</div></span></span>{!remote && p.uninstall && <Btn small variant="ghost" icon={Trash2} aria-label={`${p.name} 제거`} onClick={() => void uninstall(p)} />}</li>)}</ul>
      )}
      {tab === "startup" && <What>PC 를 켜면 저절로 같이 켜지는 프로그램입니다. 많을수록 부팅이 느려지고, 모르는 이름은 악성코드일 수 있습니다.</What>}
      {tab === "startup" && <ul className="rows">{(s.startup ?? []).map((x, i) => <li key={i} className="log-row"><span style={{ minWidth: 0 }}><b>{x.name}</b><Explain name={x.name} /><div className="sub mono" style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{x.cmd} · {x.where}</div></span>{!remote && <Btn small variant="ghost" icon={Trash2} disabled={suBusy} aria-label={`${x.name} 시작 프로그램에서 삭제`} title={needsAdmin(x.where) ? "삭제 — 모든 사용자용이라 PC 화면에 관리자 승인 창이 뜹니다" : "삭제 — 되살리기 가능"} onClick={() => void removeStartup(x)} />}</li>)}</ul>}
      {tab === "startup" && !!removed.data?.length && (
        <details style={{ marginTop: 12 }}>
          <summary>삭제한 시작 프로그램 {removed.data.length}</summary>
          <ul className="rows">{removed.data.map((r) => <li key={r.id} className="log-row"><span style={{ minWidth: 0 }}><b>{r.name}</b> <span className="faint" style={{ fontSize: 12 }}>{fmtDate(r.at)}</span><div className="sub mono" style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{r.cmd} · {r.where}</div></span>{!remote && <Btn small variant="ghost" disabled={suBusy} title={needsAdmin(r.where) ? "PC 화면에 관리자 승인 창이 뜹니다" : undefined} onClick={() => void restoreStartup(r)}>되살리기</Btn>}</li>)}</ul>
        </details>
      )}
      {tab === "tasks" && <What>정해 둔 시간이나 조건이 되면 윈도가 알아서 실행하는 일입니다(업데이트 확인 등). 악성코드가 몰래 숨어드는 곳이기도 합니다.</What>}
      {tab === "tasks" && <ul className="rows">{(s.tasks ?? []).map((x) => <li key={x.name} className="log-row"><span style={{ minWidth: 0 }}><b>{x.name}</b> <span className="faint" style={{ fontSize: 12 }}>{ko(x.state)}</span><Explain name={x.name} /><div className="sub mono" style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{x.exec}</div></span></li>)}</ul>}
      {tab === "services" && <What>화면 없이 뒤에서 계속 도는 프로그램 중 마이크로소프트가 아닌 회사 것만 모았습니다. 백신·드라이버·원격 접속 도구 등이 여기에 있습니다.</What>}
      {tab === "services" && <ul className="rows">{(s.services ?? []).map((x) => <li key={x.name} className="log-row"><span style={{ minWidth: 0 }}><b>{x.display || x.name}</b> <span className="faint" style={{ fontSize: 12 }}>{ko(x.state)} · {ko(x.mode)}</span><Explain name={x.display || x.name} /><div className="sub mono" style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{x.path}</div></span></li>)}</ul>}
      {tab === "wifi" && <WifiTab remote={remote} />}
      {s.at && tab !== "wifi" && <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>마지막 확인 {fmtDate(s.at)} · 30분마다 자동</p>}
    </>
  );
}

