[CmdletBinding()]
param([switch]$Build)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$gatewayRoot = Join-Path $root 'gateway'
$toolsRoot = Join-Path (Split-Path $root -Parent) 'v2note-tools'
$pgStart = Join-Path $toolsRoot 'pg/start.ps1'
$pgConnect = Join-Path $toolsRoot 'pg/connect.ps1'
$gatewayEntry = Join-Path $gatewayRoot 'scripts/start-local.mjs'
$webEntry = Join-Path $root 'scripts/serve-local.mjs'
$nextEntry = Join-Path $root 'node_modules/next/dist/bin/next'
$gatewayUrl = 'http://127.0.0.1:3001'
$webUrl = 'http://127.0.0.1:3347'
$node = Join-Path $toolsRoot 'node/node_modules/node/bin/node.exe'
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
    $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if (-not $nodeCommand) { throw 'Node.js 22 or newer is required. Install it in v2note-tools/node or add node.exe to PATH.' }
    $node = $nodeCommand.Source
}

# Use an allowlist so the web server and build inherit only OS and toolchain settings.
$baseEnvironment = @{}
foreach ($name in @('SystemRoot', 'windir', 'ComSpec', 'PATH', 'PathExt', 'TEMP', 'TMP',
                    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles',
                    'ProgramFiles(x86)', 'ProgramW6432', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE')) {
    $value = [Environment]::GetEnvironmentVariable($name, 'Process')
    if ($null -ne $value) { $baseEnvironment[$name] = $value }
}
$baseEnvironment['PATH'] = "$(Split-Path $node -Parent);$($baseEnvironment['PATH'])"

function Start-NodeProcess {
    param([string]$Directory, [string]$Arguments, [hashtable]$Variables, [switch]$CaptureOutput)

    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $node
    $info.Arguments = $Arguments
    $info.WorkingDirectory = $Directory
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $CaptureOutput.IsPresent
    $info.EnvironmentVariables.Clear()
    foreach ($name in $baseEnvironment.Keys) { $info.EnvironmentVariables[$name] = $baseEnvironment[$name] }
    foreach ($name in $Variables.Keys) { $info.EnvironmentVariables[$name] = $Variables[$name] }
    [System.Diagnostics.Process]::Start($info)
}

function Wait-Http {
    param([string]$Url, [switch]$Health, [System.Diagnostics.Process]$Process)

    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        if ($Process -and $Process.HasExited) {
            throw "Service exited with code $($Process.ExitCode) before $Url became ready."
        }
        try {
            $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -MaximumRedirection 0
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) {
                if (-not $Health -or (($response.Content | ConvertFrom-Json).status -ceq 'ok')) { return }
            }
        } catch {
            # The process may still be starting or waiting for PostgreSQL.
        }
        Start-Sleep -Milliseconds 350
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out waiting for $Url."
}

function Get-ReusableService {
    param([int]$Port, [string]$Entry)

    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object LocalPort -EQ $Port)
    if (-not $listeners.Count) { return }
    foreach ($listener in $listeners) {
        $ownerId = $listener.OwningProcess
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerId"
        $expectedEntry = '(?i)\s' + [regex]::Escape('"' + $Entry + '"') + '$'
        if ($listener.LocalAddress -ne '127.0.0.1' -or $owner.Name -ine 'node.exe' -or
            $owner.CommandLine -notmatch $expectedEntry) {
            throw "Port $Port is occupied by PID $ownerId. Expected this project's loopback Node service."
        }
    }
    Get-Process -Id $listeners[0].OwningProcess
}

$versionProcess = Start-NodeProcess -Directory $root -Arguments '--version' -Variables @{} -CaptureOutput
$version = $versionProcess.StandardOutput.ReadToEnd().Trim()
$versionProcess.WaitForExit()
if ($versionProcess.ExitCode -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) {
    throw "Node.js 22 or newer is required. Checked $node."
}
foreach ($required in @($pgStart, $pgConnect, $gatewayEntry, $webEntry)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Missing local dependency $required." }
}

