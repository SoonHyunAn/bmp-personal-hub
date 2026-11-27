import { useEffect, useState } from "react";
import { UrgentBox } from "./MailMore";
import { useMe } from "../me";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Check, Pencil, Play, Trash2 } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { api, fmtDate, isRootDevice, setActAs, useActAs, type WhoAmI } from "../api";
import { SortableList } from "../components/Sortable";
import { applyAppearance, loadDeviceHidden, orderNav, saveDeviceHidden, type Appearance, type ThemeStyle } from "../Shell";
import { Btn, ErrorNote, Loading, SignButton, useAsk, useConfirm, useErrorToast, useToast } from "../ui";

type Settings = {
  appearance: Appearance;
  collectors: { name: string; label: string; intervalMin: number; paused: boolean; lastRun: string | null; lastOk: string | null; lastError: string | null; running: boolean }[];
};
type Account = { id: number; name: string; address: string; color: string | null; imap_host: string; last_sync: string | null; last_error: string | null; sync_enabled: number };
type Preset = { imap: [string, number, boolean]; smtp: [string, number, boolean]; help: string };

const THEMES: { id: ThemeStyle; label: string; desc: string; accent: string }[] = [
  { id: "basic", label: "기본", desc: "옅은 선·둥근 모서리, 깔끔하게", accent: "#FFCC00" },
  { id: "pastel", label: "파스텔", desc: "크림 바탕, 말랑한 카드와 큰 모서리", accent: "#FF9E7A" },
  { id: "pop", label: "팝", desc: "굵은 테두리와 튀어나온 그림자", accent: "#5CC8FF" },
  { id: "paper", label: "종이 노트", desc: "줄 노트 바탕, 손글씨 느낌 글꼴", accent: "#8DBF5A" },
];
const ACCENTS = [
  ["#FFCC00", "안내판 노랑"], ["#00A6D6", "하늘"], ["#2EA44F", "초록"], ["#FF6A13", "주황"], ["#E6E6E6", "회색"], ["#C8102E", "빨강"],
] as const;
const PRESET_NAME: Record<string, string> = { gmail: "Gmail", naver: "네이버", daum: "다음", outlook: "Outlook", custom: "직접 입력" };

