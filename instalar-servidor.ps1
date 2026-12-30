<#
  Instala (ou atualiza) o Mapa AnyDesk para iniciar junto com o Windows Server.
  Execute em um PowerShell aberto como Administrador:
    powershell -ExecutionPolicy Bypass -File .\instalar-servidor.ps1 -PastaBackup D:\backups\anydesk
#>
param([int]$Porta = 3030, [string]$PastaBackup = '')
$ErrorActionPreference = 'Stop'
$nome = 'Mapa AnyDesk'
$raiz = $PSScriptRoot
$conta = 'S-1-5-20'   # Servico de Rede; o SID funciona em qualquer idioma do Windows

function Confirm-Exit([string]$acao) { if ($LASTEXITCODE -ne 0) { throw "Falha ao $acao (codigo $LASTEXITCODE)." } }

$eu = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $eu.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Abra o PowerShell como Administrador.' }

$cmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $cmd) { throw 'Node.js nao encontrado. Instale a versao 24 LTS (https://nodejs.org) e abra um novo PowerShell.' }
$node = $cmd.Source
if ([version](& $node -p 'process.versions.node') -lt [version]'22.13') { throw 'E necessario Node.js 22.13 ou mais recente.' }
if ($node -like "$env:SystemDrive\Users\*") { throw "O Node.js esta na pasta de um usuario ($node). Use o instalador oficial, para todos os usuarios." }

if (Get-ScheduledTask -TaskName $nome -ErrorAction SilentlyContinue) {
  Disable-ScheduledTask -TaskName $nome | Out-Null   # senao o gatilho religa a versao antiga durante a instalacao
  Stop-ScheduledTask -TaskName $nome; Start-Sleep 2
}
if (Get-NetTCPConnection -LocalPort $Porta -State Listen -ErrorAction SilentlyContinue) { throw "A porta $Porta ja esta em uso por outro programa." }

if (@('express', 'alpinejs', 'net-snmp') | Where-Object { -not (Test-Path "$raiz\node_modules\$_") }) {
  Push-Location $raiz
  try { & npm.cmd ci --omit=dev; Confirm-Exit 'instalar as dependencias' } finally { Pop-Location }
}

# A conta do servico le o programa e so grava em data e na pasta de backup.
New-Item -ItemType Directory -Force "$raiz\data" | Out-Null
icacls $raiz /grant "*${conta}:(OI)(CI)RX" /Q | Out-Null; Confirm-Exit 'liberar a leitura do programa'
icacls "$raiz\data" /grant "*${conta}:(OI)(CI)M" /Q | Out-Null; Confirm-Exit 'liberar a pasta data'
if ($PastaBackup) {
  New-Item -ItemType Directory -Force $PastaBackup | Out-Null
  icacls $PastaBackup /grant "*${conta}:(OI)(CI)M" /Q | Out-Null; Confirm-Exit 'liberar a pasta de backup'
}

# O gatilho repetido religa o servidor em ate 1 minuto se ele cair; com ele no ar, nada acontece.
$acao = New-ScheduledTaskAction -Execute $node -Argument "server.js $Porta" -WorkingDirectory $raiz
$gatilhos = @(
  (New-ScheduledTaskTrigger -AtStartup),
  (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1))
)
$quem = New-ScheduledTaskPrincipal -UserId $conta -LogonType ServiceAccount
$opcoes = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $nome -Action $acao -Trigger $gatilhos -Principal $quem -Settings $opcoes -Force | Out-Null

Get-NetFirewallRule -DisplayName $nome -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $nome -Direction Inbound -Protocol TCP -LocalPort $Porta -Action Allow -Profile Domain, Private | Out-Null

Start-ScheduledTask -TaskName $nome
$estado = $null
foreach ($i in 1..15) {
  Start-Sleep 1
  try { $estado = Invoke-RestMethod "http://localhost:$Porta/api/estado"; break } catch { }
}
if (-not $estado) { throw "O servidor nao respondeu. Veja $raiz\data\servidor.log" }

Write-Host "`nMapa AnyDesk no ar. Acesse pela rede:" -ForegroundColor Green
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127|169\.254)\.' } | ForEach-Object { Write-Host "  http://$($_.IPAddress):$Porta" }
if (-not $estado.configurado) { Write-Host "Codigo do primeiro acesso: $(Get-Content "$raiz\data\codigo-primeiro-acesso.txt")" -ForegroundColor Yellow }
if (Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public') {
  Write-Warning 'Uma rede deste servidor esta como Publica; nela, o firewall continua bloqueando o acesso.'
}
if ($PastaBackup) { Write-Host "Agora entre no sistema, abra Backup e informe a pasta: $PastaBackup" }
