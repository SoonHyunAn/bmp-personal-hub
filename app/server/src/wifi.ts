/**
 * PC 지킴이 · 와이파이 분석(2026-11-26) — 읽기·측정만 한다(네트워크 설정은 바꾸지 않음).
 *  - netsh wlan show interfaces / networks mode=bssid / drivers — 한국어·영어 Windows 둘 다 파싱
 *    와이파이 비밀번호(키 내용)는 읽지 않는다: `key=clear` 를 쓰는 명령은 이 파일에 두지 않는다
 *  - 핑(게이트웨이·1.1.1.1 각 10회), DNS 응답 시간
 *  - 속도 측정: speed.cloudflare.com 내려받기 25MB · 올리기 5MB(0 으로 채운 더미만 보냄), 최근 20회 저장
 *  - 개선 방안: 규칙 기반, 측정값을 근거로 '왜'·'어떻게'
 * SSID·BSSID 는 화면에 보여 주기만 하고 저장하지 않는다.
 */
import { execFile } from "node:child_process";
import { Resolver } from "node:dns/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { db, now } from "./db.js";
import { HttpError } from "./fsguard.js";

db.exec(`CREATE TABLE IF NOT EXISTS pc_wifi_speed (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, down REAL, up REAL, kind TEXT, band TEXT, channel INTEGER, signal INTEGER, rx REAL)`);

export type Iface = { name: string; connected: boolean; ssid: string | null; bssid: string | null; band: string | null; channel: number | null; radio: string | null; auth: string | null; rx: number | null; tx: number | null; signal: number | null; rssi: number | null };
export type Net = { ssid: string; bssid: string; signal: number | null; radio: string | null; band: string | null; channel: number | null; util: number | null };
export type Ping = { host: string; sent: number; got: number; loss: number; avg: number | null; max: number | null; jitter: number | null };
export type Congestion = { same: number; near: number; level: "낮음" | "보통" | "높음"; best: number | null; util: number | null; channels: { ch: number; n: number; mine: boolean }[] };
export type Speed = { id: number; at: string; down: number | null; up: number | null; kind: string | null; band: string | null; channel: number | null; signal: number | null; rx: number | null };
export type Tip = { level: "높음" | "보통" | "낮음"; title: string; why: string; how: string };

// ───────── 파서(순수)
/** 콘솔 출력 바이트 → 문자열. netsh 는 UTF-8, ping 은 cp949 로 나오는 PC 가 있어 둘 다 받는다 */
export function decode(b: Buffer) {
  const u = b.toString("utf8");
  return u.includes("�") ? new TextDecoder("euc-kr").decode(b) : u;
}
const kv = (line: string) => { const m = /^\s*([^:]+?)\s*:\s*(.*?)\s*$/.exec(line); return m ? [m[1], m[2]] as const : null; };
const num = (s: string | undefined) => { const m = /-?\d+(\.\d+)?/.exec(s ?? ""); return m ? Number(m[0]) : null; };
/** "802.11 ax" → "802.11ax" */
const radio = (s: string) => s.replace(/\s+/g, "") || null;
/** 대역 표기를 "2.4GHz"·"5GHz"·"6GHz" 로. 표기가 없는 옛 Windows 는 채널로 추정 */
const band = (s: string | undefined, ch: number | null) => {
  const m = /(2\.4|5|6)\s*GHz/i.exec(s ?? "");
  if (m) return `${m[1]}GHz`;
  return ch == null ? null : ch <= 14 ? "2.4GHz" : "5GHz";
};

export function parseInterfaces(text: string): Iface[] {
  const out: Iface[] = [];
  let cur: Record<string, string> | null = null;
  const flush = () => {
    if (!cur) return;
    const ch = num(cur.channel);
    out.push({
      name: cur.name ?? "", connected: /^(connected|연결됨)$/i.test(cur.state ?? ""),
      ssid: cur.ssid || null, bssid: cur.bssid || null, band: band(cur.band, ch), channel: ch,
      radio: cur.radio ? radio(cur.radio) : null, auth: cur.auth || null,
      rx: num(cur.rx), tx: num(cur.tx), signal: num(cur.signal), rssi: num(cur.rssi),
    });
  };
  for (const line of text.split(/\r?\n/)) {
    const p = kv(line); if (!p) continue;
    const [k, v] = p;
    let key: string | null = null;
    if (/^(name|이름)$/i.test(k)) { flush(); cur = {}; key = "name"; }
    else if (/^(state|상태)$/i.test(k)) key = "state";
    else if (/^SSID$/i.test(k)) key = "ssid";
    else if (/^(AP )?BSSID$/i.test(k)) key = "bssid";
    else if (/^(band|밴드|대역)$/i.test(k)) key = "band";
    else if (/^(channel|채널)$/i.test(k)) key = "channel";
    else if (/^(radio type|송수신 장치 종류|무선 송수신 장치 유형|라디오 유형)$/i.test(k)) key = "radio";
    else if (/^(authentication|인증)$/i.test(k)) key = "auth";
    else if (/^(receive rate|수신 속도)/i.test(k)) key = "rx";
    else if (/^(transmit rate|전송 속도|송신 속도)/i.test(k)) key = "tx";
    else if (/^(signal|신호)$/i.test(k)) key = "signal";
    else if (/^rssi$/i.test(k)) key = "rssi";
    if (key && cur) cur[key] = v;
  }
  flush();
  return out;
}

