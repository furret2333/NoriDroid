[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('build', 'verify', 'check-release')][string]$Action,
    [string]$ApkPath
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'apk-verification-lib.ps1')

# Do not invoke the wrapper when offline: it may try to download its own distribution first.
function Get-OfflineSmokeGradle {
    param([string]$AndroidRoot)
    $wrapper = [IO.File]::ReadAllText((Join-Path $AndroidRoot 'gradle/wrapper/gradle-wrapper.properties'))
    $dist = [regex]::Match($wrapper, '(?m)^distributionUrl=.*?/(gradle-([0-9.]+)-(?:bin|all))\.zip\s*$')
    if (-not $dist.Success) { throw 'Unsupported Gradle wrapper distribution.' }
    $homeDir = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { Join-Path ([Environment]::GetFolderPath('UserProfile')) '.gradle' }
    $cache = Join-Path $homeDir ('wrapper/dists/' + $dist.Groups[1].Value)
    $exe = if ($noriWindows) { 'gradle.bat' } else { 'gradle' }
    foreach ($directory in (Get-ChildItem -LiteralPath $cache -Directory -ErrorAction SilentlyContinue | Sort-Object Name)) {
        $bin = Join-Path $directory.FullName ('gradle-' + $dist.Groups[2].Value + '/bin/' + $exe)
        if ((Test-Path -LiteralPath $bin -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $directory.FullName ($dist.Groups[1].Value + '.zip.ok')) -PathType Leaf)) {
            return $bin
        }
    }
    throw 'The configured Gradle distribution must be cached before running the offline smoke command.'
}

function Get-SmokeSigner {
    param([string]$AndroidRoot, [string]$Gradle, [bool]$Build)
    $tasks = @('--offline', '--no-daemon', '--console=plain', '--quiet')
    if ($Build) { $tasks += ':app:assembleSmoke' }
    $tasks += ':app:smokeVerificationInfo'
    Push-Location $AndroidRoot
    try {
        # Capture tool chatter. Never include keystore locations or signer details in reports.
        if ($noriWindows) { $lines = @(& $Gradle @tasks) }
        else { $lines = @(& sh $Gradle @tasks) }
        if ($LASTEXITCODE -ne 0) { throw 'Offline Gradle smoke task failed. Check the SDK, dependency cache and local Android debug signing configuration.' }
    } finally { Pop-Location }
    $proof = @($lines | Where-Object { $_ -cmatch '^NORI_SMOKE_CERT=[0-9a-fA-F]{64}$' })
    if ($proof.Count -ne 1) { throw 'Missing or ambiguous local debug signer.' }
    $fingerprint = $proof[0].Substring('NORI_SMOKE_CERT='.Length).ToUpperInvariant()
    if ($fingerprint -ceq (Get-NoriExpectedSigner)) { throw 'The release certificate cannot be used for smoke builds.' }
    return $fingerprint
}

function Assert-SmokeManifest {
    param([string]$Badging, [string]$Manifest, [bool]$Smoke)
    if ($Badging -cnotmatch "(?m)^launchable-activity: name='com\.noridroid\.MainActivity'(?:\s|$)") {
        throw 'Unexpected launcher activity.'
    }
    $debug = $Badging -cmatch '(?m)^application-debuggable\s*$'
    $attribute = [regex]::Matches($Manifest, '(?m)^\s*A: android:debuggable(?:\(0x[0-9a-fA-F]+\))?=\(type 0x12\)0x([0-9a-fA-F]+)\s*$')
    $app = $Manifest -cmatch '(?m)^\s*A: android:name(?:\(0x[0-9a-fA-F]+\))?="com\.noridroid\.SmokeApplication"'
    if ($Smoke) {
        if (-not $debug -or -not $app -or $attribute.Count -ne 1 -or
            [Convert]::ToUInt32($attribute[0].Groups[1].Value, 16) -eq 0) {
            throw 'The smoke APK must be debuggable and use SmokeApplication.'
        }
    } else {
        if ($debug -or $app -or ($Manifest -cmatch 'android:debuggable' -and
            ($attribute.Count -ne 1 -or [Convert]::ToUInt32($attribute[0].Groups[1].Value, 16) -ne 0))) {
            throw 'The release APK must not be debuggable or include SmokeApplication.'
        }
    }
}

