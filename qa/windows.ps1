param([string]$Dir,[string]$Repo,[string]$Qa,[string]$Out)
$ErrorActionPreference='Continue'
function Say($t){ $t | Tee-Object -FilePath $Out -Append }
$setup=Join-Path $Dir 'Songseal Setup 1.0.0.exe'; $port=Join-Path $Dir 'Songseal 1.0.0.exe'
foreach($f in $setup,$port){ $s=Get-AuthenticodeSignature $f; Say ("{0} sha256={1} bytes={2} signature={3}" -f (Split-Path $f -Leaf),(Get-FileHash $f).Hash.ToLower(),(Get-Item $f).Length,$s.Status) }
$p=Start-Process $setup -ArgumentList '/S' -PassThru -Wait; Say "installer exit $($p.ExitCode)"
$exe=Get-ChildItem "$env:LOCALAPPDATA\Programs","$env:ProgramFiles" -Recurse -Filter Songseal.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -Expand FullName
Say "installed to $exe"
wevtutil sl Security /ms:536870912
auditpol /set /subcategory:"Filtering Platform Connection" /success:enable /failure:enable | Out-Null
wevtutil sl Microsoft-Windows-DNS-Client/Operational /e:true
function Report($name,$start,$pids){
  $end=Get-Date; Start-Sleep 3
  $ev=Get-WinEvent -FilterHashtable @{LogName='Security';Id=5156,5157;StartTime=$start;EndTime=$end} -ErrorAction SilentlyContinue
  $rows=foreach($e in $ev){ $x=[xml]$e.ToXml(); $d=@{}; $x.Event.EventData.Data | ForEach-Object { $d[$_.Name]=$_.'#text' }
    if($d.Application -like '*songseal*'){ [pscustomobject]@{Id=$e.Id;Dst=$d.DestAddress;Port=$d.DestPort;Dir=$d.Direction} } }
  $ext=@($rows | Where-Object { $_.Dst -notlike '127.*' -and $_.Dst -ne '::1' })
  $dns=@(Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-DNS-Client/Operational';Id=3006;StartTime=$start;EndTime=$end} -ErrorAction SilentlyContinue | Where-Object { $pids -contains $_.ProcessId } | ForEach-Object { $_.Properties[0].Value } | Sort-Object -Unique)
  Say ("{0}: events from all programs={1}, from Songseal={2}, to non-loopback={3}, dns lookups by Songseal={4}" -f $name,@($ev).Count,@($rows).Count,$ext.Count,$dns.Count)
  $ext | Group-Object Dst,Port | ForEach-Object { Say "   $($_.Name) x$($_.Count)" }; $dns | ForEach-Object { Say "   dns $_" }
  $w=@(Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-DNS-Client/Operational';StartTime=$start;EndTime=$end} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'wpad' })
  $w | Group-Object Id | ForEach-Object { Say "   wpad event $($_.Name) x$($_.Count): $($_.Group[0].Message -replace '\s+',' ')" }
}
function Watch-Pids([scriptblock]$until){ $set=@{}; while(-not (& $until)){ Get-Process Songseal -ErrorAction SilentlyContinue | ForEach-Object { $set[$_.Id]=1 }; Start-Sleep -Milliseconds 250 }; return @($set.Keys) }
Start-Sleep 10
# control
$t=Get-Date; $env:ELECTRON_RUN_AS_NODE='1'; $c=Start-Process $exe -ArgumentList "`"$Qa\net-control.cjs`"" -PassThru -RedirectStandardOutput "$env:RUNNER_TEMP\ctl.txt" -RedirectStandardError "$env:RUNNER_TEMP\ctl.err"; $env:ELECTRON_RUN_AS_NODE=$null
$ids=Watch-Pids { $c.HasExited }; Say "control said: $(Get-Content $env:RUNNER_TEMP\ctl.txt,$env:RUNNER_TEMP\ctl.err)"; Start-Sleep 5; Report 'CONTROL (must show traffic)' $t (@($c.Id)+$ids)
# plain cold start
$prof=Join-Path $env:RUNNER_TEMP 'ss-prof'; $t=Get-Date; $a=Start-Process $exe -ArgumentList "--user-data-dir=$prof" -PassThru
$stop=(Get-Date).AddSeconds(60); $ids=Watch-Pids { (Get-Date) -gt $stop }
$alive=@(Get-Process Songseal -ErrorAction SilentlyContinue).Count; $title=(Get-Process Songseal -ErrorAction SilentlyContinue | Where-Object MainWindowTitle | Select-Object -First 1).MainWindowTitle
Say "cold start: processes after 60s=$alive window='$title'"
Get-Process -Id $ids -ErrorAction SilentlyContinue | Where-Object ProcessName -eq 'Songseal' | Stop-Process -Force; Report 'COLD START 60s' $t $ids
# same start with proxy detection off
$prof=Join-Path $env:RUNNER_TEMP 'ss-prof2'; $t=Get-Date; $a=Start-Process $exe -ArgumentList "--user-data-dir=$prof","--no-proxy-server" -PassThru
$stop=(Get-Date).AddSeconds(60); $ids=Watch-Pids { (Get-Date) -gt $stop }
$alive=@(Get-Process Songseal -ErrorAction SilentlyContinue).Count; $title=(Get-Process Songseal -ErrorAction SilentlyContinue | Where-Object MainWindowTitle | Select-Object -First 1).MainWindowTitle
Say "cold start: processes after 60s=$alive window='$title'"
Get-Process -Id $ids -ErrorAction SilentlyContinue | Where-Object ProcessName -eq 'Songseal' | Stop-Process -Force; Report 'COLD START 60s with proxy detection off' $t $ids
# functional run of the installed app
$t=Get-Date; $env:SONGSEAL_PACKAGED_EXECUTABLE=$exe; $log=Join-Path $env:RUNNER_TEMP 'smoke.log'
$n=Start-Process node -ArgumentList 'scripts/run-packaged-smoke.mjs' -WorkingDirectory $Repo -PassThru -NoNewWindow -RedirectStandardOutput $log -RedirectStandardError "$log.err"
$ids=Watch-Pids { $n.HasExited }; $n.WaitForExit(); Say "functional run exit=$($n.ExitCode) $((Get-Content $log -Tail 1))"; Get-Content "$log.err" -Tail 6 -ErrorAction SilentlyContinue | ForEach-Object { Say "   $_" }
Report 'FUNCTIONAL RUN' $t $ids
$un=Join-Path (Split-Path $exe) 'Uninstall Songseal.exe'; Start-Process $un -ArgumentList '/S' -Wait; Start-Sleep 8; Say "after uninstall, exe present=$(Test-Path $exe)"