/** 구글 캘린더 연결 — 내 구글 클라우드 프로젝트의 데스크톱 앱 OAuth 클라이언트를 넣고 로그인(캘린더 읽기 전용). */
function GoogleConnect() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["google", "status"], queryFn: () => api.get<{ configured: boolean; accounts: string[]; clientId: string | null; redirectUri: string }>("/api/google/status") });
  const [json, setJson] = useState("");
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const saveConf = async () => {
    try {
      const r = await api.send<{ dropped?: number }>("PUT", "/api/google/config", json.trim() ? { json } : { clientId: id, clientSecret: secret });
      setJson(""); setId(""); setSecret("");
      toast({ text: r.dropped ? `저장했습니다. 다른 앱으로 바뀌어 연결된 계정 ${r.dropped}개를 다시 연결해야 합니다` : "저장했습니다. 연결된 계정은 그대로입니다" });
      qc.invalidateQueries({ queryKey: ["google"] });
    } catch (e) { onError(e); }
  };
  const login = async () => { try { window.location.href = (await api.get<{ url: string }>("/api/google/auth")).url; } catch (e) { onError(e); } };
  const disconnect = async (email: string) => { try { await api.send("POST", "/api/google/disconnect", { email }); qc.invalidateQueries({ queryKey: ["google"] }); } catch (e) { onError(e); } };
  return (
    <section className="panel stack" id="google">
      <h2>구글 캘린더</h2>
      <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>지메일 계정의 구글 캘린더 일정을 BMP 캘린더에 함께 보여 줍니다(읽기 전용). 메일 계정과 같은 구글 계정을 연결하고, 캘린더 화면에서 그 계정을 켜세요.</p>
      {data?.accounts.length ? (
        <>
          <ul className="rows">{data.accounts.map((a) => (
            <li key={a} className="row" style={{ justifyContent: "space-between", gap: 8 }}><b>{a}</b><Btn small variant="ghost" onClick={() => void disconnect(a)}>연결 끊기</Btn></li>
          ))}</ul>
          <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>계정 추가는 PC 에서만 됩니다(구글이 PC 주소로 돌아옴).</p>
          <div className="row"><Btn variant="ghost" onClick={login}>계정 추가</Btn></div>
        </>
      ) : (
        <>
          <p>처음 한 번만 하면 됩니다(약 5~10분, 무료). 구글 정책상 로그인 키는 본인 계정에서 직접 만들어야 합니다.</p>
          <ol className="steps">
            <li><a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer noopener">구글 클라우드 콘솔</a>에서 새 프로젝트를 만듭니다(이름은 4글자 이상 — 예: <b>BMPs</b>).</li>
            <li><a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noreferrer noopener">Google Calendar API</a> 화면에서 <b>사용</b>을 누릅니다.</li>
            <li><a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer noopener">Google 인증 플랫폼(OAuth 동의 화면)</a>에서 시작하기 → 앱 이름 BMPs, 대상 <b>외부</b>로 만들고, <b>대상 → 테스트 사용자</b>에 내 지메일 주소를 추가합니다.</li>
            <li><a href="https://console.cloud.google.com/auth/clients/create" target="_blank" rel="noreferrer noopener">클라이언트 만들기</a>에서 애플리케이션 유형 <b>데스크톱 앱</b>을 고르고 만든 뒤, <b>JSON 다운로드</b>를 누릅니다.</li>
            <li>받은 JSON 파일 내용을 아래 칸에 통째로 붙여 넣고 저장 → <b>구글로 로그인</b>. "확인되지 않은 앱" 경고가 나오면 고급 → 계속을 누르면 됩니다(본인만 쓰는 앱).</li>
          </ol>
          <label className="field"><span>클라이언트 JSON <small>client_secret_….json 내용</small></span><textarea rows={3} className="mono" value={json} onChange={(e) => setJson(e.target.value)} placeholder='{"installed":{"client_id":"….apps.googleusercontent.com","client_secret":"…"}}' /></label>
          <details><summary className="faint">JSON 대신 직접 넣기</summary>
            <div className="grid2" style={{ marginTop: 8 }}>
              <label className="field"><span>클라이언트 ID</span><input className="mono" value={id} onChange={(e) => setId(e.target.value)} /></label>
              <label className="field"><span>클라이언트 보안 비밀번호</span><input type="password" autoComplete="off" className="mono" value={secret} onChange={(e) => setSecret(e.target.value)} /></label>
            </div>
          </details>
          <div className="row">
            <Btn onClick={() => void saveConf()} disabled={!json.trim() && !(id && secret)}>저장</Btn>
            <Btn variant="primary" onClick={() => void login()} disabled={!data?.configured}>구글로 로그인</Btn>
            {data?.configured && <span className="faint" style={{ fontSize: 12 }}>저장된 클라이언트: {data.clientId?.slice(0, 18)}…</span>}
          </div>
        </>
      )}
    </section>
  );
}