export function parseNetworks(text: string): Net[] {
  const out: Net[] = [];
  let ssid = "", cur: Net | null = null;
  for (const line of text.split(/\r?\n/)) {
    const p = kv(line); if (!p) continue;
    const [k, v] = p;
    if (/^SSID \d+$/i.test(k)) { ssid = v; continue; }
    if (/^BSSID \d+$/i.test(k)) { cur = { ssid, bssid: v, signal: null, radio: null, band: null, channel: null, util: null }; out.push(cur); continue; }
    if (!cur) continue;
    if (/^(signal|신호)$/i.test(k)) cur.signal = num(v);
    else if (/^(radio type|무선 송수신 장치 유형|송수신 장치 종류|라디오 유형)$/i.test(k)) cur.radio = radio(v);
    else if (/^(band|밴드|대역)$/i.test(k)) cur.band = v;
    else if (/^(channel|채널)$/i.test(k)) cur.channel = num(v);
    else if (/^(channel utilization|채널 사용률)$/i.test(k)) cur.util = num(/\((\d+)\s*%\)/.exec(v)?.[1]);
  }
  for (const n of out) n.band = band(n.band ?? undefined, n.channel);
  return out;
}

/** 드라이버가 지원하는 무선 방식 목록 */
export function parseRadios(text: string): string[] {
  const line = text.split(/\r?\n/).find((l) => /(radio types supported|지원되는 (주파수 형식|무선 유형|라디오 유형))/i.test(l)) ?? "";
  return [...(kv(line)?.[1] ?? "").matchAll(/802\.11\s*([a-z]+)/gi)].map((m) => `802.11${m[1].toLowerCase()}`);
}

/** ping 출력 — 응답 줄은 언어와 상관없이 'TTL=' 이 들어 있다 */
export function parsePing(host: string, text: string, sent = 10): Ping {
  const t = text.split(/\r?\n/).filter((l) => /TTL=/i.test(l)).map((l) => /[=<]\s*(\d+)\s*ms/i.exec(l)).filter(Boolean).map((m) => Number(m![1]));
  const got = t.length;
  const avg = got ? Math.round(t.reduce((a, b) => a + b, 0) / got) : null;
  const jitter = got > 1 ? Math.round(t.slice(1).reduce((a, x, i) => a + Math.abs(x - t[i]), 0) / (got - 1)) : got ? 0 : null;
  return { host, sent, got, loss: Math.round(((sent - Math.min(got, sent)) / sent) * 100), avg, max: got ? Math.max(...t) : null, jitter };
}

/** 내 채널과 겹치는 주변 공유기 수. 2.4GHz 는 ±4 채널까지 전파가 겹치고, 5GHz 는 같은 채널·바로 옆(±4) 묶음만 본다 */
export function congestion(me: Iface, nets: Net[]): Congestion | null {
  if (me.channel == null) return null;
  const others = nets.filter((n) => n.channel != null && n.band === me.band && n.bssid.toLowerCase() !== (me.bssid ?? "").toLowerCase());
  const same = others.filter((n) => n.channel === me.channel).length;
  const near = others.filter((n) => n.channel !== me.channel && Math.abs(n.channel! - me.channel!) <= 4).length;
  const score = same + near * 0.5;
  const pool = me.band === "2.4GHz" ? [1, 6, 11] : me.band === "5GHz" ? [36, 40, 44, 48, 149, 153, 157, 161] : [];
  // 신호가 셀수록 더 방해된다 — 채널마다 겹치는 공유기의 신호 합이 가장 작은 곳
  const load = (c: number) => others.filter((n) => me.band === "2.4GHz" ? Math.abs(n.channel! - c) <= 4 : n.channel === c).reduce((a, n) => a + (n.signal ?? 50), 0);
  const best = pool.length ? pool.reduce((b, c) => (load(c) < load(b) ? c : b)) : null;
  const counts = new Map<number, number>();
  for (const n of others) counts.set(n.channel!, (counts.get(n.channel!) ?? 0) + 1);
  counts.set(me.channel, counts.get(me.channel) ?? 0);
  const mine = nets.find((n) => n.bssid.toLowerCase() === (me.bssid ?? "").toLowerCase());
  return {
    same, near, level: score >= 4 ? "높음" : score >= 2 ? "보통" : "낮음", best: best === me.channel ? null : best, util: mine?.util ?? null,
    channels: [...counts].sort((a, b) => a[0] - b[0]).map(([ch, n]) => ({ ch, n, mine: ch === me.channel })),
  };
}

