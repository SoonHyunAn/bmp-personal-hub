/**
 * 외부 접속(휴대폰) — Tailscale serve 로만 연다. 서버는 그대로 127.0.0.1 에만 묶여 있고,
 * tailscale serve 가 https://<PC>.<tailnet>.ts.net 으로 받은 요청을 이 PC 안에서 넘겨준다(Tailnet 밖·인터넷에는 안 열림).
 * - 누구인지: serve 가 붙여 주는 Tailscale-User-Login 머리글(Tailnet 로그인 계정). 허용 목록에 있어야 들어온다.
 * - 원격에서는 PC 를 직접 건드리는 설정(읽기 전용 잠금·사진 폴더·외부 접속·구글 연결)을 막는다.
 */
import path from "node:path";
import { execFile } from "node:child_process";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { getSetting, setSetting } from "./db.js";
import { HttpError } from "./fsguard.js";

type Remote = { host: string; logins: string[] };

// ───────── 기기별 사람(2026-11-18): Tailscale 기기마다 누구로 볼지 정해 둔다. 루트(이 PC)는 자유 전환
type Dev = { id: string; name: string; dns: string; os: string; ips: string[]; login: string | null; self: boolean; online: boolean };
let devCache: { at: number; list: Dev[] } = { at: 0, list: [] };
async function refreshDevices() {
  try {
    const j = JSON.parse(await ts(["status", "--json"])) as { Self: Record<string, unknown>; Peer?: Record<string, Record<string, unknown>>; User?: Record<string, { LoginName?: string }> };
    const conv = (n: Record<string, unknown>, self: boolean): Dev => ({
      id: String(n.ID ?? n.PublicKey ?? n.HostName), name: String(n.HostName ?? ""), dns: String(n.DNSName ?? "").replace(/\.$/, ""), os: String(n.OS ?? ""),
      ips: (n.TailscaleIPs as string[] | undefined) ?? [], login: j.User?.[String(n.UserID)]?.LoginName?.toLowerCase() ?? null, self, online: self || !!n.Online,
    });
    devCache = { at: Date.now(), list: [conv(j.Self, true), ...Object.values(j.Peer ?? {}).map((p) => conv(p, false))] };
  } catch { /* tailscale 없음·꺼짐 — 지난 목록 그대로 */ }
  return devCache.list;
}
setInterval(() => void refreshDevices(), 60_000).unref();
void refreshDevices();
export const devicePeople = () => getSetting<Record<string, string>>("devicePeople", {});
/** 원격 요청이 온 기기 — serve 가 붙여 주는 X-Forwarded-For(Tailscale IP)로 찾는다 */
export function deviceOf(req: FastifyRequest): Dev | null {
  if (!isRemote(req)) return null;
  const ip = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
  if (!ip) return null;
  const d = devCache.list.find((x) => x.ips.includes(ip)) ?? null;
  if (!d && Date.now() - devCache.at > 10_000) void refreshDevices(); // 새 기기면 곧 다시 읽음
  return d;
}
export const remoteConf = () => getSetting<Remote>("remote", { host: "", logins: [] });

export const isRemote = (req: FastifyRequest) => {
  const host = (req.headers.host ?? "").toLowerCase();
  const r = remoteConf();
  return (!!r.host && host === r.host) || req.headers["tailscale-user-login"] !== undefined;
};

/** 원격에서 막는 요청 — [방법, 주소 앞부분] */
const W = /^(POST|PUT|PATCH|DELETE)$/;
const BLOCK: [RegExp, RegExp][] = [
  // 설정: 읽기 전용 잠금은 PC 앞에서만(메뉴·화면 꾸미기는 원격 허용)
  [W, /^\/api\/settings\/read-only(\/|$)/],
  [W, /^\/api\/(album\/(roots|pick)|remote|google)(\/|$)/],
];
/**
 * 주인 기기 판정(/api/me 의 terminal 값):
 * 이 PC(루트) 또는 주인(허용 계정 첫 번째)의 기기만. 기기에 사람을 정해 두었으면 그 사람 기준
 */
export function terminalAllowed(req: FastifyRequest): boolean {
  if (!isRemote(req)) return true;
  const owner = remoteConf().logins[0]?.toLowerCase();
  if (!owner) return false;
  const d = deviceOf(req);
  if (d?.self) return true;
  const mapped = d ? devicePeople()[d.id] : undefined;
  const person = mapped ?? String(req.headers["tailscale-user-login"] ?? "").toLowerCase();
  return person === owner;
}
/** 라우터가 보는 것과 같게: 퍼센트 디코딩 → 슬래시 겹침·./.. 정리. 이상한 인코딩은 거절 */
function routePath(raw: string): string | null {
  let p: string;
  try { p = decodeURIComponent(raw.split("?")[0]); } catch { return null; }
  if (/[\\\0]/.test(p)) return null;
  return path.posix.normalize(p.replace(/\/{2,}/g, "/"));
}