function MailAccounts() {
  const ask = useAsk();
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const confirm = useConfirm();
  const { data: accounts } = useQuery({ queryKey: ["mail", "accounts"], queryFn: () => api.get<Account[]>("/api/mail/accounts") });
  const { data: presets } = useQuery({ queryKey: ["mail", "presets"], queryFn: () => api.get<Record<string, Preset>>("/api/mail/presets") });
  const [preset, setPreset] = useState("gmail");
  const [f, setF] = useState({ name: "", address: "", password: "", imapHost: "", imapPort: 993, imapSecure: true, smtpHost: "", smtpPort: 465, smtpSecure: true, color: "#FFCC00" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const p = presets?.[preset];
    if (p) setF((x) => ({ ...x, imapHost: p.imap[0], imapPort: p.imap[1], imapSecure: p.imap[2], smtpHost: p.smtp[0], smtpPort: p.smtp[1], smtpSecure: p.smtp[2] }));
  }, [preset, presets]);
  const add = async () => {
    setBusy(true);
    try {
      await api.send("POST", "/api/mail/accounts", { ...f, name: f.name || f.address });
      toast({ text: "계정을 연결했습니다. 메일을 받아 오는 중입니다" });
      setF((x) => ({ ...x, name: "", address: "", password: "" }));
      qc.invalidateQueries({ queryKey: ["mail"] });
    } catch (e) { onError(e); } finally { setBusy(false); }
  };
  return (
    <section className="panel" id="mail">
      <h2>메일 계정</h2>
      <p>IMAP/SMTP 로 연결합니다. 비밀번호는 이 PC 안에만 암호화해 저장합니다.</p>
      {!!accounts?.length && (
        <div className="table-wrap" style={{ marginBottom: 16 }}>
          <table className="tbl">
            <thead><tr><th>계정</th><th>서버</th><th>마지막 동기화</th><th>상태</th><th /></tr></thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td style={{ maxWidth: "none" }}>
                    <input type="color" value={a.color ?? "#FFCC00"} aria-label={`${a.address} 색`} title="계정 색" style={{ width: 22, height: 22, padding: 0, border: 0, verticalAlign: "middle", marginRight: 6, background: "none" }}
                      onChange={async (e) => { try { await api.send("PUT", `/api/mail/accounts/${a.id}`, { color: e.target.value }); qc.invalidateQueries({ queryKey: ["mail"] }); } catch (er) { onError(er); } }} />
                    <b>{a.name}</b> <span className="muted">{a.address}</span>
                  </td>
                  <td className="muted">{a.imap_host}</td>
                  <td>{a.last_sync ? fmtDate(a.last_sync) : "아직"}</td>
                  <td title={a.last_error ?? ""}>{a.last_error ? <span className="chip chip-danger">실패</span> : <span className="chip">정상</span>}</td>
                  <td style={{ maxWidth: "none" }}>
                    <Btn small variant="ghost" icon={Pencil} aria-label={`${a.address} 이름 바꾸기`} title="이름 바꾸기" onClick={async () => {
                      const name = await ask({ title: "메일 계정 이름 바꾸기", label: `${a.address} 에 보일 이름`, initial: a.name, confirmLabel: "바꾸기" });
                      if (!name || name === a.name) return;
                      try { await api.send("PUT", `/api/mail/accounts/${a.id}`, { name }); qc.invalidateQueries({ queryKey: ["mail"] }); toast({ text: `'${name}'(으)로 바꿨습니다` }); } catch (er) { onError(er); }
                    }} />
                    <Btn small variant="ghost" icon={Trash2} aria-label={`${a.address} 연결 해제`} onClick={async () => {
                      if (!(await confirm({ title: `${a.address} 연결을 끊을까요?`, body: "이 앱에 받아 둔 목록만 지워집니다. 메일 서버의 메일은 그대로입니다.", confirmLabel: "연결 끊기", danger: true }))) return;
                      await api.send("DELETE", `/api/mail/accounts/${a.id}`);
                      qc.invalidateQueries({ queryKey: ["mail"] });
                    }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className="row">
          {Object.keys(PRESET_NAME).map((k) => <Btn key={k} small variant={preset === k ? "primary" : "plain"} onClick={() => setPreset(k)}>{PRESET_NAME[k]}</Btn>)}
        </div>
        {presets?.[preset] && <p className="muted" style={{ fontSize: 13 }}>앱 비밀번호 만드는 곳: {presets[preset].help}</p>}
        <div className="grid2">
          <label className="field"><span>메일 주소</span><input type="email" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} required autoComplete="off" /></label>
          <label className="field"><span>앱 비밀번호</span><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required autoComplete="new-password" /></label>
          <label className="field"><span>표시 이름 <small>(선택)</small></span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="예: 회사 메일" /></label>
          <label className="field"><span>구분 색</span><input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} style={{ height: "var(--row)", width: 64, padding: 2, border: "1px solid var(--frame)" }} /></label>
        </div>
        {preset === "custom" && (
          <div className="grid2">
            <label className="field"><span>IMAP 서버</span><input value={f.imapHost} onChange={(e) => setF({ ...f, imapHost: e.target.value })} required /></label>
            <label className="field"><span>IMAP 포트</span><input type="number" value={f.imapPort} onChange={(e) => setF({ ...f, imapPort: Number(e.target.value) })} /></label>
            <label className="field"><span>SMTP 서버</span><input value={f.smtpHost} onChange={(e) => setF({ ...f, smtpHost: e.target.value })} required /></label>
            <label className="field"><span>SMTP 포트</span><input type="number" value={f.smtpPort} onChange={(e) => setF({ ...f, smtpPort: Number(e.target.value), smtpSecure: Number(e.target.value) === 465 })} /></label>
          </div>
        )}
        <div><SignButton type="submit" disabled={busy}>{busy ? "로그인 확인 중" : "계정 연결"}</SignButton></div>
      </form>
    </section>
  );
}

function Safety() {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["readOnly"], queryFn: () => api.get<{ mail: boolean }>("/api/settings/read-only") });
  if (!data) return null;
  const set = async (b: object) => { try { await api.send("PUT", "/api/settings/read-only", b); qc.invalidateQueries({ queryKey: ["readOnly"] }); } catch (e) { onError(e); } };
  return (
    <section className="panel stack" id="safety">
      <h2>안전</h2>
      <p>켜 두면 보기만 됩니다. 처음 연결했을 때나 자동 필터를 시험할 때 쓰세요.</p>
      <label className="check"><input type="checkbox" checked={data.mail} onChange={(e) => void set({ mail: e.target.checked })} /> 메일 읽기 전용 — 옮기기·삭제·보내기·자동 필터 실행을 막습니다</label>
    </section>
  );
}

