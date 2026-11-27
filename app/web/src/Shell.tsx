import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMe } from "./me";
import { Link, NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, Bell, Home, Inbox, Newspaper, Settings as SettingsIcon, Sparkles, NotebookPen, Images, CalendarDays, Menu, X, ShieldCheck } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { api, connectEvents, fmtDate, isRootDevice, queryClient, setActAs, useActAs, type WhoAmI } from "./api";
import { Btn, Pict } from "./ui";
import { CommandPalette } from "./components/CommandPalette";
import { startColumnResize } from "./colresize";
import { ImageZoom } from "./components/ImageZoom";
import { BusyIndicator } from "./components/BusyIndicator";
import { PullRefresh } from "./components/PullRefresh";
import { DeepLink } from "./components/DeepLink";
import { UpdateCheck } from "./components/UpdateCheck";

export type Dashboard = {
  decisions: { kind: string; count: number; label: string; detail?: string; link: string }[];
  today: {
    unreadMail: number; mailAccounts: number; recentMail: { id: number; from_name: string | null; from_addr: string | null; subject: string; date: string; account_name: string; color: string | null }[];
  };
  board: { at: string; kind: string; text: string; link: string | null }[];
};
export type ThemeStyle = "basic" | "pastel" | "pop" | "paper";
export type Appearance = { accent: string; density: "comfortable" | "compact"; theme: "light" | "dark" | "system"; style?: ThemeStyle };
// ───────── 서버 이벤트(SSE) 구독 — 알림·메일 등 화면 데이터를 새로 고친다
function EventsProvider({ children }: { children: ReactNode }) {
  useEffect(() => connectEvents(), []);
  return <>{children}</>;
}

// ───────── 모양 설정 적용
const luminance = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  const dark = a.theme === "dark" || (a.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.density = a.density;
  root.dataset.style = a.style ?? "basic";
  try { localStorage.setItem("bmp-appearance", JSON.stringify(a)); } catch { /* 저장 못 해도 화면은 동작 */ }
  root.style.setProperty("--sign", a.accent);
  const ink = luminance(a.accent) > 0.36 ? "#0b0b0b" : "#ffffff";
  root.style.setProperty("--sign-ink", ink);
  root.style.setProperty("--sign-soft", `color-mix(in srgb, ${a.accent} 22%, ${dark ? "#1a1a1a" : "#ffffff"})`);
}

/** 합친 메뉴: 예전 주소는 그대로 열리고, 메뉴에서는 묶인 쪽이 켜진다(메모 → 캘린더·메모) */
export const NAV_ALIAS: Record<string, string> = { "/memo": "/calendar" };
export const navTo = (to: string) => NAV_ALIAS[to] ?? to;
/** 이 메뉴가 지금 주소에서 켜져야 하나(묶인 주소 포함) */
const navOn = (to: string, path: string, isActive: boolean) => isActive || Object.entries(NAV_ALIAS).some(([from, into]) => into === to && (path === from || path.startsWith(`${from}/`)));
export const NAV: { to: string; label: string; icon: LucideIcon; count?: (d: Dashboard) => number }[] = [
  { to: "/", label: "홈", icon: Home },
  { to: "/assistant", label: "비서", icon: Sparkles },
  { to: "/mail", label: "메일", icon: Inbox, count: (d) => d.today.unreadMail },
  { to: "/news", label: "뉴스", icon: Newspaper },
  { to: "/calendar", label: "캘린더·메모", icon: CalendarDays },
  { to: "/diary", label: "일기", icon: NotebookPen },
  { to: "/photos", label: "사진첩", icon: Images },
  { to: "/pc", label: "PC 지킴이", icon: ShieldCheck },
  { to: "/settings", label: "설정", icon: SettingsIcon },
];

const DECISION_ICON: Record<string, LucideIcon> = { error: AlertTriangle, mail: Inbox };

