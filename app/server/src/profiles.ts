/**
 * 계정별 화면 설정 — 휴대폰(Tailscale 로그인)마다 메뉴·아래 탭·홈 칸·브리핑 항목·위쪽 알림을 따로 둔다.
 * PC(로그인 머리글 없음)는 지금까지의 전역 설정을 그대로 쓴다.
 * 처음 들어온 계정(또는 '다시 고르기')은 onboarded=false → 화면이 /welcome 으로 보낸다.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { db, getSetting, now, setSetting } from "./db.js";
import { HttpError } from "./fsguard.js";
import { deviceOf, devicePeople, isRemote, remoteConf, terminalAllowed } from "./remote.js";

type Slot = { id: string; col: "top" | "left" | "right"; hidden?: boolean };
export type Profile = { mailAccounts?: number[] | null; name: string; menus: string[] | null; tabs: string[] | null; home: Slot[] | null; brief: string[] | null; alerts: string[] | null; onboarded: boolean; updated: string | null };
const all = () => getSetting<Record<string, Profile>>("profiles", {});
export const loginOf = (req: FastifyRequest) => {
  if (isRemote(req)) {
    const d = deviceOf(req);
    // 루트(이 PC)를 ts.net 주소로 열어도 자유 전환
    if (d?.self) { const as = asOf(req); if (as) return as; }
    // 기기에 사람을 정해 두었으면 그 사람(예: 가족 노트북이 내 Tailscale 계정으로 로그인돼 있어도 그 가족)
    const mapped = d ? devicePeople()[d.id] : undefined;
    if (mapped && remoteConf().logins.some((x) => x.toLowerCase() === mapped)) return mapped;
    return String(req.headers["tailscale-user-login"] ?? "").toLowerCase() || null;
  }
  return asOf(req);
};
/** 전환 표시(x-bmp-as) — 허용 계정 중 주인이 아닌 사람만 */
const asOf = (req: FastifyRequest) => {
  // 계정 전환(설정 맨 위·위쪽 띠) — 루트 기기에서만 인정. 다른 기기(폰·노트북)에서 보낸 값은 위에서 무시됨
  const as = String(req.headers["x-bmp-as"] ?? "").toLowerCase();
  return as && as !== ownerLogin() && remoteConf().logins.some((x) => x.toLowerCase() === as) ? as : null;
};
export const profileOf = (req: FastifyRequest): Profile | null => { const l = loginOf(req); return l ? all()[l] ?? null : null; };

/** 주인 로그인(허용 계정 첫 번째) — 로컬 PC 접속·자동 작업은 이 사람 것 */
export const ownerLogin = () => remoteConf().logins[0]?.toLowerCase() ?? "owner";
/** 이 요청의 사람: 원격이면 Tailscale 로그인, PC(로컬)면 주인 */
export const whoOf = (req: FastifyRequest) => loginOf(req) ?? ownerLogin();
/** 주인 = 허용 계정 첫 번째(사용자 본인) */
export const isOwner = (login: string | null) => !!login && remoteConf().logins[0]?.toLowerCase() === login;
/**
 * 이 휴대폰에서 기본으로 볼 메일 계정(막는 게 아니라 '보기 선택' — 서로 것을 골라 봐도 된다).
 * null = 전부. 직접 고른 게 있으면 그것, 없으면 주소가 이 로그인과 같은 계정(각자 것),
 * 주인은 '다른 허용 계정 주소와 같은 메일 계정'만 빼고 전부, 그 밖엔 없음([]).
 */
