$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$startup = @(Get-CimInstance Win32_StartupCommand | % { @{ name = $_.Name; cmd = $_.Command; where = $_.Location } })
$services = @(Get-CimInstance Win32_Service | % { @{ name = $_.Name; display = $_.DisplayName; path = $_.PathName; mode = $_.StartMode; state = $_.State } })
$tasks = @(Get-ScheduledTask | ? { $_.TaskPath -notlike '\Microsoft\*' } | % { @{ name = $_.TaskPath + $_.TaskName; state = [string]$_.State; exec = (($_.Actions | % { "$($_.Execute) $($_.Arguments)" }) -join '; ') } })
$keys = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
$programs = @(Get-ItemProperty $keys | ? { $_.DisplayName -and -not $_.SystemComponent } | % { @{ name = $_.DisplayName; publisher = $_.Publisher; version = $_.DisplayVersion; date = $_.InstallDate; uninstall = $_.UninstallString; quiet = $_.QuietUninstallString; key = $_.PSChildName } })
function iso($d) { if ($d) { ([datetime]$d).ToString('o') } else { $null } }
$names = @{}; Get-MpThreat | % { $names[[string]$_.ThreatID] = $_.ThreatName }
$mp = Get-MpComputerStatus
$def = if ($mp) { @{ on = [bool]$mp.AntivirusEnabled; realtime = [bool]$mp.RealTimeProtectionEnabled; sig = (iso $mp.AntivirusSignatureLastUpdated); quick = (iso $mp.QuickScanEndTime); full = (iso $mp.FullScanEndTime) } } else { $null }
$threats = @(Get-MpThreatDetection | select -First 30 | % { @{ at = (iso $_.InitialDetectionTime); id = [string]$_.ThreatID; threat = $names[[string]$_.ThreatID]; res = ($_.Resources -join '; '); action = [string]$_.ActionSuccess } })
@{ startup = $startup; services = $services; tasks = $tasks; programs = $programs; defender = $def; threats = $threats } | ConvertTo-Json -Depth 4 -Compress
