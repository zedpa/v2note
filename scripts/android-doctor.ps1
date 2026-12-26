[CmdletBinding()]
param(
    [switch]$Devices,
    [switch]$Json,
    [switch]$UseSession,
    [string]$JavaHome,
    [string]$SdkRoot
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$toolsRoot = Join-Path (Split-Path $root -Parent) 'v2note-tools'
$android = Join-Path $root 'android'
$androidTools = Join-Path $toolsRoot 'android'
$node = Join-Path $toolsRoot 'node/node_modules/node/bin/node.exe'
$pnpm = Join-Path $toolsRoot 'ci-pnpm10321/node_modules/.bin/pnpm.cmd'
$gradleHome = Join-Path $androidTools 'gradle'
$avdHome = Join-Path $androidTools 'avd'
$androidUserHome = Join-Path $androidTools 'adb-user'
if (-not $JavaHome) {
    $JavaHome = 'E:/jdk-21.0.10+7'
    if ($env:JAVA_HOME -and -not (Test-Path -LiteralPath "$JavaHome/bin/javac.exe")) {
        $JavaHome = $env:JAVA_HOME
    }
}
if (-not $SdkRoot) {
    $SdkRoot = 'F:/Android/Sdk'
    if (-not (Test-Path -LiteralPath "$SdkRoot/platforms/android-36/android.jar")) {
        if ($env:ANDROID_HOME) { $SdkRoot = $env:ANDROID_HOME }
        elseif ($env:ANDROID_SDK_ROOT) { $SdkRoot = $env:ANDROID_SDK_ROOT }
    }
}
$JavaHome = [IO.Path]::GetFullPath($JavaHome)
$SdkRoot = [IO.Path]::GetFullPath($SdkRoot)
$adb = Join-Path $SdkRoot 'platform-tools/adb.exe'
$emulator = Join-Path $SdkRoot 'emulator/emulator.exe'

$nodeVersion = $null
if (Test-Path -LiteralPath $node -PathType Leaf) {
    $nodeVersion = (Get-Item -LiteralPath $node).VersionInfo.ProductVersion
}
$capacitorPath = $null
$capacitorConfig = Select-String -LiteralPath "$android/capacitor.settings.gradle" -Pattern "project\(':capacitor-android'\)\.projectDir\s*=\s*new File\('([^']+)'\)" | Select-Object -First 1
if ($capacitorConfig) {
    $capacitorPath = Join-Path $android $capacitorConfig.Matches[0].Groups[1].Value
}
$wrapperConfig = Select-String -LiteralPath "$android/gradle/wrapper/gradle-wrapper.properties" -Pattern '^distributionUrl=.*/(gradle-(.+)-(bin|all))\.zip$' | Select-Object -First 1
$distribution = $null
$cached = $false
if ($wrapperConfig) {
    $distribution = $wrapperConfig.Matches[0].Groups[1].Value
    $gradleVersion = $wrapperConfig.Matches[0].Groups[2].Value
    $cached = [bool](Get-ChildItem -Path "$gradleHome/wrapper/dists/$distribution/*/$distribution.zip.ok" -File -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath "$($_.DirectoryName)/gradle-$gradleVersion/bin/gradle.bat" -PathType Leaf } |
        Select-Object -First 1)
}
$avds = @(Get-ChildItem -LiteralPath $avdHome -Filter '*.ini' -File -ErrorAction SilentlyContinue |
    Where-Object { Test-Path -LiteralPath "$avdHome/$($_.BaseName).avd/config.ini" -PathType Leaf } |
    Select-Object -ExpandProperty BaseName)

