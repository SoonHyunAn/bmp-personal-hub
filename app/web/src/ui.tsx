import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ArrowRight, X } from "lucide-react";
import { ApiError } from "./api";

/** 검은 칸 안의 흰 픽토그램. */
export function Pict({ icon: Icon, size = 32, tone = "ink", label }: { icon: LucideIcon; size?: number; tone?: "ink" | "sign" | "danger"; label?: string }) {
  return (
    <span className={`pict pict-${tone}`} style={{ width: size, height: size }} aria-hidden={label ? undefined : true} aria-label={label} role={label ? "img" : undefined}>
      <Icon size={Math.round(size * 0.56)} strokeWidth={2.25} absoluteStrokeWidth />
    </span>
  );
}

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "plain" | "ghost" | "danger"; icon?: LucideIcon; small?: boolean };
export function Btn({ variant = "plain", icon: Icon, small, className = "", children, ...rest }: BtnProps) {
  return (
    <button type="button" className={`btn btn-${variant}${small ? " btn-sm" : ""} ${className}`} {...rest}>
      {Icon && <Icon size={small ? 14 : 16} strokeWidth={2.25} aria-hidden />}
      {children && <span>{children}</span>}
    </button>
  );
}

/** 안내판식 주 동작: 검은 화살표 칸 + 문장. */
export function SignButton({ children, onClick, disabled, type = "button" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; type?: "button" | "submit" }) {
  return (
    <button type={type} className="sign-btn" onClick={onClick} disabled={disabled}>
      <span className="sign-btn-tile"><ArrowRight size={18} strokeWidth={2.5} aria-hidden /></span>
      <span>{children}</span>
    </button>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children && <p className="empty-body">{children}</p>}
      {action}
    </div>
  );
}