const NEW_RADIO = /802\.11(ac|ax|be)$/;
export type AdviseIn = { wifi: Iface | null; nets: Net[]; radios: string[]; cong: Congestion | null; gw: Ping | null; net: Ping | null; dns: number | null; speed: Speed | null };
/** 규칙 기반 개선 방안 — 급한 순 */
export function advise({ wifi, nets, radios, cong, gw, net, dns, speed }: AdviseIn): Tip[] {
  const tips: Tip[] = [];
  if (wifi) {
    if (wifi.signal != null && wifi.signal < 50) tips.push({ level: "높음", title: "신호가 약합니다", why: `신호 ${wifi.signal}%${wifi.rssi != null ? ` (${wifi.rssi}dBm)` : ""} — 50% 아래면 속도가 크게 떨어지고 자주 끊깁니다.`, how: "공유기와 PC 사이를 가깝게 하거나, 벽·철문·어항 같은 장애물을 피해 공유기를 높고 트인 곳에 두세요. 멀면 메쉬(중계기)를 다는 것도 방법입니다." });
    if (wifi.band === "2.4GHz") {
      const same5 = nets.some((n) => n.band !== "2.4GHz" && !!wifi.ssid && n.ssid.replace(/[-_ ]?5G(Hz)?$/i, "") === wifi.ssid.replace(/[-_ ]?2\.?4G(Hz)?$/i, ""));
      const card5 = radios.some((r) => /802\.11(a|ac|ax|be)$/.test(r));
      const ap = nets.find((n) => n.bssid.toLowerCase() === (wifi.bssid ?? "").toLowerCase());
      if (card5 && (same5 || NEW_RADIO.test(ap?.radio ?? ""))) tips.push({ level: same5 ? "높음" : "보통", title: "5GHz 와이파이로 바꿔 보세요", why: `지금 2.4GHz 에 붙어 있습니다. ${same5 ? "같은 공유기의 5GHz 와이파이가 보입니다." : `공유기가 ${ap?.radio} 를 지원해 5GHz 도 있을 가능성이 큽니다.`} 이 PC 랜카드도 5GHz 를 지원합니다.`, how: same5 ? "와이파이 목록에서 이름 끝에 5G 가 붙은 것을 골라 연결하세요. 5GHz 는 빠르고 덜 붐비지만 벽을 잘 못 넘으니 같은 방·옆방에서 쓰세요." : "와이파이 목록에서 이름 끝에 5G 가 붙은 것을 찾아 보세요. 없으면 공유기 관리 화면에서 5GHz 를 켜거나 이름을 따로 나눌 수 있습니다." });
    }
    if (cong && cong.level !== "낮음") tips.push({ level: cong.level === "높음" ? "높음" : "보통", title: "주변 와이파이와 채널이 겹칩니다", why: `같은 채널 ${cong.same}개, 겹치는 옆 채널 ${cong.near}개${cong.util != null ? ` · 공유기가 알린 채널 사용률 ${cong.util}%` : ""} — 겹치면 서로 순서를 기다려 느려집니다.`, how: `공유기 관리 화면(보통 브라우저에서 게이트웨이 주소)에서 무선 채널을 ${cong.best != null ? `${cong.best}번으로` : "덜 붐비는 곳으로"} 바꾸세요. '자동'으로 두면 공유기가 다시 고르기도 합니다.` });
    if (wifi.radio && !NEW_RADIO.test(wifi.radio)) {
      const ap = nets.find((n) => n.bssid.toLowerCase() === (wifi.bssid ?? "").toLowerCase());
      const oldCard = !radios.some((r) => NEW_RADIO.test(r));
      const oldAp = !!ap?.radio && !NEW_RADIO.test(ap.radio);
      if (oldCard || oldAp) tips.push({ level: "보통", title: `${oldCard ? "랜카드" : "공유기"}가 오래된 방식입니다`, why: `지금 ${wifi.radio} 로 연결됐습니다 — 와이파이 4 세대(2009년) 방식이라 최신(와이파이 6·7)보다 몇 배 느립니다.`, how: oldCard ? "USB 와이파이 6 랜카드(2~3만 원대)를 꽂으면 바로 좋아집니다." : "와이파이 6(802.11ax) 공유기로 바꾸는 걸 고려하세요. 통신사 공유기라면 통신사에 교체를 요청할 수 있습니다." });
    }
  }
  if (gw && gw.got > 0 && gw.loss > 0) tips.push({ level: "높음", title: "공유기까지 가는 신호가 중간에 사라집니다", why: `공유기 핑 ${gw.sent}번 중 ${gw.sent - gw.got}번 응답 없음(손실 ${gw.loss}%).`, how: "와이파이 구간이 불안정합니다. 공유기를 가까이 두거나 5GHz 로 바꾸고, 그래도 계속되면 공유기를 껐다 켜세요." });
  else if (net && net.got > 0 && net.loss > 0) tips.push({ level: "보통", title: "인터넷 쪽에서 신호가 사라집니다", why: `공유기까지는 괜찮지만 외부(1.1.1.1) 핑 손실 ${net.loss}%.`, how: "집 안이 아니라 인터넷 회선 문제일 수 있습니다. 공유기와 모뎀을 껐다 켜고, 계속되면 통신사에 회선 점검을 요청하세요." });
  if (gw?.jitter != null && (gw.jitter >= 15 || (gw.max ?? 0) >= 100)) tips.push({ level: "보통", title: "응답 시간이 들쭉날쭉합니다", why: `공유기까지 흔들림 ${gw.jitter}ms · 최대 ${gw.max}ms — 평소엔 몇 ms 여야 합니다. 화상 회의·게임이 끊기는 원인입니다.`, how: "다른 기기가 큰 파일을 받거나 영상을 보는지 확인하세요. 2.4GHz 는 전자레인지·블루투스와도 부딪힙니다. 넓은 집이면 메쉬 와이파이가 도움이 됩니다." });
  if (wifi?.rx != null && speed?.down != null && (speed.rx ?? wifi.rx) >= 100 && speed.down < (speed.rx ?? wifi.rx) * 0.35) tips.push({ level: "보통", title: "와이파이는 빠른데 인터넷이 느립니다", why: `와이파이 연결 속도 ${speed.rx ?? wifi.rx}Mbps 인데 실제 내려받기 ${speed.down}Mbps — 보통 연결 속도의 절반 정도는 나와야 합니다.`, how: "인터넷 요금제 속도(100M·500M·1G)를 확인하세요. 요금제보다 낮으면 공유기·모뎀을 껐다 켜고, 공유기가 오래됐으면 교체를, 계속되면 통신사 속도 점검을 요청하세요." });
  if (dns != null && dns >= 100) tips.push({ level: "낮음", title: "주소 찾기(DNS)가 느립니다", why: `사이트 주소를 찾는 데 ${dns}ms 걸립니다 — 보통 50ms 아래입니다. 사이트가 처음 열릴 때 멈칫합니다.`, how: "설정 > 네트워크 및 인터넷 > 와이파이 > 하드웨어 속성 > DNS 서버 할당 '편집'에서 수동으로 1.1.1.1 과 8.8.8.8 을 넣으세요." });
  const rank = { 높음: 0, 보통: 1, 낮음: 2 };
  return tips.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ───────── 측정
function run(cmd: string, args: string[], timeout = 30_000) {
  return new Promise<string>((ok) => execFile(cmd, args, { windowsHide: true, timeout, encoding: "buffer", maxBuffer: 4 * 1024 * 1024 }, (_e, out) => ok(decode(Buffer.from(out ?? "")))));
}
/** 기본 게이트웨이(메트릭이 가장 낮은 0.0.0.0 경로) */
export function parseGateway(text: string) {
  const r = [...text.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+\S+\s+(\d+)/gm)].sort((a, b) => Number(a[2]) - Number(b[2]));
  return r[0]?.[1] ?? null;
}
const ping = async (host: string) => parsePing(host, await run("ping", ["-n", "10", "-w", "1000", host]));
async function dnsTime() {
  const r = new Resolver({ timeout: 3000, tries: 1 });
  const t: number[] = [];
  for (const h of ["naver.com", "google.com", "github.com"]) { const s = performance.now(); try { await r.resolve4(h); t.push(performance.now() - s); } catch { /* 실패는 뺀다 */ } }
  return t.length ? Math.round(t.sort((a, b) => a - b)[Math.floor(t.length / 2)]) : null;
}
const lastSpeed = () => (db.prepare("SELECT * FROM pc_wifi_speed ORDER BY id DESC LIMIT 1").get() as Speed | undefined) ?? null;

