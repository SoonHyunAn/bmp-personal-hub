/** 지금 접속한 계정(휴대폰 Tailscale 로그인)과 그 계정의 화면 설정. PC 는 login 이 null */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export type Slot = { id: string; col: "top" | "left" | "right"; hidden?: boolean };
export type Profile = { name: string; menus: string[] | null; tabs: string[] | null; home: Slot[] | null; brief: string[] | null; alerts: string[] | null; onboarded: boolean; updated: string | null };
export type Me = { remote: boolean; terminal?: boolean; login: string | null; profile: Profile | null; needsSetup: boolean };

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => api.get<Me>("/api/me"), staleTime: 300_000 });
}
export function useSaveProfile() {
  const qc = useQueryClient();
  return async (b: Partial<Profile> & { done?: boolean }) => {
    const p = await api.send<Profile>("PUT", "/api/me/profile", b);
    qc.setQueryData<Me>(["me"], (m) => (m ? { ...m, profile: p, needsSetup: !p.onboarded } : m));
    return p;
  };
}

/** 주인이 아닌 계정이 쓰는 브리핑 항목 — 나머지는 끄고 설정에서도 숨김(서버 OTHER_BRIEF 와 같게) */
export const OTHER_BRIEF = ["events", "todos", "urgent"];
/** 지금 보는 사람이 주인이 아닌가(다른 계정 폰, 또는 PC 에서 다른 계정으로 전환) */
export function useIsOther() {
  const me = useMe();
  const rem = useQuery({ queryKey: ["remote"], queryFn: () => api.get<{ logins: string[] }>("/api/remote"), staleTime: 300_000 });
  const owner = rem.data?.logins[0]?.toLowerCase();
  return !!me.data?.login && !!owner && me.data.login !== owner;
}
/** 위쪽 알림 띠 종류 · 브리핑 항목(설정 창·안내용) */
export const ALERT_KINDS: [string, string][] = [["error", "연결·수집 실패"], ["mail", "안 읽은 메일"]];
export const BRIEF_ITEMS: [string, string][] = [["events", "오늘 일정"], ["todos", "할 일"], ["urgent", "급한 메일"], ["bills", "청구 급증"], ["watches", "감시 알림"], ["failures", "수집 실패"]];