// ───────── 외부 접속(휴대폰) — Tailscale
type RemoteSt = { host: string; logins: string[]; remote: boolean; you: string | null; serving: boolean };
/** 휴대폰(로그인)마다 볼 메일 계정 — PC 또는 주인 휴대폰에서만 정한다(서버가 막음) */
type Scopes = { accounts: { id: number; name: string; address: string }[]; logins: { login: string; owner: boolean; name: string; auto: boolean; mailAccounts: number[] | null }[] };
function MailScopes() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const { data, error } = useQuery({ queryKey: ["mail-scopes"], queryFn: () => api.get<Scopes>("/api/me/mail-scopes"), retry: false });
  if (error || !data || !data.logins.length) return null;
  const put = async (login: string, mailAccounts: number[] | null | "auto") => {
    try { await api.send("PUT", "/api/me/mail-scope", { login, mailAccounts }); qc.invalidateQueries({ queryKey: ["mail-scopes"] }); toast({ text: "저장했습니다" }); } catch (e) { onError(e); }
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <b>휴대폰별 메일 계정</b>
      <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>휴대폰(Tailscale 계정)마다 기본으로 볼 메일 계정입니다. 막는 게 아니라 '보기 선택'이라 휴대폰 메일 화면 왼쪽에서 언제든 바꿀 수 있습니다. 자동이면 로그인 주소와 같은 메일 계정(각자 것)을 보여 주고, 주인은 다른 사람 주소 계정만 빼고 전부 봅니다. PC 는 모든 메일을 봅니다.</p>
      <div className="table-wrap"><table className="tbl">
        <thead><tr><th>휴대폰 계정</th><th>볼 메일</th></tr></thead>
        <tbody>{data.logins.map((l) => {
          const all = false;
          const sel = new Set(l.mailAccounts ?? data.accounts.map((a) => a.id));
          return (
            <tr key={l.login}>
              <td><b>{l.name || l.login}</b>{l.name && <div className="faint" style={{ fontSize: 12 }}>{l.login}</div>}{l.owner && <span className="chip" style={{ marginLeft: 4 }}>주인</span>}</td>
              <td>
                <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
                  <label className="check"><input type="checkbox" checked={l.auto} onChange={(e) => void put(l.login, e.target.checked ? "auto" : [...sel])} /> 자동(각자 것)</label>
                  {data.accounts.map((a) => (
                    <label key={a.id} className="check" title={a.address}><input type="checkbox" disabled={all} checked={sel.has(a.id)} onChange={(e) => { const n = new Set(sel); e.target.checked ? n.add(a.id) : n.delete(a.id); void put(l.login, n.size === data.accounts.length ? null : [...n]); }} /> {a.name} <small className="faint">{a.address}</small></label>
                  ))}
                  {!data.accounts.length && <span className="faint">연결된 메일 계정이 없습니다.</span>}
                </div>
                {!sel.size && <div className="faint" style={{ fontSize: 12 }}>지금은 기본으로 보이는 메일이 없습니다(휴대폰에서 골라 볼 수 있음).</div>}
              </td>
            </tr>
          );
        })}</tbody>
      </table></div>
    </div>
  );
}