$sdkSetting = 'sdk.dir=' + $SdkRoot.Replace('\', '/')
$gradleArgument = '-Dorg.gradle.java.home=' + $JavaHome
$warnings = @()
$javaProperty = Select-String -LiteralPath "$android/gradle.properties" -Pattern '^\s*org\.gradle\.java\.home\s*[:=]\s*(.*)$' | Select-Object -Last 1
if ($javaProperty -and $javaProperty.Matches[0].Groups[1].Value.Trim().Replace('\\', '\').Replace('\', '/') -ne $JavaHome.Replace('\', '/')) {
    $warnings += 'android/gradle.properties uses a different JDK. Pass gradleJavaHomeArgument in an isolated build.'
}
if (Test-Path -LiteralPath "$android/local.properties" -PathType Leaf) {
    $sdkProperty = Select-String -LiteralPath "$android/local.properties" -Pattern '^\s*sdk\.dir\s*[:=]\s*(.*)$' | Select-Object -Last 1
    if ($sdkProperty -and $sdkProperty.Matches[0].Groups[1].Value.Trim().Replace('\:', ':').Replace('\\', '\').Replace('\', '/') -ne $SdkRoot.Replace('\', '/')) {
        $warnings += 'android/local.properties uses a different SDK. Set sdkDirLine in the isolated build copy.'
    }
}

$session = [ordered]@{
    JAVA_HOME = $JavaHome
    ANDROID_HOME = $SdkRoot
    ANDROID_SDK_ROOT = $SdkRoot
    ANDROID_USER_HOME = $androidUserHome
    ANDROID_AVD_HOME = $avdHome
    GRADLE_USER_HOME = $gradleHome
}
if ($UseSession) {
    foreach ($name in $session.Keys) {
        [Environment]::SetEnvironmentVariable($name, $session[$name], 'Process')
    }
    $toolPaths = @((Split-Path $node -Parent), (Split-Path $pnpm -Parent),
        "$JavaHome/bin", "$SdkRoot/platform-tools", "$SdkRoot/emulator")
    $existingPaths = $env:Path -split ';' | Where-Object { $_ -and $_ -notin $toolPaths }
    $env:Path = ($toolPaths + $existingPaths) -join ';'
}

$counts = $null
$emulatorReady = Test-Path -LiteralPath $emulator -PathType Leaf
$acceleration = 'notChecked'
if ($Devices) {
    if (Test-Path -LiteralPath $adb -PathType Leaf) {
        $process = $null
        try {
            $startInfo = New-Object System.Diagnostics.ProcessStartInfo
            $startInfo.FileName = $adb
            $startInfo.Arguments = 'devices'
            $startInfo.UseShellExecute = $false
            $startInfo.CreateNoWindow = $true
            $startInfo.RedirectStandardOutput = $true
            $startInfo.RedirectStandardError = $true
            $startInfo.EnvironmentVariables['ANDROID_USER_HOME'] = $androidUserHome
            $process = [System.Diagnostics.Process]::Start($startInfo)
            $stdout = $process.StandardOutput.ReadToEndAsync()
            $stderr = $process.StandardError.ReadToEndAsync()
            $process.WaitForExit()
            $output = $stdout.GetAwaiter().GetResult() -split '\r?\n'
            [void]$stderr.GetAwaiter().GetResult()
            if ($process.ExitCode -eq 0) {
                $counts = [ordered]@{ onlinePhysical = 0; onlineEmulator = 0; unauthorized = 0; offline = 0 }
                foreach ($line in $output) {
                    if ($line -match '^(\S+)\s+(device|unauthorized|offline)\s*$') {
                        switch ($Matches[2]) {
                            'device' {
                                if ($Matches[1] -like 'emulator-*') { $counts.onlineEmulator++ }
                                else { $counts.onlinePhysical++ }
                            }
                            'unauthorized' { $counts.unauthorized++ }
                            'offline' { $counts.offline++ }
                        }
                    }
                }
            }
        } catch {
            $counts = $null
        } finally {
            if ($process) { $process.Dispose() }
        }
    }
    if ($null -eq $counts) { $warnings += 'ADB device query could not be completed.' }
    if ($emulatorReady) {
        $acceleration = 'unknown'
        $accelOutput = & {
            # Windows PowerShell can treat native stderr as an error record.
            $ErrorActionPreference = 'Continue'
            & $emulator -accel-check 2>&1
        }
        if (($accelOutput -join "`n") -match '(?m)^\s*accel:\s*(\d+)\b') {
            if ($Matches[1] -eq '0') {
                $acceleration = 'available'
            } else {
                $acceleration = 'unavailable'
                $warnings += 'Android Emulator hardware acceleration is unavailable.'
            }
        }
    }
}

$report = [pscustomobject][ordered]@{
    node = @{ path = $node; version = $nodeVersion; ready = $nodeVersion -match '^22\.' }
    pnpm = @{ path = $pnpm; ready = Test-Path -LiteralPath $pnpm -PathType Leaf }
    capacitorAndroid = @{ path = $capacitorPath; ready = [bool]($capacitorPath -and (Test-Path -LiteralPath "$capacitorPath/build.gradle" -PathType Leaf)) }
    gradleWrapper = @{ distribution = $distribution; cached = $cached; ready = Test-Path -LiteralPath "$android/gradle/wrapper/gradle-wrapper.jar" -PathType Leaf }
    jdk = @{ path = $JavaHome; ready = (Test-Path -LiteralPath "$JavaHome/bin/java.exe" -PathType Leaf) -and (Test-Path -LiteralPath "$JavaHome/bin/javac.exe" -PathType Leaf) }
    sdk36 = @{ path = $SdkRoot; ready = Test-Path -LiteralPath "$SdkRoot/platforms/android-36/android.jar" -PathType Leaf }
    adb = @{ path = $adb; ready = Test-Path -LiteralPath $adb -PathType Leaf }
    emulator = @{ path = $emulator; ready = $emulatorReady; acceleration = $acceleration }
    avds = $avds
    devices = $counts
    sessionApplied = [bool]$UseSession
    sessionEnvironment = $session
    gradleJavaHomeArgument = $gradleArgument
    sdkDirLine = $sdkSetting
    warnings = $warnings
}
if ($Json) { $report | ConvertTo-Json -Depth 5 }
else { $report | Format-List }
