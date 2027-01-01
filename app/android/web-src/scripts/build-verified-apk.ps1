[CmdletBinding()]
param([string]$SdkPath, [string]$SignerSha256, [switch]$Online)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'apk-verification-lib.ps1')

try {
    $customSigner = [bool]$SignerSha256
    $SignerSha256 = Get-NoriExpectedSigner -Override $SignerSha256
    $webRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
    $androidRoot = [IO.Path]::GetFullPath((Join-Path $webRoot '..'))
    # Resolve requirements before doing a potentially long build.
    $tools = Find-NoriAndroidTools -SdkPath $SdkPath -AndroidRoot $androidRoot
    $identity = Get-NoriReleaseIdentity (Join-Path $androidRoot 'app/build.gradle')
    if (-not $noriWindows -and -not $customSigner -and -not (Test-Path -LiteralPath (Join-Path $androidRoot 'keystore.properties') -PathType Leaf)) {
        throw 'Release signing is not configured. Restore the release key and app/android/keystore.properties locally.'
    }
    $gradleArgs = @('--no-daemon', 'assembleRelease')
    if ($Online) {
        $wrapper = if ($noriWindows) { 'gradlew.bat' } else { 'gradlew' }
        $gradle = Join-Path $androidRoot $wrapper
    } else {
        # Invoking the wrapper with --offline can still download the distribution.
        $wrapperText = [IO.File]::ReadAllText((Join-Path $androidRoot 'gradle/wrapper/gradle-wrapper.properties'))
        $distribution = [regex]::Match($wrapperText, '(?m)^distributionUrl=.*?/(gradle-([0-9.]+)-(?:bin|all))\.zip\s*$')
        if (-not $distribution.Success) { throw 'Cannot determine a supported release Gradle wrapper distribution.' }
        $gradleUserDir = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { Join-Path ([Environment]::GetFolderPath('UserProfile')) '.gradle' }
        $cacheDir = Join-Path $gradleUserDir ('wrapper/dists/' + $distribution.Groups[1].Value)
        $gradleName = if ($noriWindows) { 'gradle.bat' } else { 'gradle' }
        $gradleRelative = 'gradle-' + $distribution.Groups[2].Value + '/bin/' + $gradleName
        $cached = @(Get-ChildItem -LiteralPath $cacheDir -Directory -ErrorAction SilentlyContinue | Sort-Object Name | Where-Object {
            (Test-Path -LiteralPath (Join-Path $_.FullName $gradleRelative) -PathType Leaf) -and
            @(Get-ChildItem -LiteralPath $_.FullName -Filter '*.zip.ok' -File -ErrorAction SilentlyContinue).Count -gt 0
        })
        if ($cached.Count -eq 0) { throw 'The configured Gradle wrapper is not cached. Run pnpm build:apk --online once or provision the cache first.' }
        $gradle = Join-Path $cached[0].FullName $gradleRelative
        $gradleArgs = @('--offline') + $gradleArgs
    }
    $apk = Join-Path $androidRoot "app/build/outputs/apk/release/NoriDroid-$($identity.versionName)-release.apk"
    Push-Location $webRoot
    try {
        & pnpm build
        if ($LASTEXITCODE -ne 0) { throw "Web build failed (exit $LASTEXITCODE); Android packaging was not started." }
    } finally { Pop-Location }
    Push-Location $androidRoot
    try {
        if ($noriWindows) { & $gradle @gradleArgs }
        else {
            $env:ANDROID_HOME = $tools.Sdk
            $env:ANDROID_SDK_ROOT = $tools.Sdk
            & sh $gradle @gradleArgs
        }
        if ($LASTEXITCODE -ne 0) { throw "Android packaging failed (exit $LASTEXITCODE); no successful package is reported." }
    } finally { Pop-Location }
    if (-not (Test-Path -LiteralPath $apk -PathType Leaf)) { throw "Expected release output missing: $apk" }
    & (Join-Path $PSScriptRoot 'verify-apk.ps1') -ApkPath $apk -SdkPath $tools.Sdk -SignerSha256 $SignerSha256
    if ($LASTEXITCODE -ne 0) { throw 'Built APK failed verification.' }
} catch {
    Write-Error "Verified build failed: $($_.Exception.Message)"
    exit 1
}