export function ErrorNote({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof ApiError ? error.message : error instanceof Error ? error.message : "알 수 없는 오류";
  return (
    <div className="error-note" role="alert">
      <span>{msg}</span>
      {onRetry && <Btn small onClick={onRetry}>다시 시도</Btn>}
    </div>
  );
}

/** 위쪽 가는 로딩 바(진행률을 모를 때 흐르는 띠). 부모는 position: relative. */
export const LoadBar = ({ active, label = "불러오는 중" }: { active: boolean; label?: string }) =>
  active ? <div className="loadbar" role="progressbar" aria-label={label} aria-busy="true"><i /></div> : null;

/** 불러오는 중 — 도는 표시 + 문구 + 흐릿한 줄(자리 표시). 오래 걸리면 몇 초째인지 */
export function Loading({ label = "불러오는 중" }: { label?: string }) {
  const [sec, setSec] = useState(0);
  useEffect(() => { const t = setInterval(() => setSec((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  return (
    <div className="loading" role="status" aria-live="polite">
      <div className="loading-head"><span className="loading-spin" aria-hidden />{label}…{sec >= 3 && <span className="faint"> {sec}초째</span>}</div>
      <div className="loading-skel" aria-hidden><i /><i /><i /></div>
      {sec >= 8 && <div className="faint" style={{ fontSize: 12.5 }}>평소보다 오래 걸립니다 — PC 의 BMP 가 바쁘거나 연결이 느릴 수 있습니다.</div>}
    </div>
  );
}

// ───────── 확인 창 (되돌리기 어려운 동작 — REQ-SE-004)
type ConfirmOpts = { title: string; body?: ReactNode; items?: string[]; confirmLabel: string; danger?: boolean; typeToConfirm?: string; input?: { label: string; initial?: string; placeholder?: string } };
type DialogState = ConfirmOpts & { resolve: (v: boolean) => void };
const ConfirmCtx = createContext<{ open: (o: ConfirmOpts) => Promise<boolean>; value: () => string }>({ open: async () => false, value: () => "" });
export const useConfirm = () => useContext(ConfirmCtx).open;
/** 한 줄 입력을 받는 대화 상자. 취소하면 null. */
export function useAsk() {
  const ctx = useContext(ConfirmCtx);
  return async (o: { title: string; label: string; initial?: string; placeholder?: string; confirmLabel?: string; body?: ReactNode }) => {
    const ok = await ctx.open({ title: o.title, body: o.body, confirmLabel: o.confirmLabel ?? "확인", input: { label: o.label, initial: o.initial, placeholder: o.placeholder } });
    const v = ctx.value().trim();
    return ok && v ? v : null;
  };
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DialogState | null>(null);
  const [typed, setTyped] = useState("");
  const typedRef = useRef("");
  typedRef.current = typed;
  const ref = useRef<HTMLDialogElement>(null);
  const open = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => { setTyped(o.input?.initial ?? ""); setState({ ...o, resolve }); }), []);
  const ctxValue = useRef({ open, value: () => typedRef.current }).current;
  useEffect(() => {
    if (state && ref.current && !ref.current.open) ref.current.showModal();
  }, [state]);
  const close = (v: boolean) => {
    state?.resolve(v);
    ref.current?.close();
    setState(null);
  };
  const blocked = (!!state?.typeToConfirm && typed !== state.typeToConfirm) || (!!state?.input && !typed.trim());
  return (
    <ConfirmCtx.Provider value={ctxValue}>
      {children}
      <dialog ref={ref} className="confirm" onCancel={(e) => { e.preventDefault(); close(false); }}>
        {state && (
          <form method="dialog" onSubmit={(e) => { e.preventDefault(); if (!blocked) close(true); }}>
            <h2 className="confirm-title">{state.title}</h2>
            {state.body && <div className="confirm-body">{state.body}</div>}
            {state.items && state.items.length > 0 && (
              <ul className="confirm-items">
                {state.items.slice(0, 12).map((it) => <li key={it}>{it}</li>)}
                {state.items.length > 12 && <li className="muted">외 {state.items.length - 12}개</li>}
              </ul>
            )}
            {state.typeToConfirm && (
              <label className="field">
                <span>확인하려면 <b>{state.typeToConfirm}</b> 를 입력하세요</span>
                <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
              </label>
            )}
            {state.input && (
              <label className="field">
                <span>{state.input.label}</span>
                <input autoFocus value={typed} placeholder={state.input.placeholder} onChange={(e) => setTyped(e.target.value)} onFocus={(e) => e.target.select()} />
              </label>
            )}
            <div className="confirm-actions">
              <Btn onClick={() => close(false)} autoFocus={!state.typeToConfirm && !state.input}>취소</Btn>
              <Btn type="submit" variant={state.danger ? "danger" : "primary"} disabled={blocked}>{state.confirmLabel}</Btn>
            </div>
          </form>
        )}
      </dialog>
    </ConfirmCtx.Provider>
  );
}

// ───────── 토스트
type Toast = { id: number; text: string; tone?: "ok" | "error"; action?: { label: string; run: () => void } };
const ToastCtx = createContext<(t: Omit<Toast, "id">) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, "id">) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs.slice(-3), { ...t, id }]);
    window.setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), t.action ? 8000 : 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone ?? "ok"}`}>
            <span>{t.text}</span>
            {t.action && <button type="button" className="toast-action" onClick={() => { t.action!.run(); setItems((xs) => xs.filter((x) => x.id !== t.id)); }}>{t.action.label}</button>}
            <button type="button" className="toast-close" aria-label="닫기" onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}><X size={14} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useErrorToast() {
  const toast = useToast();
  return (e: unknown) => toast({ text: e instanceof Error ? e.message : "실패했습니다", tone: "error" });
}

/** 오른쪽에서 열리는 작업 패널. modal 이면 가운데 뜨는 창(바깥을 누르면 닫힘). */
export function Sheet({ title, onClose, children, wide, modal }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; modal?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (modal) return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="sheet modal" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <header className="sheet-head">
          <h2>{title}</h2>
          <Btn variant="ghost" icon={X} aria-label="닫기" onClick={onClose} />
        </header>
        <div className="sheet-body">{children}</div>
      </section>
    </div>
  );
  return (
    <aside className={`sheet${wide ? " sheet-wide" : ""}`} aria-label={typeof title === "string" ? title : undefined}>
      <header className="sheet-head">
        <h2>{title}</h2>
        <Btn variant="ghost" icon={X} aria-label="닫기" onClick={onClose} />
      </header>
      <div className="sheet-body">{children}</div>
    </aside>
  );
}