function RemoteAccess() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["remote"], queryFn: () => api.get<RemoteSt>("/api/remote") });
  const [logins, setLogins] = useState<string | null>(null);
  const [host, setHost] = useState<string | null>(null);
  if (!data) return null;
  const url = data.host ? `https://${data.host}` : "";
  return (
    <section className="panel stack" id="remote">
      <h2>외부 접속(휴대폰)</h2>
      <p>Tailscale 로 연결된 기기(아이폰·갤럭시)에서만 아래 주소로 BMP 를 엽니다. 인터넷에 공개되지 않고, 허용한 Tailscale 계정만 들어옵니다. 원격에서는 PC 설정을 바꾸는 일 일부(읽기 전용 잠금·사진 폴더·구글 연결 등)를 막아 둡니다. 허용한 계정끼리는 이 BMP 의 데이터를 함께 씁니다.</p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <b>주소</b>{url ? <a className="mono" href={url} target="_blank" rel="noreferrer noopener">{url}</a> : <span className="faint">아직 없음</span>}
        <span className={`chip${data.serving ? " chip-ok" : " chip-danger"}`}>{data.serving ? "연결됨" : "꺼짐"}</span>
        {data.remote && <span className="chip">지금 원격으로 보는 중 · {data.you}</span>}
      </div>
      <label className="field"><span>주소 <small>Tailscale 기기 주소(…ts.net) — 비어 있으면 휴대폰 접속이 막힙니다</small></span>
        <span className="row" style={{ gap: 6 }}>
          <input value={host ?? data.host} onChange={(e) => setHost(e.target.value)} disabled={data.remote} placeholder="desktop-xxxx.tailxxxx.ts.net" className="mono" style={{ flex: 1 }} />
          <Btn disabled={data.remote || host === null} onClick={async () => { try { await api.send("PUT", "/api/remote", { host: host ?? "" }); setHost(null); toast({ text: "저장했습니다" }); qc.invalidateQueries({ queryKey: ["remote"] }); } catch (e) { onError(e); } }}>저장</Btn>
        </span>
      </label>
      <label className="field"><span>허용 계정 <small>Tailscale 로그인 이메일 — 쉼표로 여러 개(가족 계정도 여기에)</small></span>
        <span className="row" style={{ gap: 6 }}>
          <input value={logins ?? data.logins.join(", ")} onChange={(e) => setLogins(e.target.value)} disabled={data.remote} style={{ flex: 1 }} />
          <Btn disabled={data.remote || logins === null} onClick={async () => { try { await api.send("PUT", "/api/remote", { logins: (logins ?? "").split(/[,\s]+/).filter(Boolean) }); setLogins(null); toast({ text: "저장했습니다" }); qc.invalidateQueries({ queryKey: ["remote"] }); } catch (e) { onError(e); } }}>저장</Btn>
        </span>
      </label>
      <DevicePeople logins={data.logins} readOnly={data.remote} />
      <MailScopes />
      <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>휴대폰: Tailscale 앱 설치 → 같은 Tailnet 계정으로 로그인(다른 계정이면 관리 화면 Users 에서 초대) → 앱에서 연결 켜기 → 위 주소를 브라우저로 열고 '홈 화면에 추가'.</p>
    </section>
  );
}

