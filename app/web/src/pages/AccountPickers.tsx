/**
 * 휴대폰에서 '누구 것을 볼지' 고르기 — 막는 게 아니라 선택(서로 것을 봐도 됨).
 * 메일: 이 휴대폰 계정의 보기 범위(서버 프로필에 저장).
 */
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useMe } from "../me";
import { useErrorToast } from "../ui";

type MailInfo = { all: { id: number; name: string; address: string }[]; selected: number[] | null; auto: boolean };

export function MailViewPicker() {
  const me = useMe();
  const qc = useQueryClient();
  const onError = useErrorToast();
  const info = (me.data as unknown as { mail?: MailInfo } | undefined)?.mail;
  if (!info || info.all.length < 2) return null; // PC 에서도(지금 보는 사람 기준)
  const sel = new Set(info.selected ?? info.all.map((a) => a.id));
  const save = async (v: number[] | null | "auto") => {
    try {
      await api.send("PUT", "/api/me/profile", { mailAccounts: v });
      await qc.invalidateQueries({ queryKey: ["me"] });
      qc.invalidateQueries({ queryKey: ["mail"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (e) { onError(e); }
  };
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="faint" style={{ fontSize: 12 }}>볼 메일 계정 {info.auto && "· 자동(내 것)"}</div>
      <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
        {info.all.map((a) => (
          <button key={a.id} type="button" className={`chip${sel.has(a.id) ? " on" : ""}`} title={a.address}
            onClick={() => { const n = new Set(sel); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); void save(n.size === info.all.length ? null : [...n]); }}>
            {sel.has(a.id) ? "✓ " : ""}{a.name}
          </button>
        ))}
        {!info.auto && <button type="button" className="chip" onClick={() => void save("auto")}>기본으로(내 것)</button>}
      </div>
    </div>
  );
}