try {
    $web = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
    $android = [IO.Path]::GetFullPath((Join-Path $web '..'))
    $tools = Find-NoriAndroidTools -AndroidRoot $android
    $identity = Get-NoriReleaseIdentity (Join-Path $android 'app/build.gradle')
    if ($identity.applicationId -cne 'com.noridroid') { throw 'Unexpected application namespace.' }
    $smoke = $Action -ne 'check-release'
    if ($smoke) { $identity.applicationId = 'com.noridroid.smoke' }
    if ($Action -eq 'build') {
        if ($ApkPath) { throw 'The output location is fixed for smoke builds.' }
        $ApkPath = Join-Path $android "app/build/outputs/apk/smoke/NoriDroid-$($identity.versionName)-smoke.apk"
    } elseif (-not $ApkPath -or -not [IO.Path]::IsPathRooted($ApkPath) -or -not (Test-Path -LiteralPath $ApkPath -PathType Leaf)) {
        throw 'Provide an absolute path to the APK.'
    }
    if ($smoke) {
        $env:ANDROID_HOME = $tools.Sdk
        $env:ANDROID_SDK_ROOT = $tools.Sdk
        $gradle = Get-OfflineSmokeGradle $android
        if ($Action -eq 'build') {
            Push-Location $web
            try {
                & pnpm build
                if ($LASTEXITCODE -ne 0) { throw 'Web build failed. Android packaging was not started.' }
            } finally { Pop-Location }
        }
        $expectedSigner = Get-SmokeSigner $android $gradle ($Action -eq 'build')
    }
    if (-not (Test-Path -LiteralPath $ApkPath -PathType Leaf)) { throw 'Expected APK output is missing.' }
    $apk = (Resolve-Path -LiteralPath $ApkPath).ProviderPath
    $badging = @(& $tools.Aapt dump badging $apk)
    if ($LASTEXITCODE -ne 0) { throw 'aapt could not read package identity.' }
    $manifest = @(& $tools.Aapt dump xmltree $apk AndroidManifest.xml)
    if ($LASTEXITCODE -ne 0) { throw 'aapt could not read AndroidManifest.xml.' }
    $badgingText = $badging -join [Environment]::NewLine
    $actual = Get-NoriApkIdentity $badgingText
    Assert-NoriApkIdentity -Actual $actual -Expected $identity
    Assert-SmokeManifest $badgingText ($manifest -join [Environment]::NewLine) $smoke
    if (-not $smoke) {
        [pscustomobject]@{ releaseDebugCheck = $true; applicationId = $actual.applicationId; debuggable = $false } | ConvertTo-Json
        exit 0
    }
    $files = Test-NoriApkWebAssets $apk (Join-Path $android 'app/src/main/assets/web')
    $signature = @(& $tools.ApkSigner verify --verbose --print-certs $apk)
    if ($LASTEXITCODE -ne 0) { throw 'apksigner could not verify the smoke APK.' }
    $signers = @([regex]::Matches(($signature -join [Environment]::NewLine), '(?m)^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})\s*$') |
        ForEach-Object { $_.Groups[1].Value.ToUpperInvariant() })
    if ($signers.Count -ne 1) { throw 'A single local Android debug signer is required.' }
    Assert-NoriApkSigner -Fingerprints $signers -Expected $expectedSigner
    [pscustomobject]@{
        ok = $true
        apk = $apk
        sha256 = Get-NoriFileHash $apk
        applicationId = $actual.applicationId
        versionName = $actual.versionName
        versionCode = $actual.versionCode
        debuggable = $true
        localDebugSignerVerified = $true
        webFiles = $files
    } | ConvertTo-Json
} catch {
    Write-Error "Smoke APK command failed: $($_.Exception.Message)"
    exit 1
}