async function analyzeOnce() {
  const [ifs, nets, drv, route] = await Promise.all([run("netsh", ["wlan", "show", "interfaces"]), run("netsh", ["wlan", "show", "networks", "mode=bssid"]), run("netsh", ["wlan", "show", "drivers"]), run("route", ["print", "-4", "0.0.0.0"])]);
  const wifi = parseInterfaces(ifs).find((i) => i.connected) ?? null;
  const gateway = parseGateway(route);
  const kind = wifi ? "wifi" : gateway ? "wired" : "none";
  const list = wifi ? parseNetworks(nets) : [];
  const radios = parseRadios(drv);
  const [gw, net, dns] = await Promise.all([gateway ? ping(gateway) : null, ping("1.1.1.1"), dnsTime()]);
  const cong = wifi ? congestion(wifi, list) : null;
  const speed = lastSpeed();
  return {
    at: now(), kind, label: kind === "wired" ? "유선 연결" : kind === "none" ? "연결 없음" : "와이파이", wifi, radios, gateway, gw, net, dns, cong,
    nearby: list.length, speeds: db.prepare("SELECT * FROM pc_wifi_speed ORDER BY id DESC LIMIT 20").all() as Speed[],
    tips: advise({ wifi, nets: list, radios, cong, gw, net, dns, speed }),
  };
}
let analyzing: ReturnType<typeof analyzeOnce> | null = null;
export function analyzeWifi() {
  analyzing ??= analyzeOnce().finally(() => { analyzing = null; });
  return analyzing;
}