function DecisionBand({ d: d0, hidden, kinds }: { d: Dashboard | undefined; hidden: Set<string>; kinds?: string[] | null }) {
  // 숨긴 메뉴에 대한 알림, 이 계정이 끈 종류의 알림은 띄우지 않는다
  const d = d0 ? { ...d0, decisions: d0.decisions.filter((x) => !linkHidden(x.link, hidden) && (!kinds || kinds.includes(x.kind))) } : d0;
  if (!d) return <div className="decisions" />;
  if (!d.decisions.length)
    return (
      <div className="decisions">
        <div className="decisions-quiet">지금 정할 것이 없습니다.</div>
      </div>
    );
  return (
    <div className="decisions has-items" aria-label="지금 확인할 것">
      {d.decisions.map((x) => (
        <Link key={`${x.kind}-${x.count}-${x.label}`} to={x.link} className={`decision${x.kind === "error" ? " is-error" : ""}`}>
          <Pict icon={DECISION_ICON[x.kind] ?? ArrowUpRight} size={44} />
          <span className="decision-count">{x.count}</span>
          <span className="decision-text">
            <b>{x.label}</b>
            {x.detail && <span>{x.detail}</span>}
          </span>
        </Link>
      ))}
    </div>
  );
}

type Note = { id: number; kind: string; title: string; body: string | null; link: string | null; read: number; created_at: string };

