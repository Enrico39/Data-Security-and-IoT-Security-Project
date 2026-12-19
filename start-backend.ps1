<#
.SYNOPSIS
Avvio rapido dello stack lato PC su Windows (PowerShell / CMD nativo, senza WSL):
  1. Container Docker (Mosquitto + MongoDB + Hyperledger Besu, con mTLS automatico se attivo in .env)
  2. Attesa della prontezza di Mosquitto, MongoDB e Besu JSON-RPC
  3. Raccolta del registro accessi amministratori ogni 15 minuti (disattivabile con -NoAdminLog)
  4. Dashboard Auditor React/Vite (http://127.0.0.1:5173, disattivabile con -NoFrontend)
  5. Backend Node.js in primo piano (Ctrl+C ferma backend, dashboard e raccolta)

.EXAMPLE
  .\start-backend.bat                # Avvia Docker + registro admin + Dashboard + Backend (consigliato, bypassa ExecutionPolicy)
  .\start-backend.bat -NoFrontend    # Senza dashboard
  .\start-backend.bat -NoAdminLog    # Senza raccolta del registro admin
  .\start-backend.bat -Stop          # Ferma i container Docker (mantiene i dati nei volumi)
#>

param(
    [switch]$NoFrontend,
    [switch]$NoAdminLog,
    [switch]$Stop,
    [switch]$Help
)

$ErrorActionPreference = "Stop"

if ($Help) {
    Write-Host "Uso:"
    Write-Host "  .\start-backend.bat                # Avvia Docker + registro admin + Dashboard + Backend"
    Write-Host "  .\start-backend.bat -NoFrontend    # Senza dashboard"
    Write-Host "  .\start-backend.bat -NoAdminLog    # Senza raccolta del registro admin"
    Write-Host "  .\start-backend.bat -Stop          # Ferma i container Docker (mantiene i dati nei volumi)"
    exit 0
}

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $RootDir "backend"
$FrontendDir = Join-Path $RootDir "frontend"
$EnvFile = Join-Path $BackendDir ".env"

# 1. Controllo Docker e .env
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Error "Docker non trovato nel PATH. Installa e apri Docker Desktop."
    exit 1
}

docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Error "Il demone Docker non e attivo. Apri Docker Desktop e riprova."
    exit 1
}

if (-not (Test-Path $EnvFile)) {
    Write-Error "Manca $EnvFile. Segui prima 'Prima configurazione' in backend/README.md."
    exit 1
}

# Rileva mTLS da backend/.env senza stampare segreti
$UseMtls = [bool](Select-String -Path $EnvFile -Pattern '^MQTT_URL=mqtts://' -Quiet)
$ComposeArgs = @("compose", "-f", "docker-compose.yml")
$MqttPort = 1884
if ($UseMtls -and (Test-Path (Join-Path $BackendDir "docker-compose.mtls.yml"))) {
    $ComposeArgs += @("-f", "docker-compose.mtls.yml")
    $MqttPort = 8883
}

if ($Stop) {
    Write-Host "==> Arresto container Docker (i dati nei volumi vengono mantenuti)..."
    Push-Location $BackendDir
    try {
        & docker @ComposeArgs stop
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }
    Write-Host "Fatto."
    exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue) -or -not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js/npm non trovati nel PATH (richiesto Node >= 22)."
    exit 1
}

if (-not (Test-Path (Join-Path $BackendDir "node_modules"))) {
    Write-Error "Dipendenze backend mancanti. Esegui: cd backend; npm ci --ignore-scripts"
    exit 1
}

# Con mTLS il broker richiede la lista di revoca dei certificati (crl.pem).
if ($UseMtls -and -not (Test-Path (Join-Path $BackendDir "infra\mosquitto\certs\crl.pem"))) {
    Write-Error "Manca backend\infra\mosquitto\certs\crl.pem. Generala una volta da WSL, nella cartella backend: bash scripts/pki-mtls.sh crl"
    exit 1
}

# 2. Avvio container Docker
if ($UseMtls) {
    Write-Host "==> Avvio Docker (Mosquitto mTLS :8883, MongoDB :27018, Besu :8545)..."
} else {
    Write-Host "==> Avvio Docker (Mosquitto :1884, MongoDB :27018, Besu :8545)..."
}