const UA = { "user-agent": "BMP-pcguard/1.0" };
/** 내려받기 25MB · 올리기 5MB(0 으로 채운 더미) — Mbps */
async function measureSpeed() {
  const down = await (async () => {
    const r = await fetch("https://speed.cloudflare.com/__down?bytes=25000000", { headers: UA, signal: AbortSignal.timeout(90_000) });
    if (!r.ok || !r.body) throw new HttpError(502, `내려받기 측정 실패(${r.status})`);
    const s = performance.now(); let n = 0;
    for await (const c of r.body) n += (c as Uint8Array).byteLength;
    return Math.round(((n * 8) / ((performance.now() - s) / 1000) / 1e6) * 10) / 10;
  })();
  const up = await (async () => {
    const body = new Uint8Array(5_000_000);
    const s = performance.now();
    const r = await fetch("https://speed.cloudflare.com/__up", { method: "POST", headers: { ...UA, "content-type": "application/octet-stream" }, body, signal: AbortSignal.timeout(90_000) });
    await r.arrayBuffer();
    if (!r.ok) return null;
    return Math.round(((body.byteLength * 8) / ((performance.now() - s) / 1000) / 1e6) * 10) / 10;
  })();
  return { down, up };
}
let speeding = false;
export async function speedTest() {
  if (speeding) throw new HttpError(409, "이미 속도를 재는 중입니다.");
  speeding = true;
  try {
    const ifs = parseInterfaces(await run("netsh", ["wlan", "show", "interfaces"]));
    const w = ifs.find((i) => i.connected) ?? null;
    const { down, up } = await measureSpeed().catch((e) => { throw e instanceof HttpError ? e : new HttpError(502, `속도 측정 실패: ${String((e as Error).message).slice(0, 120)}`); });
    db.prepare("INSERT INTO pc_wifi_speed (at, down, up, kind, band, channel, signal, rx) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(now(), down, up, w ? "wifi" : "wired", w?.band ?? null, w?.channel ?? null, w?.signal ?? null, w?.rx ?? null);
    db.prepare("DELETE FROM pc_wifi_speed WHERE id NOT IN (SELECT id FROM pc_wifi_speed ORDER BY id DESC LIMIT 20)").run();
    return lastSpeed()!;
  } finally { speeding = false; }
}

export function registerWifi(app: FastifyInstance, pcOnly: (req: FastifyRequest) => void) {
  app.get("/api/pc/wifi", async () => ({ ...(await analyzeWifi()), speeding }));
  app.post("/api/pc/wifi/speed", async (req) => { pcOnly(req); return speedTest(); });
}