export function defaultMailAccounts(login: string): number[] | null {
  const accs = db.prepare("SELECT id, lower(address) AS address FROM mail_accounts ORDER BY id").all() as { id: number; address: string }[];
  const mine = accs.filter((a) => a.address === login).map((a) => a.id);
  if (mine.length && !isOwner(login)) return mine;
  if (!isOwner(login)) return [];
  const others = remoteConf().logins.map((x) => x.toLowerCase()).filter((x) => x !== login);
  // 다른 사람 로그인 주소의 계정 + 다른 사람이 '내 것'으로 고른 계정은 기본에서 뺀다
  const takenByOthers = new Set(others.flatMap((o) => all()[o]?.mailAccounts ?? []));
  const rest = accs.filter((a) => !others.includes(a.address) && !takenByOthers.has(a.id)).map((a) => a.id);
  return rest.length === accs.length ? null : rest;
}
/** 요청 없이(자동 작업 등) 그 사람의 메일 범위 */
export function mailScopeFor(login: string): number[] | null {
  const p = all()[login];
  if (p?.mailAccounts !== undefined) return p.mailAccounts ?? null;
  return defaultMailAccounts(login);
}
export const profileFor = (login: string): Profile | null => all()[login] ?? null;
export function mailScope(req: FastifyRequest): number[] | null {
  // PC(로컬 접속)는 주인 기준 — 다른 사람 메일 계정은 기본으로 빼고 본다(2026-11-18 이원화)
  const login = loginOf(req) ?? ownerLogin();
  const p = all()[login];
  if (p?.mailAccounts !== undefined) return p.mailAccounts ?? null;
  return defaultMailAccounts(login);
}
export const scopeSql = (scope: number[] | null, col: string) => (scope === null ? "1=1" : scope.length ? `${col} IN (${scope.map((n) => Number(n) | 0).join(",")})` : "0=1");

const strs = (v: unknown, max: number) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length <= 80))].slice(0, max) : null);

