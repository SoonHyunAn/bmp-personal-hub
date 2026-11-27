import { useEffect, useState } from "react";
import { QueryClient } from "@tanstack/react-query";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

async function handle<T>(r: Response): Promise<T> {
  const text = await r.text();
  const body = text ? JSON.parse(text) : null;
  if (!r.ok) throw new ApiError(r.status, body?.error ?? `요청 실패 (${r.status})`, body?.code);
  return body as T;
}

/** 서버는 상태를 바꾸는 요청에 이 헤더를 요구한다(다른 사이트의 요청 차단). */
const CLIENT_BASE = { "x-bmp-client": "1" };
/** 시험용 계정 전환(설정 맨 위) — 이 브라우저에 저장, 모든 요청에 실어 보낸다(서버는 PC 접속일 때만 인정) */
export const ACT_AS_KEY = "bmp-act-as";
export const actAs = () => { try { return localStorage.getItem(ACT_AS_KEY) || ""; } catch { return ""; } };
/** 전환: 저장 → 모든 데이터 다시 불러오기 → 화면(띠·버튼)에 알림 */
export function setActAs(login: string | null) {
  try { if (login) localStorage.setItem(ACT_AS_KEY, login); else localStorage.removeItem(ACT_AS_KEY); } catch { /* 저장 안 되면 전환 안 됨 */ }
  window.dispatchEvent(new Event("bmp-act-as"));
  void queryClient.resetQueries();
}
/** 이 브라우저가 루트 기기(BMP 가 도는 PC)인가 — 로컬 접속이거나 ts.net 으로 연 그 PC 자신 */
export type WhoAmI = { remote: boolean; ip: string | null; tailscaleLogin: string | null; device: { id: string; name: string; self: boolean } | null; mapped: string | null };
export const isRootDevice = (w?: WhoAmI) => !!w && (!w.remote || !!w.device?.self);
/** 전환 상태를 구독(바뀌면 다시 그림) */
export function useActAs() {
  const [v, setV] = useState(actAs);
  useEffect(() => { const on = () => setV(actAs()); window.addEventListener("bmp-act-as", on); return () => window.removeEventListener("bmp-act-as", on); }, []);
  return v;
}
const withAs = (h: Record<string, string>) => { const a = actAs(); return a ? { ...h, "x-bmp-as": a } : h; };
const CLIENT_H = () => withAs(CLIENT_BASE);

/** 진행 중인 요청 수 — 화면 오른쪽 아래 '처리 중' 표시(BusyIndicator)가 구독한다. 저장(send·form)과 읽기(get)를 따로 센다 */
export const busy = { send: 0, get: 0, subs: new Set<() => void>() };
const bump = (k: "send" | "get", d: number) => { busy[k] += d; busy.subs.forEach((f) => f()); };
function track<T>(k: "send" | "get", p: Promise<T>) { bump(k, 1); return p.finally(() => bump(k, -1)); }

export const api = {
  get: <T>(url: string) => track("get", fetch(url, { headers: withAs({}) }).then((r) => handle<T>(r))),
  send: <T>(method: string, url: string, body?: unknown) =>
    track("send", fetch(url, { method, headers: body === undefined ? CLIENT_H() : { ...CLIENT_H(), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => handle<T>(r))),
  form: <T>(url: string, form: FormData) => track("send", fetch(url, { method: "POST", headers: CLIENT_H(), body: form }).then((r) => handle<T>(r))),
};

export const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, retry: 1, refetchOnWindowFocus: true } },
});

export type SyncProgress = { accountId: number; account: string; folder: string; phase: "connect" | "list" | "preview" | "done" | "error"; done: number; total: number; fresh: number; error?: string; at: string };

/** 서버 이벤트(SSE)를 받아 관련 화면 데이터를 새로 고친다. */
export function connectEvents() {
  let es: EventSource | null = null;
  let retry: number | undefined;
  let actT: number | undefined;
  const open = () => {
    es = new EventSource("/api/events");
    es.onmessage = (m) => {
      const e = JSON.parse(m.data);
      if (e.type === "notification") queryClient.invalidateQueries({ queryKey: ["notifications"] });
      // 메일 정리처럼 activity 가 몰려 오면 1.5초 동안 묶어 한 번만 다시 받는다
      if (e.type === "activity") { window.clearTimeout(actT); actT = window.setTimeout(() => { for (const k of ["dashboard"]) queryClient.invalidateQueries({ queryKey: [k] }); }, 1500); }
      if (e.type === "mail") { queryClient.invalidateQueries({ queryKey: ["mail"] }); queryClient.invalidateQueries({ queryKey: ["dashboard"] }); queryClient.invalidateQueries({ queryKey: ["briefing"] }); }
      if (e.type === "mail-sync") {
        const p = e.progress as SyncProgress;
        queryClient.setQueryData<SyncProgress[]>(["mailSync"], (old = []) => [...old.filter((x) => x.accountId !== p.accountId), p]);
        if (p.phase === "done" || p.phase === "error") queryClient.invalidateQueries({ queryKey: ["mail"] });
      }
    };
    es.onerror = () => {
      es?.close();
      retry = window.setTimeout(open, 3000);
    };
  };
  open();
  return () => { es?.close(); window.clearTimeout(retry); window.clearTimeout(actT); };
}

// ───────── 형식 도우미
const pad = (n: number) => String(n).padStart(2, "0");
export function fmtTime(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fmtDate(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return fmtTime(iso);
  if (d.getFullYear() === today.getFullYear()) return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}
export function fmtSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
/** "[2026-11-15 03:20] [DECISION] 내용" → 시각 문자열 */
export const logStamp = (s: string | null) => s?.replace(/^\[|\]$/g, "") ?? "";
