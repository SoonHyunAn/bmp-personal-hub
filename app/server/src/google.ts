/**
 * 구글 계정 연결 — 캘린더 읽기 전용(calsync.ts 가 씀).
 * - 로그인: 데스크톱 앱 OAuth + PKCE, 로그인 후 http://127.0.0.1:<포트>/api/google/oauth/callback 으로 돌아온다(루프백).
 *   클라이언트 ID·비밀값은 사용자가 자기 구글 클라우드 프로젝트에서 만들어 넣는다(데스크톱 앱 유형).
 * - 토큰은 기기 안에서 암호화해 저장(secrets.ts). 브라우저에는 토큰을 주지 않는다.
 */
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { config } from "./config.js";
import { getSetting, setSetting } from "./db.js";
import { decrypt, encrypt } from "./secrets.js";
import { activity } from "./events.js";
import { HttpError } from "./fsguard.js";

const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

type Conf = { clientId: string; secretEnc: string };
type Tok = { refreshEnc: string; access?: string; exp?: number; email?: string; client?: string };
const conf = () => getSetting<Conf | null>("googleConf", null);
const toks = () => getSetting<Tok[]>("googleToks", []);
const findTok = (email: string) => toks().find((t) => t.email?.toLowerCase() === email.toLowerCase()) ?? null;
const saveTok = (email: string | undefined, t: Tok | null) => {
  const l = toks().filter((x) => (x.email ?? "").toLowerCase() !== (email ?? "").toLowerCase());
  setSetting("googleToks", t ? [...l, t] : l);
};
const redirectUri = () => `http://127.0.0.1:${config.port}/api/google/oauth/callback`;
const qs = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "") as [string, string][]).toString();

/** 로그인 진행 중 값(state·PKCE)은 DB 에 둔다 — 서버를 다시 켜도 구글에서 돌아올 때 이어진다(15분 유효). */
type Pend = Record<string, { verifier: string; at: number }>;
const pendLoad = () => { const p = getSetting<Pend>("googleOauthPending", {}); for (const k of Object.keys(p)) if (Date.now() - p[k].at > 15 * 60_000) delete p[k]; return p; };
const pending = {
  set: (k: string, v: { verifier: string; at: number }) => { const p = pendLoad(); p[k] = v; setSetting("googleOauthPending", p); },
  get: (k: string) => pendLoad()[k],
  delete: (k: string) => { const p = pendLoad(); delete p[k]; setSetting("googleOauthPending", p); },
};

async function accessToken(email: string): Promise<string> {
  const c = conf(), t = findTok(email);
  if (!c || !t) throw new HttpError(412, "구글 계정이 연결돼 있지 않습니다. 설정 > 구글 캘린더에서 연결하세요.", "GOOGLE_OFF");
  if (t.access && t.exp && Date.now() < t.exp - 60_000) return decrypt(t.access);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: decrypt(c.secretEnc), refresh_token: decrypt(t.refreshEnc), grant_type: "refresh_token" }),
  }).catch(() => { throw new HttpError(503, "구글에 연결하지 못했습니다. 인터넷 연결을 확인하세요.", "NET"); });
  const b = (await r.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!r.ok || !b.access_token) {
    if (b.error === "invalid_grant") { saveTok(t.email, null); throw new HttpError(401, "구글 로그인이 만료됐습니다. 설정에서 다시 연결하세요.", "GOOGLE_OFF"); }
    throw new HttpError(502, `구글 토큰 갱신 실패 (${b.error ?? r.status})`, "GOOGLE");
  }
  saveTok(t.email, { ...t, access: encrypt(b.access_token), exp: Date.now() + (b.expires_in ?? 3600) * 1000 });
  return b.access_token;
}

/** 연결된 구글 계정(소문자 메일) */
export const googleAccounts = () => toks().map((t) => t.email?.toLowerCase()).filter(Boolean) as string[];
/** 정한 구글 계정으로 GET */
export async function googleGet<T = any>(email: string, url: string): Promise<T> {
  const at = await accessToken(email);
  let r: Response;
  try { r = await fetch(url, { headers: { authorization: `Bearer ${at}` } }); }
  catch { throw new HttpError(503, "구글에 연결하지 못했습니다.", "NET"); }
  const b = await r.json().catch(() => ({})) as any;
  if (!r.ok) {
    const msg = b?.error?.message ?? r.statusText;
    if (r.status === 403) throw new HttpError(403, `구글 권한이 없습니다: ${msg}`);
    throw new HttpError(502, `구글 오류 (${r.status}): ${msg}`, "GOOGLE");
  }
  return b as T;
}

