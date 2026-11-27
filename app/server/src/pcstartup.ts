/** 시작 프로그램 삭제·되살리기 PowerShell 만들기(순수 함수, pcstartup.check.ts). 위치는 Win32_StartupCommand.Location 그대로 */
const q = (s: string) => `'${s.replace(/'/g, "''")}'`; // PowerShell 작은따옴표 문자열

type Item = { name: string; cmd: string; where: string };
type Plan = { script: string; admin: boolean; file?: string };

/** HKU\…\Run · HKLM\…\Run · HKCU\…\Run → PowerShell Registry:: 경로. 레지스트리가 아니면 null */
export function regPath(where: string): { path: string; admin: boolean } | null {
  const m = /^(HKU|HKLM|HKCU)\\(.+)$/i.exec(where.trim());
  if (!m) return null;
  const hive = { HKU: "HKEY_USERS", HKLM: "HKEY_LOCAL_MACHINE", HKCU: "HKEY_CURRENT_USER" }[m[1].toUpperCase() as "HKU" | "HKLM" | "HKCU"];
  // HKU\.DEFAULT·시스템 계정(S-1-5-18/19/20) 은 내 계정이 아니라 관리자 권한이 필요
  return { path: `Registry::${hive}\\${m[2]}`, admin: hive === "HKEY_LOCAL_MACHINE" || (hive === "HKEY_USERS" && /^(\.DEFAULT|S-1-5-(18|19|20))\\/i.test(m[2])) };
}

/** 시작 폴더 — 'Startup'(내 것) · 'Common Startup'(모든 사용자, 관리자) */
const folderOf = (where: string) => (/^common startup$/i.test(where.trim()) ? { sf: "CommonStartup", admin: true } : /^startup$/i.test(where.trim()) ? { sf: "Startup", admin: false } : null);
const fileName = (it: Item) => (/\.(lnk|url|exe|bat|cmd|vbs)$/i.test(it.cmd.trim()) && !/[\\/]/.test(it.cmd) ? it.cmd.trim() : `${it.name}.lnk`);

export function startupRemoveScript(it: Item, backupDir: string): Plan | null {
  const reg = regPath(it.where);
  if (reg) return { admin: reg.admin, script: `$ErrorActionPreference='Stop'\nRemove-ItemProperty -LiteralPath ${q(reg.path)} -Name ${q(it.name)}\n` };
  const f = folderOf(it.where);
  if (!f) return null;
  const name = fileName(it), dest = `${backupDir}\\${Date.now()}-${name}`;
  return { admin: f.admin, file: dest, script: `$ErrorActionPreference='Stop'\nNew-Item -ItemType Directory -Force -Path ${q(backupDir)} | Out-Null\nMove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath(${q(f.sf)})) ${q(name)}) -Destination ${q(dest)}\n` };
}

export function startupRestoreScript(r: Item & { file?: string }): Plan | null {
  const reg = regPath(r.where);
  if (reg) return { admin: reg.admin, script: `$ErrorActionPreference='Stop'\nNew-ItemProperty -LiteralPath ${q(reg.path)} -Name ${q(r.name)} -Value ${q(r.cmd)} -PropertyType String -Force | Out-Null\n` };
  const f = folderOf(r.where);
  if (!f || !r.file) return null;
  return { admin: f.admin, script: `$ErrorActionPreference='Stop'\nMove-Item -LiteralPath ${q(r.file)} -Destination (Join-Path ([Environment]::GetFolderPath(${q(f.sf)})) ${q(fileName(r))})\n` };
}