$mutex = New-Object System.Threading.Mutex($false, 'Local\v2note-local-3001-3347')
$locked = $false
$ready = $false
$startedGateway = $null
$startedWeb = $null
try {
    try { $locked = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Another local launcher is running.' }

    $gateway = Get-ReusableService -Port 3001 -Entry $gatewayEntry
    $web = Get-ReusableService -Port 3347 -Entry $webEntry

    if ($Build) {
        if (-not (Test-Path -LiteralPath $nextEntry -PathType Leaf)) { throw 'Missing Next.js. Install the root package dependencies.' }
        $buildEnvironment = @{
            NEXT_PUBLIC_GATEWAY_URL = 'ws://127.0.0.1:3347'
            NEXT_PUBLIC_GATEWAY_HTTP_URL = $webUrl
            NEXT_PUBLIC_SENTRY_DSN = ''
            SENTRY_DSN = ''
        }
        $buildProcess = Start-NodeProcess -Directory $root -Arguments ('"{0}" build --webpack' -f $nextEntry) -Variables $buildEnvironment
        $buildProcess.WaitForExit()
        if ($buildProcess.ExitCode -ne 0) { throw "Next.js build failed with exit code $($buildProcess.ExitCode)." }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root 'out/index.html') -PathType Leaf)) {
        throw 'Missing out/index.html. Run this launcher with -Build to generate the static export.'
    }

    try { & $pgStart *> $null } catch { throw 'Local PostgreSQL startup failed. Check v2note-tools/pg/server.log.' }
    if (-not $gateway) {
        $rdsNames = @('RDS_HOST', 'RDS_PORT', 'RDS_DATABASE', 'RDS_USER', 'RDS_PASSWORD', 'RDS_SSL')
        $originalRds = @{}
        $databaseEnvironment = @{}
        foreach ($name in $rdsNames) { $originalRds[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
        try {
            foreach ($name in $rdsNames) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
            try { & $pgConnect *> $null } catch { throw 'Could not load PostgreSQL settings from v2note-tools/pg/connect.ps1.' }
            foreach ($name in $rdsNames) {
                $value = [Environment]::GetEnvironmentVariable($name, 'Process')
                if ($null -ne $value) { $databaseEnvironment[$name] = $value }
            }
        } finally {
            foreach ($name in $rdsNames) { [Environment]::SetEnvironmentVariable($name, $originalRds[$name], 'Process') }
        }
        if ($databaseEnvironment.RDS_HOST -cne '127.0.0.1' -or $databaseEnvironment.RDS_PORT -cne '55432' -or
            $databaseEnvironment.RDS_DATABASE -cne 'v2note_local_ready') {
            throw 'connect.ps1 must select 127.0.0.1:55432 and database v2note_local_ready.'
        }
        $startedGateway = Start-NodeProcess -Directory $gatewayRoot -Arguments ('"{0}"' -f $gatewayEntry) -Variables $databaseEnvironment
        $gateway = $startedGateway
    }
    Wait-Http -Url "$gatewayUrl/health" -Health -Process $gateway
    if ((Get-ReusableService -Port 3001 -Entry $gatewayEntry).Id -ne $gateway.Id) {
        throw 'Gateway listener changed during startup.'
    }
    if (-not $web) {
        $startedWeb = Start-NodeProcess -Directory $root -Arguments ('"{0}"' -f $webEntry) -Variables @{}
        $web = $startedWeb
    }
    Wait-Http -Url "$webUrl/health" -Health -Process $web
    Wait-Http -Url "$webUrl/mobile" -Process $web
    if ((Get-ReusableService -Port 3347 -Entry $webEntry).Id -ne $web.Id) {
        throw 'Web listener changed during startup.'
    }
    $ready = $true
    Write-Output "Web $webUrl/mobile"
    Write-Output "Gateway $gatewayUrl/health"
} finally {
    if (-not $ready) {
        foreach ($process in @($startedWeb, $startedGateway)) {
            if ($process -and -not $process.HasExited) {
                try {
                    $process.Kill()
                    [void]$process.WaitForExit(5000)
                } catch [System.InvalidOperationException] { }
            }
        }
    }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