export function registerProfiles(app: FastifyInstance) {
  app.get("/api/me", async (req) => {
    const login = loginOf(req);
    const p = login ? all()[login] ?? null : null;
    // 볼 메일 고르기는 PC 에서도(지금 보는 사람 기준 — PC 기본은 주인)
    const who = login ?? ownerLogin();
    const mail = { all: db.prepare("SELECT id, name, address FROM mail_accounts ORDER BY id").all(), selected: mailScope(req), auto: all()[who]?.mailAccounts === undefined };
    return { remote: isRemote(req), terminal: terminalAllowed(req), login, profile: p, needsSetup: !!login && !p?.onboarded, mail };
  });
  app.put<{ Body: Partial<Profile> & { done?: boolean } }>("/api/me/profile", async (req) => {
    let login = loginOf(req);
    if (!login) {
      // PC(주인)는 볼 메일 고르기만 주인 프로필에 저장 — 메뉴·홈은 기존 설정 화면 그대로
      const keys = Object.keys(req.body ?? {});
      if (!keys.length || keys.some((k) => k !== "mailAccounts")) throw new HttpError(400, "PC 에서는 기존 설정(설정 > 메뉴, 홈 꾸미기)을 그대로 씁니다.");
      login = ownerLogin();
    }
    const ps = all();
    const cur: Profile = ps[login] ?? { name: "", menus: null, tabs: null, home: null, brief: null, alerts: null, onboarded: false, updated: null };
    const b = req.body;
    if (typeof b.name === "string") cur.name = b.name.trim().slice(0, 20);
    if (b.menus !== undefined) cur.menus = b.menus === null ? null : strs(b.menus, 40);
    if (b.tabs !== undefined) cur.tabs = b.tabs === null ? null : strs(b.tabs, 4);
    if (b.brief !== undefined) cur.brief = b.brief === null ? null : strs(b.brief, 30);
    if (b.alerts !== undefined) cur.alerts = b.alerts === null ? null : strs(b.alerts, 20);
    if (b.home !== undefined) cur.home = Array.isArray(b.home) ? b.home.filter((s) => s && typeof s.id === "string" && ["top", "left", "right"].includes(s.col)).slice(0, 40).map((s) => ({ id: s.id.slice(0, 40), col: s.col, ...(s.hidden ? { hidden: true } : {}) })) : null;
    // 볼 메일은 각자 고른다(서로 것을 봐도 됨 — 사용자 지시 11-17). "auto" 는 자동(각자 것)으로 되돌림
    if (b.mailAccounts !== undefined) {
      if ((b.mailAccounts as unknown) === "auto") delete cur.mailAccounts;
      else cur.mailAccounts = b.mailAccounts === null ? null : (Array.isArray(b.mailAccounts) ? b.mailAccounts.map(Number).filter(Number.isInteger).slice(0, 20) : null);
    }
    if (b.done) cur.onboarded = true;
    cur.updated = now();
    ps[login] = cur;
    setSetting("profiles", ps);
    return cur;
  });
  /** PC(또는 주인)에서: 휴대폰 계정마다 볼 메일 계정 정하기 */
  app.get("/api/me/mail-scopes", async (req) => {
    if (loginOf(req) && !isOwner(loginOf(req))) throw new HttpError(403, "PC 또는 주인 계정에서만 볼 수 있습니다.");
    const ps = all();
    return {
      accounts: db.prepare("SELECT id, name, address FROM mail_accounts ORDER BY id").all(),
      logins: remoteConf().logins.map((l, i) => { const k = l.toLowerCase(); const p = ps[k]; return { login: l, owner: i === 0, name: p?.name ?? "", auto: p?.mailAccounts === undefined, mailAccounts: p?.mailAccounts !== undefined ? p.mailAccounts ?? null : defaultMailAccounts(k) }; }),
    };
  });
  app.put<{ Body: { login: string; mailAccounts: number[] | null | "auto" } }>("/api/me/mail-scope", async (req) => {
    if (loginOf(req) && !isOwner(loginOf(req))) throw new HttpError(403, "PC 또는 주인 계정에서만 바꿀 수 있습니다.");
    const login = String(req.body.login ?? "").toLowerCase();
    if (!remoteConf().logins.map((x) => x.toLowerCase()).includes(login)) throw new HttpError(400, "허용 계정 목록에 없는 로그인입니다.");
    const ps = all();
    const cur: Profile = ps[login] ?? { name: "", menus: null, tabs: null, home: null, brief: null, alerts: null, onboarded: false, updated: null };
    if (req.body.mailAccounts === "auto") delete cur.mailAccounts;
    else cur.mailAccounts = req.body.mailAccounts === null ? null : (Array.isArray(req.body.mailAccounts) ? req.body.mailAccounts.map(Number).filter(Number.isInteger).slice(0, 20) : []);
    ps[login] = cur; setSetting("profiles", ps);
    return { ok: true, mailAccounts: cur.mailAccounts ?? null };
  });

  // 메일 보기 범위는 '선택'이라 번호로 여는 것은 막지 않는다(서로 것 봐도 됨). 여러 계정에 걸치는 관리 화면만 주인 휴대폰·PC
  app.addHook("preHandler", async (req) => {
    const login = loginOf(req);
    if (!login || isOwner(login)) return;
    // 급한 메일 기준(/urgent)은 사람별이라 각자 정한다(2026-11-19) — 나머지 관리 화면만 주인
    const url = req.url.split("?")[0];
    if (/^\/api\/mail\/(rules|guard|log|teach|bills)/.test(url)) throw new HttpError(403, "메일 관리 기능은 PC 에서 씁니다.");
    // 메일 계정 해제·비밀번호(설정) 바꾸기도 주인만 — 이름·색 등 다른 PUT 은 아래 핸들러가 막지 않음
    if (/^\/api\/mail\/accounts\/\d+$/.test(url) && (req.method === "DELETE" || (req.method === "PUT" && (req.body as { password?: unknown } | undefined)?.password))) throw new HttpError(403, "메일 계정 삭제·비밀번호 변경은 주인만 할 수 있습니다.");
  });

  /** 다시 고르기 — 다음 화면부터 설정 창으로 */
  app.post("/api/me/reset", async (req) => {
    const login = loginOf(req);
    if (!login) throw new HttpError(400, "PC 에서는 쓰지 않습니다.");
    const ps = all();
    if (ps[login]) { ps[login].onboarded = false; setSetting("profiles", ps); }
    return { ok: true };
  });
}