export function registerGoogle(app: FastifyInstance) {
  app.get("/api/google/status", async () => {
    const c = conf();
    return { configured: !!c, accounts: googleAccounts(), clientId: c?.clientId ?? null, redirectUri: redirectUri() };
  });

  /** 클라이언트 ID·비밀값 저장. 구글 콘솔에서 받은 JSON 을 통째로 붙여 넣어도 된다. */
  app.put<{ Body: { clientId?: string; clientSecret?: string; json?: string } }>("/api/google/config", async (req) => {
    let { clientId, clientSecret } = req.body;
    if (req.body.json) {
      try { const j = JSON.parse(req.body.json); const x = j.installed ?? j.web ?? j; clientId = x.client_id; clientSecret = x.client_secret; }
      catch { throw new HttpError(400, "JSON 을 읽지 못했습니다. 구글 콘솔에서 받은 파일 내용을 그대로 붙여 넣어 주세요."); }
    }
    if (!clientId?.endsWith(".apps.googleusercontent.com") || !clientSecret) throw new HttpError(400, "클라이언트 ID(…apps.googleusercontent.com)와 비밀값이 필요합니다.");
    // 같은 앱(클라이언트 ID)이면 연결된 계정을 그대로 둔다. 다른 앱으로 바꾸면 그 앱으로 받은 연결만 남는다
    const cid = clientId.trim();
    const before = toks();
    const same = conf()?.clientId === cid;
    const keep = same ? before.map((t) => ({ ...t, client: t.client ?? cid })) : before.filter((t) => t.client === cid);
    setSetting("googleConf", { clientId: cid, secretEnc: encrypt(clientSecret.trim()) });
    setSetting("googleToks", keep);
    activity("settings", `구글 앱 설정 저장${same ? "(같은 앱 — 연결 유지)" : ` — 다른 앱이라 연결 ${before.length - keep.length}개 다시 해야 함`}`, "/settings#google");
    return { ok: true, dropped: before.length - keep.length };
  });

  app.get("/api/google/auth", async () => {
    const c = conf();
    if (!c) throw new HttpError(412, "먼저 클라이언트 ID·비밀값을 넣어 주세요.");
    const state = crypto.randomBytes(16).toString("hex");
    const verifier = crypto.randomBytes(48).toString("base64url");
    pending.set(state, { verifier, at: Date.now() });
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${qs({ client_id: c.clientId, redirect_uri: redirectUri(), response_type: "code", scope: `${SCOPE} openid email`, access_type: "offline", prompt: "consent select_account", state, code_challenge: challenge, code_challenge_method: "S256" })}` };
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/google/oauth/callback", async (req, reply) => {
    // msg 에는 바깥에서 온 값(?error=, 구글 오류 설명)이 들어가므로 반드시 이스케이프(반사형 XSS 방지)
    const escHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
    const page = (msg: string, ok: boolean) => reply.type("text/html; charset=utf-8").header("content-security-policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'").send(`<!doctype html><meta charset="utf-8"><title>BMP 구글 연결</title><body style="font-family:system-ui;padding:40px;max-width:520px;margin:auto"><h2>${ok ? "구글 계정을 연결했습니다" : "연결하지 못했습니다"}</h2><p>${escHtml(msg)}</p><p><a href="/settings#google">BMP 설정으로 가기</a></p>${ok ? '<script>setTimeout(()=>location.href="/settings#google",1200)</script>' : ""}</body>`);
    const p = req.query.state ? pending.get(req.query.state) : undefined;
    if (req.query.error) return page(`구글이 거절했습니다: ${req.query.error}`, false);
    if (!p || !req.query.code) return page("요청이 오래됐거나 잘못됐습니다. 설정에서 다시 눌러 주세요.", false);
    pending.delete(req.query.state!);
    const c = conf();
    if (!c) return page("구글 앱 설정이 없습니다. 설정에서 다시 넣어 주세요.", false);
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: req.query.code, client_id: c.clientId, client_secret: decrypt(c.secretEnc), redirect_uri: redirectUri(), grant_type: "authorization_code", code_verifier: p.verifier }),
    });
    const b = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string; error_description?: string };
    if (!r.ok || !b.refresh_token || !b.access_token) return page(`토큰을 받지 못했습니다: ${b.error_description ?? r.status}`, false);
    let email: string | undefined;
    try { email = JSON.parse(Buffer.from(String(b.id_token).split(".")[1], "base64url").toString()).email; } catch { /* 없어도 됨 */ }
    saveTok(email, { refreshEnc: encrypt(b.refresh_token), access: encrypt(b.access_token), exp: Date.now() + (b.expires_in ?? 3600) * 1000, email, client: c.clientId }); // 계정 추가(같은 계정이면 바꿈)
    activity("settings", `구글 계정 연결${email ? `: ${email}` : ""}`, "/settings#google");
    return page("이 창은 잠시 뒤 BMP 설정으로 넘어갑니다.", true);
  });

  /** 정한 계정 하나만 끊는다 */
  app.post<{ Body: { email: string } }>("/api/google/disconnect", async (req) => {
    const t = findTok(String(req.body?.email ?? ""));
    if (!t) throw new HttpError(404, "연결된 계정이 아닙니다.");
    await fetch(`https://oauth2.googleapis.com/revoke?${qs({ token: decrypt(t.refreshEnc) })}`, { method: "POST" }).catch(() => {});
    saveTok(t.email, null);
    return { ok: true };
  });
}