// ───────── 메뉴 순서·숨김
function NavSettings() {
  const qc = useQueryClient();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["nav-layout"], queryFn: () => api.get<{ order: string[]; hidden: string[] }>("/api/settings/nav") });
  const [dev, setDev] = useState(loadDeviceHidden);
  if (!data) return null;
  const items = orderNav({ order: data.order, hidden: [] });
  const save = async (order: string[], hidden: string[]) => { try { await api.send("PUT", "/api/settings/nav", { order, hidden }); qc.invalidateQueries({ queryKey: ["nav-layout"] }); } catch (e) { onError(e); } };
  const toggleDev = (to: string) => { const n = dev.includes(to) ? dev.filter((x) => x !== to) : [...dev, to]; setDev(n); saveDeviceHidden(n); };
  return (
    <section className="panel" id="nav">
      <h2>메뉴 순서·숨김</h2>
      <p>⋮⋮ 를 잡고 끌어서 순서를 바꾸고, 체크를 끄면 숨깁니다. 숨긴 메뉴의 알림은 홈에 나오지 않습니다. <span className="faint">'이 기기만'은 지금 보는 기기(휴대폰·PC)에서만 숨깁니다.</span></p>
      <SortableList className="nav-set" items={items} keyOf={(n) => n.to} onChange={(next) => void save(next.map((x) => x.to), data.hidden)} render={(n, handle) => {
        const fixed = n.to === "/" || n.to === "/settings";
        const hidden = data.hidden.includes(n.to);
        const devOff = dev.includes(n.to);
        return (
          <div className={`nav-set-row${hidden || devOff ? " off" : ""}`}>
            {handle}
            <label className="check nav-set-name"><input type="checkbox" disabled={fixed} checked={!hidden} onChange={(e) => void save(items.map((x) => x.to), e.target.checked ? data.hidden.filter((x) => x !== n.to) : [...data.hidden, n.to])} /> {n.label}</label>
            {!fixed && !hidden && <button type="button" className={`chip chip-btn${devOff ? " on" : ""}`} style={{ fontSize: 11.5 }} onClick={() => toggleDev(n.to)} title="이 기기에서만 숨기기">{devOff ? "이 기기에서 숨김" : "이 기기만 숨기기"}</button>}
          </div>
        );
      }} />
      {(data.order.length > 0 || data.hidden.length > 0 || dev.length > 0) && <Btn small variant="ghost" onClick={() => { void save([], []); setDev([]); saveDeviceHidden([]); }} title="순서·숨김은 모든 기기(가족 폰 포함)에 함께 적용됩니다">처음 순서로(모든 기기)</Btn>}
    </section>
  );
}

/** 휴대폰 계정: 이 폰 화면(메뉴·홈·브리핑·알림) 다시 고르기 */
function MyScreen() {
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  if (!me.data?.login) return null;
  return (
    <section className="panel row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
      <div><b>이 폰 화면{me.data.profile?.name ? ` · ${me.data.profile.name}` : ""}</b><div className="faint" style={{ fontSize: 13 }}>{me.data.login} 계정 — 메뉴·아래 탭·홈 칸·브리핑·알림을 이 계정에만 적용합니다(PC 는 그대로).</div></div>
      <Btn variant="primary" onClick={async () => { await api.send("POST", "/api/me/reset"); await qc.invalidateQueries({ queryKey: ["me"] }); nav("/welcome"); }}>화면 다시 고르기</Btn>
    </section>
  );
}