Push-Location $BackendDir
try {
    & docker @ComposeArgs up -d
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

# 3. Attesa prontezza servizi
function Wait-TcpPort {
    param([string]$Name, [int]$Port, [int]$Retries = 30)
    for ($i = 0; $i -lt $Retries; $i++) {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $async = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
            if ($async.AsyncWaitHandle.WaitOne(1000, $false) -and $client.Connected) {
                $client.EndConnect($async)
                Write-Host "    [OK] $Name pronto su 127.0.0.1:$Port"
                return
            }
        } catch {
        } finally {
            $client.Close()
        }
        Start-Sleep -Seconds 1
    }
    Write-Error "Timeout in attesa di $Name su 127.0.0.1:$Port"
    exit 1
}

function Wait-Besu {
    param([int]$Retries = 45)
    $body = '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}'
    for ($i = 0; $i -lt $Retries; $i++) {
        try {
            $resp = Invoke-RestMethod -Uri "http://127.0.0.1:8545" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 2
            if ($null -ne $resp.result) {
                Write-Host "    [OK] Besu JSON-RPC pronto su http://127.0.0.1:8545"
                return
            }
        } catch {
        }
        Start-Sleep -Seconds 1
    }
    Write-Error "Timeout in attesa di Besu su http://127.0.0.1:8545"
    exit 1
}

Write-Host "==> Attesa prontezza servizi..."
Wait-TcpPort -Name "Mosquitto" -Port $MqttPort
Wait-TcpPort -Name "MongoDB" -Port 27018
Wait-Besu

# 4. Processi in background: raccolta del registro admin e dashboard
# Il registro degli accessi degli amministratori e' un processo separato dal
# backend, perche' leggere log ed eventi di Docker equivale a pieni poteri.
$AdminLogProc = $null
if (-not $NoAdminLog) {
    $AdminOut = Join-Path $env:TEMP "ac-admin-log.log"
    $AdminErr = Join-Path $env:TEMP "ac-admin-log.err.log"
    Write-Host "==> Avvio raccolta registro accessi admin ogni 15 minuti (log: $AdminOut)..."
    $AdminLogProc = Start-Process -FilePath "node" `
        -ArgumentList "--env-file=.env", "scripts/admin-access-log.js", "--watch", "15" `
        -WorkingDirectory $BackendDir `
        -RedirectStandardOutput $AdminOut `
        -RedirectStandardError $AdminErr `
        -WindowStyle Hidden `
        -PassThru
}

# La dashboard serve se esistono utenti nominativi o il token unico.
$FrontendProc = $null
$HasAuditorToken = [bool](Select-String -Path $EnvFile -Pattern '^API_AUDITOR_TOKEN=.+' -Quiet)
$HasUsers = Test-Path (Join-Path $BackendDir "infra\api-users.json")

if (-not $NoFrontend) {
    if (-not $HasAuditorToken -and -not $HasUsers) {
        Write-Host "==> Avviso: nessun utente della dashboard (npm run api-user) e API_AUDITOR_TOKEN assente, salto avvio dashboard."
    } elseif (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
        Write-Host "==> Avviso: dipendenze frontend mancanti (cd frontend; npm ci --ignore-scripts), salto avvio dashboard."
    } else {
        $LogOut = Join-Path $env:TEMP "ac-frontend.log"
        $LogErr = Join-Path $env:TEMP "ac-frontend.err.log"
        Write-Host "==> Avvio Dashboard Auditor in background (http://127.0.0.1:5173)..."
        $FrontendProc = Start-Process -FilePath "cmd.exe" `
            -ArgumentList "/c", "npm run dev -- --host 127.0.0.1" `
            -WorkingDirectory $FrontendDir `
            -RedirectStandardOutput $LogOut `
            -RedirectStandardError $LogErr `
            -WindowStyle Hidden `
            -PassThru
    }
}

# 5. Avvio Backend Node.js in primo piano
Write-Host "==> Avvio Backend Node.js (API su http://127.0.0.1:3001) - premi Ctrl+C per fermare."
Write-Host ""

Push-Location $BackendDir
try {
    npm start
} finally {
    Pop-Location
    if ($null -ne $AdminLogProc -and -not $AdminLogProc.HasExited) {
        Write-Host ""
        Write-Host "==> Chiusura raccolta registro admin..."
        & taskkill /PID $AdminLogProc.Id /T /F *> $null
    }
    if ($null -ne $FrontendProc -and -not $FrontendProc.HasExited) {
        Write-Host ""
        Write-Host "==> Chiusura dashboard frontend..."
        & taskkill /PID $FrontendProc.Id /T /F *> $null
    }
    Write-Host "==> Backend fermato. Per fermare anche Docker esegui: .\start-backend.bat -Stop"
}