function Notifications() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { data: raw } = useQuery({ queryKey: ["notifications"], queryFn: () => api.get<{ unread: number; items: Note[] }>("/api/notifications") });
  // 이 계정이 숨긴 메뉴에 걸린 알림은 안 보이게, 개수도 그만큼 빼기
  const hiddenNote = useHiddenMenus();
  const data = raw ? (() => { const items = raw.items.filter((n) => !linkHidden(n.link, hiddenNote)); return { items, unread: Math.max(0, raw.unread - raw.items.filter((n) => !n.read && linkHidden(n.link, hiddenNote)).length) }; })() : raw;
  const read = useMutation({
    mutationFn: (b: { ids?: number[]; all?: boolean }) => api.send("POST", "/api/notifications/read", b),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });
  const lastSeen = useRef(0);
  useEffect(() => {
    const top = data?.items[0];
    if (!top || top.id <= lastSeen.current) return;
    if (lastSeen.current && "Notification" in window && Notification.permission === "granted" && (document.hidden || top.kind === "urgent")) new Notification(top.title, { body: top.body ?? undefined });
    lastSeen.current = top.id;
  }, [data]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  return (
    <div ref={box} style={{ position: "relative" }}>
      <Btn variant="ghost" icon={Bell} className="icon-btn-count" aria-label={`알림 ${data?.unread ?? 0}개`} aria-expanded={open} onClick={() => setOpen((v) => !v)} />
      {!!data?.unread && <span className="badge" aria-hidden>{data.unread > 99 ? "99+" : data.unread}</span>}
      {open && (
        <div className="popover" role="dialog" aria-label="알림">
          <div className="popover-head">
            <span>알림</span>
            <span className="row" style={{ gap: 4 }}>
              <Link to="/notifications" className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>전체·앱 알림 설정</Link>
              <Btn small variant="ghost" disabled={!data?.unread} onClick={() => read.mutate({ all: true })}>모두 읽음</Btn>
            </span>
          </div>
          {!data?.items.length && <p className="loading">새 알림이 없습니다.</p>}
          {data?.items.map((n) => (
            <Link key={n.id} to={n.link ?? "/"} className="note" onClick={() => { read.mutate({ ids: [n.id] }); setOpen(false); }}>
              <b>{n.title}</b>
              <small>{fmtDate(n.created_at)}</small>
              {n.body && <small style={{ gridColumn: "1 / 3" }}>{n.body}</small>}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** 이 기기에서만 숨길 메뉴 — 휴대폰·PC 마다 따로(이 브라우저에 저장) */
const DEVICE_HIDDEN_KEY = "bmp-nav-device-hidden";
export const loadDeviceHidden = (): string[] => { try { const v = JSON.parse(localStorage.getItem(DEVICE_HIDDEN_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
export function saveDeviceHidden(list: string[]) {
  try { localStorage.setItem(DEVICE_HIDDEN_KEY, JSON.stringify(list)); } catch { /* 저장 못 해도 이번엔 적용 */ }
  window.dispatchEvent(new Event("bmp-nav-device"));
}
/** 숨긴 메뉴(모든 기기 + 이 기기) — 홈 칸·위쪽 알림 띠에서도 빼는 데 쓴다 */
export function useHiddenMenus() {
  const { data } = useQuery({ queryKey: ["nav-layout"], queryFn: () => api.get<{ order: string[]; hidden: string[] }>("/api/settings/nav") });
  const me = useMe();
  // 휴대폰 계정이 고른 메뉴만 — 나머지는 숨김
  const pm = me.data?.profile?.menus;
  const pmN = pm ? pm.map(navTo) : null; // 예전에 고른 '메모'는 합친 메뉴로
  const profileHidden = pmN ? NAV.map((n) => n.to).filter((to) => !pmN.includes(to)) : [];
  const [dev, setDev] = useState(loadDeviceHidden);
  useEffect(() => { const on = () => setDev(loadDeviceHidden()); window.addEventListener("bmp-nav-device", on); return () => window.removeEventListener("bmp-nav-device", on); }, []);
  return new Set([...(data?.hidden ?? []), ...dev, ...profileHidden].filter((x) => x !== "/" && x !== "/settings"));
}
/** 이 주소가 숨긴 메뉴 아래인가 */
export const linkHidden = (link: string | null | undefined, hidden: Set<string>) => !!link && [...hidden].some((h) => link === h || link.startsWith(`${h}/`) || link.startsWith(`${h}?`) || link.startsWith(`${h}#`));

/** 설정의 메뉴 순서·숨김 적용(홈·설정은 숨기지 않음, 새로 생긴 메뉴는 원래 자리) */
export function orderNav(l?: { order: string[]; hidden: string[] }) {
  if (!l) return NAV;
  // 순서에 없는(새로 생긴) 메뉴는 원래 바로 앞 메뉴 뒤에 붙인다
  const pos = (to: string): number => {
    const i = l.order.indexOf(to);
    if (i >= 0) return i;
    const k = NAV.findIndex((n) => n.to === to);
    return k > 0 ? pos(NAV[k - 1].to) + 0.01 * k : -1;
  };
  return [...NAV].filter((n) => n.to === "/" || n.to === "/settings" || !l.hidden.includes(n.to)).sort((a, b) => pos(a.to) - pos(b.to));
}

/** 휴대폰(좁은 화면) 전용: 아래 탭 4개 + '전체 메뉴' 서랍. 넓은 화면에선 CSS 로 숨김 */
const MOBILE_TABS = ["/", "/assistant", "/calendar", "/mail"];
const MOBILE_TABS_KEY = "bmp-mobile-tabs";
/** 아래 탭은 기기(브라우저)마다 따로 — 두 사람이 각자 휴대폰에서 고른다 */
function loadMobileTabs(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(MOBILE_TABS_KEY) ?? "null");
    if (Array.isArray(v)) { const ok = [...new Set(v.filter((x) => typeof x === "string").map(navTo))].filter((x) => NAV.some((n) => n.to === x)).slice(0, 4); if (ok.length) return ok; }
  } catch { /* 저장소를 못 쓰면 기본값 */ }
  return MOBILE_TABS;
}
function MobileNav({ nav, dash, profileTabs }: { nav: typeof NAV; dash: Dashboard | undefined; profileTabs?: string[] | null }) {
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<string[]>(loadMobileTabs);
  const [editing, setEditing] = useState<string[] | null>(null);
  const loc = useLocation();
  useEffect(() => { setOpen(false); setEditing(null); }, [loc.pathname]);
  useEffect(() => { if (!open) setEditing(null); }, [open]);
  const qcTabs = useQueryClient();
  const saveTabs = (next: string[]) => {
    setMine(next); setEditing(null);
    // 휴대폰 계정이면 계정 설정에 저장(이 계정의 아래 탭)
    if (profileTabs) { void api.send("PUT", "/api/me/profile", { tabs: next }).then(() => qcTabs.invalidateQueries({ queryKey: ["me"] })).catch(() => {}); return; }
    try { localStorage.setItem(MOBILE_TABS_KEY, JSON.stringify(next)); } catch { /* 이번 화면에만 적용 */ }
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const tabs = [...new Set((profileTabs?.length ? profileTabs : mine).map(navTo))].map((to) => nav.find((n) => n.to === to)!).filter(Boolean); // 숨긴 메뉴는 하단 탭에도 안 보이게(리뷰 m14)
  const inTabs = tabs.some((t) => (t.to === "/" ? loc.pathname === "/" : navOn(t.to, loc.pathname, loc.pathname.startsWith(t.to))));
  const count = (n: (typeof NAV)[number]) => (n.count && dash ? n.count(dash) : 0);
  return (
    <>
      <nav className="mnav" aria-label="휴대폰 메뉴">
        {tabs.map((n) => {
          const c = count(n);
          return (
            <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `mnav-link${navOn(n.to, loc.pathname, isActive) ? " active" : ""}`}>
              <n.icon size={22} strokeWidth={2.1} aria-hidden />
              <span>{n.label}</span>
              {c > 0 && <i className="mnav-count">{c > 99 ? "99+" : c}</i>}
            </NavLink>
          );
        })}
        <button type="button" className={`mnav-link${open || !inTabs ? " active" : ""}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Menu size={22} strokeWidth={2.1} aria-hidden />
          <span>전체</span>
        </button>
      </nav>
      {open && (
        <div className="mdrawer-scrim" onClick={() => setOpen(false)}>
          <div className="mdrawer" role="dialog" aria-label="전체 메뉴" onClick={(e) => e.stopPropagation()}>
            <div className="mdrawer-head">
              <b>{editing ? `아래 탭 고르기 ${editing.length}/4` : "전체 메뉴"}</b>
              <span className="row" style={{ gap: 4 }}>
                {editing ? <>
                  <Btn small variant="ghost" onClick={() => setEditing(MOBILE_TABS)}>기본값</Btn>
                  <Btn small variant="ghost" onClick={() => setEditing(null)}>취소</Btn>
                  <Btn small variant="primary" disabled={!editing.length} onClick={() => saveTabs(editing)}>저장</Btn>
                </> : <>
                  <Btn small variant="ghost" onClick={() => setEditing(profileTabs?.length ? profileTabs : mine)}>아래 탭 고치기</Btn>
                  <Btn small variant="ghost" icon={X} aria-label="닫기" onClick={() => setOpen(false)} />
                </>}
              </span>
            </div>
            {editing && <p className="mdrawer-hint">누르는 순서대로 아래에 놓입니다(최대 4개). 다시 누르면 빠집니다. 이 휴대폰에만 저장돼서 사람마다 따로 정할 수 있습니다.</p>}
            {editing ? (
              <div className="mdrawer-grid">
                {nav.map((n) => {
                  const i = editing.indexOf(n.to);
                  return (
                    <button key={n.to} type="button" className={`mdrawer-item${i >= 0 ? " picked" : ""}`} aria-pressed={i >= 0}
                      onClick={() => setEditing(i >= 0 ? editing.filter((x) => x !== n.to) : editing.length < 4 ? [...editing, n.to] : editing)}
                      disabled={i < 0 && editing.length >= 4}>
                      <Pict icon={n.icon} />
                      <span>{n.label}</span>
                      {i >= 0 && <i className="mnav-count mdrawer-order">{i + 1}</i>}
                    </button>
                  );
                })}
              </div>
            ) : (
            <div className="mdrawer-grid">
              {nav.map((n) => {
                const c = count(n);
                return (
                  <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `mdrawer-item${navOn(n.to, loc.pathname, isActive) ? " active" : ""}`}>
                    <Pict icon={n.icon} />
                    <span>{n.label}</span>
                    {c > 0 && <i className="mnav-count">{c > 99 ? "99+" : c}</i>}
                  </NavLink>
                );
              })}
            </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function Shell() {
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: () => api.get<{ appearance: Appearance }>("/api/settings") });
  const { data: dash } = useQuery({ queryKey: ["dashboard"], queryFn: () => api.get<Dashboard>("/api/dashboard"), refetchInterval: 60_000 });
  const loc = useLocation();
  const { data: navLayout } = useQuery({ queryKey: ["nav-layout"], queryFn: () => api.get<{ order: string[]; hidden: string[] }>("/api/settings/nav") });
  const hiddenMenus = useHiddenMenus();
  const me = useMe();
  const nav = orderNav({ order: navLayout?.order ?? [], hidden: [...hiddenMenus] });
  useEffect(() => {
    if (!settings) return;
    applyAppearance(settings.appearance);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => applyAppearance(settings.appearance);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [settings]);
  // 모든 표: 열 너비 끌어서 바꾸기
  useEffect(() => { startColumnResize(); }, []);
  // 좁은 화면에서 가로로 넘기는 탭: 지금 탭이 보이게
  useEffect(() => {
    const t = setTimeout(() => document.querySelectorAll(".tabs .active, .tabs [aria-selected='true']").forEach((el) => el.scrollIntoView({ inline: "center", block: "nearest" })), 60);
    return () => clearTimeout(t);
  }, [loc.pathname]);
  const flush = loc.pathname.startsWith("/mail");
  return (
    <EventsProvider>
      <div className="shell">
        <aside className="rail">
          <Link to="/" className="rail-brand" aria-label="BMP 홈">
            <Pict icon={ArrowUpRight} size={36} />
            <span><b>BMP</b><small>개인 업무 안내판</small></span>
          </Link>
          <nav aria-label="모듈">
            {nav.map((n) => {
              const c = n.count && dash ? n.count(dash) : 0;
              return (
                <NavLink key={n.to} to={n.to} end={n.to === "/"} className={({ isActive }) => `rail-link${navOn(n.to, loc.pathname, isActive) ? " active" : ""}`}>
                  <Pict icon={n.icon} />
                  <span>{n.label}</span>
                  <span className="rail-count">{c > 0 ? c : ""}</span>
                </NavLink>
              );
            })}
          </nav>
          <div className="rail-foot"><span>v0.1</span><span>로컬 전용</span></div>
        </aside>
        <PullRefresh />
        <DeepLink />
        <UpdateCheck />
        <div className="main">
          <header className="topbar">
            <DecisionBand d={dash} hidden={hiddenMenus} kinds={me.data?.profile?.alerts} />
            <ImageZoom />
            <div className="topbar-tools"><ActAsSwitch /><Notifications /></div>
          </header>
          <main className={`content${flush ? " flush" : ""}`}>
            <ActAsBanner />
            {me.data?.needsSetup && loc.pathname !== "/welcome" ? <Navigate to="/welcome" replace /> : <Outlet />}
          </main>
          <CommandPalette />
          <BusyIndicator />
        </div>
        <MobileNav nav={nav} dash={dash} profileTabs={me.data?.profile?.tabs} />
      </div>
    </EventsProvider>
  );
}

/** 설정에서 다른 계정으로 바꿔 보는 중이면 화면 맨 위에 띠(되돌리기) — 시험용 */
function ActAsBanner() {
  const who = useActAs();
  if (!who) return null;
  return (
    <div className="actas-banner" role="status">
      <span>{who} 계정으로 보는 중(시험)</span>
      <button type="button" onClick={() => setActAs(null)}>PC 기본으로 되돌리기</button>
    </div>
  );
}

/** 루트 기기(이 PC)에서만: 위쪽 줄 작은 계정 전환 — 어느 화면에서든 바로 */
function ActAsSwitch() {
  const as = useActAs();
  const who = useQuery({ queryKey: ["whoami"], queryFn: () => api.get<WhoAmI>("/api/remote/whoami"), staleTime: 300_000 });
  const rem = useQuery({ queryKey: ["remote"], queryFn: () => api.get<{ logins: string[] }>("/api/remote"), staleTime: 300_000 });
  const logins = (rem.data?.logins ?? []).map((l) => l.toLowerCase());
  if (!isRootDevice(who.data) || logins.length < 2) return null;
  const cur = as || logins[0];
  return (
    <select className="actas-switch" value={cur} aria-label="보는 계정" title="보는 계정(이 PC 는 자유 전환)" onChange={(e) => setActAs(e.target.value === logins[0] ? null : e.target.value)}>
      {logins.map((l, i) => <option key={l} value={l}>{l.split("@")[0]}{i === 0 ? " (나)" : ""}</option>)}
    </select>
  );
}