/** 기기별 사람 — 기기마다 누구로 볼지(가족 노트북 = 그 사람 등). 루트(이 PC)는 자유 전환 */
type DevRow = { id: string; name: string; dns: string; os: string; login: string | null; self: boolean; online: boolean; person: string | null };
function DevicePeople({ logins, readOnly }: { logins: string[]; readOnly: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const { data } = useQuery({ queryKey: ["remote-devices"], queryFn: () => api.get<DevRow[]>("/api/remote/devices") });
  if (!data?.length) return null;
  const set = async (id: string, login: string) => { try { await api.send("PUT", "/api/remote/devices", { id, login: login || null }); qc.invalidateQueries({ queryKey: ["remote-devices"] }); toast({ text: "기기의 사람을 바꿨습니다" }); } catch (e) { onError(e); } };
  return (
    <div className="stack" style={{ gap: 6 }}>
      <b>기기별 사람</b>
      <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>Tailscale 로 들어오는 기기마다 누구로 볼지 정합니다. 정하지 않으면 그 기기의 Tailscale 로그인대로. 이 PC(BMP 가 도는 루트 기기)는 두 사람을 자유롭게 바꿉니다.</p>
      <ul className="rows">{data.map((d) => (
        <li key={d.id} className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", padding: "6px 2px" }}>
          <span style={{ minWidth: 0 }}><b>{d.name}</b> <span className="faint" style={{ fontSize: 12 }}>{d.os} · 로그인 {d.login ?? "?"}{d.online ? "" : " · 꺼짐"}</span></span>
          {d.self ? <span className="chip chip-ok">루트 · 자유 전환</span> : (
            <select value={d.person ?? ""} disabled={readOnly} onChange={(e) => void set(d.id, e.target.value)} aria-label={`${d.name} 사람`} style={{ height: 30 }}>
              <option value="">로그인대로{d.login ? ` (${d.login})` : ""}</option>
              {logins.map((l) => <option key={l} value={l.toLowerCase()}>{l}</option>)}
            </select>
          )}
        </li>
      ))}</ul>
    </div>
  );
}

/** 시험용: 이 PC 화면을 다른 허용 계정 기준으로 보기(할 일·메일·프로필). 확인 없이 바로 바꾸고 알림만 */
function ActAsBar() {
  const toast = useToast();
  const as = useActAs();
  const { data } = useQuery({ queryKey: ["remote"], queryFn: () => api.get<RemoteSt>("/api/remote") });
  const who = useQuery({ queryKey: ["whoami"], queryFn: () => api.get<WhoAmI>("/api/remote/whoami") });
  if (!data || !isRootDevice(who.data) || data.logins.length < 2) return null;
  const owner = data.logins[0].toLowerCase();
  const cur = as || owner;
  const go = (login: string) => { setActAs(login === owner ? null : login); toast({ text: `${login} 기준으로 바꿨습니다` }); };
  return (
    <section className="actas-bar" aria-label="계정 전환(시험용)">
      <b>보는 계정</b>
      <span className="seg" role="group">
        {data.logins.map((l) => { const k = l.toLowerCase(); return <button key={k} type="button" className={cur === k ? "on" : ""} aria-pressed={cur === k} onClick={() => go(k)}>{k}{k === owner ? " (PC 기본)" : ""}</button>; })}
      </span>
      <span className="faint">이 PC(루트 기기)에서는 두 사람을 자유롭게 바꿔 봅니다 — 할 일·메일·프로필. 위쪽 띠에서도 바꿀 수 있습니다</span>
    </section>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = useErrorToast();
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ["settings"], queryFn: () => api.get<Settings>("/api/settings") });
  useEffect(() => {
    if (!data || !location.hash) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [data]);
  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorNote error={error} onRetry={() => refetch()} />;
  const reload = () => qc.invalidateQueries({ queryKey: ["settings"] });
  const setAppearance = async (b: Partial<Appearance>) => {
    applyAppearance({ ...data.appearance, ...b });
    try { await api.send("PUT", "/api/settings/appearance", b); reload(); } catch (e) { onError(e); }
  };
  return (
    <>
      <ActAsBar />
      <div className="page-head">
        <div><h1>설정</h1><p>모든 설정과 데이터는 이 PC 에만 저장됩니다.</p></div>
        <Link to="/settings/manual" className="btn btn-primary"><BookOpen size={16} aria-hidden /> <span>사용설명서</span></Link>
      </div>
      <MyScreen />
      <div className="settings">
        <section className="panel" id="appearance">
          <h2>모양</h2>
          <p>테마·강조색·밀도를 고릅니다. 바로 적용됩니다. 테마를 바꾸면 그 테마에 어울리는 강조색으로 맞춰지고, 아래에서 다시 바꿀 수 있습니다.</p>
          <div className="stack">
            <div className="swatches" role="group" aria-label="강조색">
              {ACCENTS.map(([c, name]) => (
                <button key={c} type="button" className="swatch" style={{ background: c }} aria-label={name} aria-pressed={data.appearance.accent.toUpperCase() === c} onClick={() => setAppearance({ accent: c })}>
                  {data.appearance.accent.toUpperCase() === c && <Check size={18} color={c === "#E6E6E6" || c === "#FFCC00" ? "#0b0b0b" : "#fff"} />}
                </button>
              ))}
              <label className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13 }}>직접 <input type="color" value={data.appearance.accent} onChange={(e) => setAppearance({ accent: e.target.value })} style={{ width: 40, height: 40, padding: 2, border: "1px solid var(--frame)" }} /></label>
            </div>
            <div className="theme-picks" role="radiogroup" aria-label="테마">
              {THEMES.map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={(data.appearance.style ?? "basic") === t.id} className={`theme-pick${(data.appearance.style ?? "basic") === t.id ? " on" : ""}`} data-preview={t.id}
                  onClick={() => setAppearance({ style: t.id, accent: t.accent })}>
                  <span className="theme-swatch" aria-hidden><i style={{ background: t.accent }} /><i /><i /></span>
                  <b>{t.label}</b>
                  <small>{t.desc}</small>
                </button>
              ))}
            </div>
            <div className="row">
              <span style={{ fontWeight: 600, width: 60 }}>밀도</span>
              <Btn small variant={data.appearance.density === "comfortable" ? "primary" : "plain"} onClick={() => setAppearance({ density: "comfortable" })}>여유 있게</Btn>
              <Btn small variant={data.appearance.density === "compact" ? "primary" : "plain"} onClick={() => setAppearance({ density: "compact" })}>촘촘하게</Btn>
            </div>
            <div className="row">
              <span style={{ fontWeight: 600, width: 60 }}>테마</span>
              {(["system", "light", "dark"] as const).map((t) => <Btn key={t} small variant={data.appearance.theme === t ? "primary" : "plain"} onClick={() => setAppearance({ theme: t })}>{t === "system" ? "Windows 설정 따름" : t === "light" ? "밝게" : "어둡게"}</Btn>)}
            </div>
            <div className="row">
              <span style={{ fontWeight: 600 }}>바탕화면 알림</span>
              {"Notification" in window && Notification.permission === "granted" ? <span className="chip">켜짐</span> : (
                <Btn small onClick={async () => { const r = await Notification.requestPermission(); toast({ text: r === "granted" ? "알림을 켰습니다" : "브라우저에서 알림을 허용하지 않았습니다", tone: r === "granted" ? "ok" : "error" }); }}>알림 허용</Btn>
              )}
            </div>
          </div>
        </section>
        <NavSettings />

        <Safety />

        <MailAccounts />

        <RemoteAccess />
        <section className="panel stack" id="urgent"><h2>급한 메일 기준 <small className="faint" style={{ fontSize: 13, fontWeight: 600 }}>사람마다 따로 — 지금 보는 사람 것</small></h2><UrgentBox /></section>

        <GoogleConnect />

        <section className="panel" id="collectors">
          <h2>자동 수집</h2>
          <p>정해진 간격으로 새로 읽어 옵니다. 실패해도 다른 수집은 계속됩니다.</p>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>항목</th><th className="num">간격(분)</th><th>마지막 실행</th><th>상태</th><th /></tr></thead>
              <tbody>
                {data.collectors.map((c) => (
                  <tr key={c.name}>
                    <td><b>{c.label}</b></td>
                    <td className="num"><input type="number" min={1} defaultValue={c.intervalMin} style={{ width: 70, height: 28 }} aria-label={`${c.label} 간격`} onBlur={async (e) => { await api.send("PUT", `/api/collectors/${c.name}`, { intervalMin: Number(e.target.value) }); reload(); }} /></td>
                    <td>{c.lastRun ? fmtDate(c.lastRun) : "아직"}</td>
                    <td title={c.lastError ?? ""}>{c.running ? <span className="chip chip-sign">실행 중</span> : c.paused ? <span className="chip">멈춤</span> : c.lastError ? <span className="chip chip-danger">실패</span> : <span className="chip">정상</span>}</td>
                    <td style={{ maxWidth: "none" }}>
                      <div className="row" style={{ flexWrap: "nowrap" }}>
                        <Btn small icon={Play} onClick={async () => { await api.send("PUT", `/api/collectors/${c.name}`, { runNow: true }); setTimeout(reload, 800); }}>지금</Btn>
                        <Btn small variant="ghost" onClick={async () => { await api.send("PUT", `/api/collectors/${c.name}`, { paused: !c.paused }); reload(); }}>{c.paused ? "다시 켜기" : "멈추기"}</Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.collectors.some((c) => c.lastError) && <p style={{ color: "var(--danger)", marginTop: 10, fontSize: 13 }}>{data.collectors.filter((c) => c.lastError).map((c) => `${c.label}: ${c.lastError}`).join(" · ")}</p>}
        </section>
      </div>
    </>
  );
}
