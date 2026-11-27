/**
 * PC 지킴이 일괄 삭제(구라제거기식) — 고른 프로그램의 제거 명령을 한 PowerShell 스크립트로 묶어
 * 관리자 승인 1회로 순서대로 돌린다. 명령은 스냅샷(레지스트리 UninstallString)에서만 만든다.
 */
export type Removable = { name: string; uninstall: string | null; quiet?: string | null };

/** 따옴표 없이 등록된 'C:\Program Files\...\x.exe -U' 를 실행 파일 경로만 따옴표로 감싼다(cmd 가 공백에서 끊음) */
export const quoteExe = (s: string) => s.replace(/^([a-z]:\\[^"]*?\.exe)(?=\s|$)/i, (m) => (m.includes(" ") ? `"${m}"` : m));

/** 조용한 제거 명령 → MSI 는 /X /qn → 아니면 등록된 제거 도구(창이 뜸) */
export function uninstallCmd(p: Removable): { cmd: string; silent: boolean } | null {
  if (p.quiet?.trim()) return { cmd: quoteExe(p.quiet.trim()), silent: true };
  const u = p.uninstall?.trim();
  if (!u) return null;
  const msi = /^"?msiexec(\.exe)?"?\s+\/[IX]\s*(\{[0-9A-F-]+\})/i.exec(u);
  if (msi) return { cmd: `msiexec.exe /X${msi[2]} /qn /norestart`, silent: true };
  return { cmd: quoteExe(u), silent: false };
}

const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** 관리자 PowerShell 로 돌릴 스크립트 — 하나가 실패해도 다음으로 간다 */
export function buildScript(items: Removable[]): string {
  const lines = ["$ErrorActionPreference = 'Continue'"];
  for (const p of items) {
    const c = uninstallCmd(p);
    if (!c) continue;
    // ArgumentList 를 한 문자열로 넘겨야 제거 명령 속 따옴표가 그대로 간다(PS 5.1)
    lines.push(`Write-Host ${psq(`제거: ${p.name}`)}`);
    lines.push(`try { Start-Process -FilePath cmd.exe -ArgumentList ${psq(`/d /s /c "${c.cmd}"`)} -Wait${c.silent ? " -WindowStyle Hidden" : ""} } catch { Write-Host $_ }`);
  }
  return lines.join("\r\n") + "\r\n";
}