/** onRequest 에서 부른다 — 통과면 null, 막으면 [상태, 문구] */
export function remoteGate(req: FastifyRequest): [number, string] | null {
  if (!isRemote(req)) return null;
  const r = remoteConf();
  const login = String(req.headers["tailscale-user-login"] ?? "").toLowerCase();
  if (!login || !r.logins.map((x) => x.toLowerCase()).includes(login))
    return [403, `이 계정(${login || "알 수 없음"})은 BMP 원격 접속이 허용되지 않았습니다. PC 의 BMP 설정 > 외부 접속에서 추가하세요.`];
  // 디코딩·정리한 경로로 검사(%74erminals 같은 우회 차단, 리뷰 C1). 대소문자도 무시
  const url = routePath(req.url);
  if (!url) return [400, "주소가 올바르지 않습니다."];
  const lower = url.toLowerCase();
  if (BLOCK.some(([m, p]) => m.test(req.method) && p.test(lower))) return [403, "이 기능은 PC 앞에서만 쓸 수 있습니다(원격 접속에서는 막아 둠)."];
  return null;
}

const TS = "C:\\Program Files\\Tailscale\\tailscale.exe";
const ts = (args: string[]) => new Promise<string>((ok, no) => execFile(TS, args, { windowsHide: true, timeout: 30_000 }, (e, out, err) => (e ? no(new Error(String(err || out || e.message).slice(0, 400))) : ok(String(out)))));

export function registerRemote(app: FastifyInstance) {
  app.get("/api/remote", async (req) => {
    const r = remoteConf();
    const serve = await ts(["serve", "status"]).catch((e) => `확인 실패: ${(e as Error).message}`);
    return { ...r, remote: isRemote(req), you: req.headers["tailscale-user-login"] ?? null, serving: /https:\/\//.test(serve) && /127\.0\.0\.1:4800|localhost:4800/.test(serve), serve };
  });
  /** 이 요청이 어느 기기·누구로 보이는지(설정 화면 '이 기기') */
  app.get("/api/remote/whoami", async (req) => {
    const d = deviceOf(req);
    return { remote: isRemote(req), ip: String(req.headers["x-forwarded-for"] ?? "") || null, tailscaleLogin: req.headers["tailscale-user-login"] ?? null, device: d ? { id: d.id, name: d.name, self: d.self } : null, mapped: d ? devicePeople()[d.id] ?? null : null };
  });
  /** tailnet 기기 목록 + 기기마다 정한 사람 */
  app.get("/api/remote/devices", async () => {
    const list = Date.now() - devCache.at > 15_000 ? await refreshDevices() : devCache.list;
    const map = devicePeople();
    return list.map((d) => ({ ...d, person: map[d.id] ?? null }));
  });
  /** 기기의 사람 정하기(PC 앞에서만 — 원격 쓰기는 remoteGate 가 막음). login=null 이면 'Tailscale 로그인대로' */
  app.put<{ Body: { id: string; login: string | null } }>("/api/remote/devices", async (req) => {
    if (isRemote(req)) throw new HttpError(403, "PC 앞에서만 바꿀 수 있습니다.");
    const id = String(req.body.id ?? "");
    if (!devCache.list.some((d) => d.id === id)) throw new HttpError(404, "그 기기를 찾지 못했습니다.");
    const login = req.body.login ? String(req.body.login).toLowerCase() : null;
    if (login && !remoteConf().logins.some((x) => x.toLowerCase() === login)) throw new HttpError(400, "허용 계정이 아닙니다.");
    const map = { ...devicePeople() };
    if (login) map[id] = login; else delete map[id];
    setSetting("devicePeople", map);
    return map;
  });
  /** PC 앞에서만: 주소·허용 계정 저장 */
  app.put<{ Body: { host?: string; logins?: string[] } }>("/api/remote", async (req) => {
    if (isRemote(req)) throw new HttpError(403, "PC 앞에서만 바꿀 수 있습니다.");
    const cur = remoteConf();
    const host = req.body.host === undefined ? cur.host : String(req.body.host).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (host && !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host)) throw new HttpError(400, "Tailscale 주소(…ts.net) 형식이 아닙니다.");
    const logins = req.body.logins === undefined ? cur.logins : [...new Set(req.body.logins.map((x) => String(x).trim().toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+$/.test(x)))].slice(0, 10);
    setSetting("remote", { host, logins });
    return { host, logins };
  });
}
