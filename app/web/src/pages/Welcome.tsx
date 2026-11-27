/**
 * 처음 접속(또는 '다시 고르기')한 휴대폰 계정의 화면 고르기 — 메뉴 · 아래 탭 · 홈 칸 · 브리핑 · 위쪽 알림.
 * 계정(Tailscale 로그인)에 저장하므로 PC 설정은 그대로다.
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { api } from "../api";
import { Btn, Loading, useErrorToast, useToast } from "../ui";
import { NAV } from "../Shell";
import { BLOCKS, BLOCK_MENU } from "./Home";
import { SortableList } from "../components/Sortable";
import { ALERT_KINDS, BRIEF_ITEMS, OTHER_BRIEF, useMe, useSaveProfile, type Slot } from "../me";

const ALWAYS = ["/", "/settings"];
/** 생활 위주 추천(업무 메뉴 빼고) */
const LIFE = ["/", "/calendar", "/assistant", "/photos", "/diary", "/news", "/settings"];
const COL: Record<string, string> = { top: "위 넓게", left: "왼쪽", right: "오른쪽" };

export function WelcomePage() {
  const nav = useNavigate();
  const toast = useToast();
  const onError = useErrorToast();
  const me = useMe();
  const save = useSaveProfile();
  const remote = useQuery({ queryKey: ["remote"], queryFn: () => api.get<{ logins: string[] }>("/api/remote") });
  const owner = !!me.data?.login && remote.data?.logins?.[0]?.toLowerCase() === me.data.login;
  const p = me.data?.profile;
  const [name, setName] = useState("");
  const [menus, setMenus] = useState<string[] | null>(null);
  const [tabs, setTabs] = useState<string[] | null>(null);
  const [home, setHome] = useState<Slot[] | null>(null);
  const [brief, setBrief] = useState<string[] | null>(null);
  const [alerts, setAlerts] = useState<string[] | null>(null);
  // 기본값: 이미 고른 것이 있으면 그것, 없으면 주인(첫 허용 계정)은 전부 · 그 밖은 생활 위주
  useEffect(() => {
    if (!me.data || remote.isLoading || menus) return;
    const m = p?.menus ?? (owner ? NAV.map((n) => n.to) : LIFE.filter((to) => NAV.some((n) => n.to === to)));
    setName(p?.name ?? "");
    setMenus(m);
    setTabs(p?.tabs ?? ["/", "/assistant", "/calendar", m.includes("/mail") ? "/mail" : "/photos"].filter((t) => m.includes(t)));
    setBrief(p?.brief ?? (owner ? BRIEF_ITEMS.map(([k]) => k).filter((k) => k !== "clients") : OTHER_BRIEF));
    setAlerts(p?.alerts ?? (owner ? ALERT_KINDS.map(([k]) => k) : []));
    setHome(p?.home ?? BLOCKS.map((b) => ({ id: b.id, col: b.col, ...(BLOCK_MENU[b.id] && !m.includes(BLOCK_MENU[b.id]) ? { hidden: true } : {}) })));
  }, [me.data, remote.isLoading]); // eslint-disable-line react-hooks/exhaustive-deps
  const blockLabel = useMemo(() => Object.fromEntries(BLOCKS.map((b) => [b.id, b.label])), []);
  if (!me.data || !menus || !tabs || !home || !brief || !alerts) return <Loading label="화면 설정 불러오는 중" />;
  if (!me.data.login) return <div className="panel"><h1>화면 고르기</h1><p>이 화면은 휴대폰(원격) 계정용입니다. PC 는 설정 &gt; 메뉴, 홈 '꾸미기'를 그대로 씁니다.</p></div>;
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const setMenu = (to: string) => {
    const next = toggle(menus, to);
    setMenus(next);
    setTabs(tabs.filter((t) => next.includes(t)));
    // 메뉴를 빼면 그 메뉴의 홈 칸도 숨김, 넣으면 다시 보이게
    setHome(home.map((s) => (BLOCK_MENU[s.id] === to ? { ...s, hidden: !next.includes(to) } : s)));
  };
  const finish = async () => {
    try {
      await save({ name, menus, tabs, home, brief, alerts, done: true });
      toast({ text: "이 폰 화면을 맞췄습니다. 설정 > 화면 다시 고르기로 언제든 바꿀 수 있어요" });
      nav("/", { replace: true });
    } catch (e) { onError(e); }
  };
  return (
    <div className="stack welcome" style={{ gap: 18, maxWidth: 760 }}>
      <div className="page-head"><div><h1>이 폰 화면 고르기</h1><p>{me.data.login} 계정 — 필요한 메뉴와 홈·알림만 고르세요. PC 화면은 바뀌지 않습니다.</p></div></div>

      <section className="panel stack">
        <h2 className="h2" style={{ margin: 0 }}>1. 부르는 이름</h2>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 나, 엄마" maxLength={20} style={{ maxWidth: 240 }} aria-label="부르는 이름" />
      </section>

      <section className="panel stack">
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <h2 className="h2" style={{ margin: 0 }}>2. 쓸 메뉴 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>{menus.length}개</span></h2>
          <span className="row" style={{ gap: 6 }}>
            <Btn small onClick={() => { const m = LIFE.filter((to) => NAV.some((n) => n.to === to)); setMenus(m); setTabs(tabs.filter((t) => m.includes(t))); setHome(home.map((s) => ({ ...s, hidden: !!BLOCK_MENU[s.id] && !m.includes(BLOCK_MENU[s.id]) }))); }}>생활 위주(추천)</Btn>
            <Btn small variant="ghost" onClick={() => { const m = NAV.map((n) => n.to); setMenus(m); setHome(home.map((s) => ({ ...s, hidden: false }))); }}>전부</Btn>
          </span>
        </div>
        <div className="wl-grid">
          {NAV.map((n) => {
            const on = menus.includes(n.to), fixed = ALWAYS.includes(n.to);
            return (
              <button key={n.to} type="button" className={`wl-menu${on ? " on" : ""}`} aria-pressed={on} disabled={fixed} onClick={() => setMenu(n.to)}>
                <n.icon size={20} aria-hidden /><span>{n.label}</span>{on && <Check size={15} className="wl-tick" aria-hidden />}
              </button>
            );
          })}
        </div>
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>홈·설정은 늘 있습니다. 뺀 메뉴의 알림·홈 칸도 함께 숨습니다.</p>
      </section>

      <section className="panel stack">
        <h2 className="h2" style={{ margin: 0 }}>3. 아래 탭 4개 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>{tabs.length}/4 · 누른 순서대로</span></h2>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          {NAV.filter((n) => menus.includes(n.to)).map((n) => {
            const i = tabs.indexOf(n.to);
            return <button key={n.to} type="button" className={`chip chip-btn${i >= 0 ? " on" : ""}`} onClick={() => setTabs(i >= 0 ? tabs.filter((t) => t !== n.to) : tabs.length < 4 ? [...tabs, n.to] : tabs)}>{i >= 0 ? `${i + 1}. ` : ""}{n.label}</button>;
          })}
        </div>
      </section>

      <section className="panel stack">
        <h2 className="h2" style={{ margin: 0 }}>4. 홈에 보일 칸 <span className="faint" style={{ fontSize: 13, fontWeight: 400 }}>끌어서 순서</span></h2>
        <SortableList className="home-layout-list" items={home} keyOf={(x) => x.id} onChange={setHome} render={(x, handle) => (
          <div className={`home-layout-row${x.hidden ? " off" : ""}`}>
            {handle}
            <label className="check" style={{ flex: 1, minWidth: 0 }}><input type="checkbox" checked={!x.hidden} onChange={(e) => setHome(home.map((y) => (y.id === x.id ? { ...y, hidden: !e.target.checked } : y)))} /> {blockLabel[x.id] ?? x.id}</label>
            <select value={x.col} onChange={(e) => setHome(home.map((y) => (y.id === x.id ? { ...y, col: e.target.value as Slot["col"] } : y)))} aria-label={`${blockLabel[x.id]} 위치`}>
              {Object.entries(COL).map(([c, l]) => <option key={c} value={c}>{l}</option>)}
            </select>
          </div>
        )} />
      </section>

      <section className="panel stack">
        <h2 className="h2" style={{ margin: 0 }}>5. 오늘 브리핑에 넣을 것</h2>
        <div className="wl-checks">{BRIEF_ITEMS.filter(([k]) => owner || OTHER_BRIEF.includes(k)).map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={brief.includes(k)} onChange={() => setBrief(toggle(brief, k))} /> {l}</label>)}</div>
        <h2 className="h2" style={{ margin: "6px 0 0" }}>6. 위쪽 알림 띠</h2>
        <div className="wl-checks">{ALERT_KINDS.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={alerts.includes(k)} onChange={() => setAlerts(toggle(alerts, k))} /> {l}</label>)}</div>
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>모두 끄면 위쪽 띠는 "지금 정할 것이 없습니다"로만 보입니다.</p>
      </section>

      <div className="row" style={{ gap: 8 }}>
        <Btn variant="primary" icon={Check} onClick={() => void finish()}>이대로 시작</Btn>
        {p?.onboarded && <Btn variant="ghost" onClick={() => nav(-1)}>취소</Btn>}
      </div>
    </div>
  );
}
