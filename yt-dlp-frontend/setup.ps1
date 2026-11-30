[CmdletBinding()]
param(
    [string]$YtDlp,
    [string]$Ffmpeg,
    [string]$Deno,
    [switch]$BuildOnly
)

$ErrorActionPreference = 'Stop'
$hostName = 'local.tools.yt_dlp_frontend'
$build = Join-Path $PSScriptRoot '.build'
$native = Join-Path $build 'native'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Resolve-Executable([string]$Name, [string]$Override) {
    if ($Override) {
        $source = $Override
    } else {
        $command = Get-Command "$Name.exe" -CommandType Application -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if (-not $command) {
            throw "$Name.exe is not on PATH. Pass its path explicitly (see README.md)."
        }
        $source = $command.Source
    }
    $file = Get-Item -LiteralPath $source
    $target = @($file.Target)[0]
    if ($target -and (Test-Path -LiteralPath $target -PathType Leaf)) {
        $file = Get-Item -LiteralPath $target
    }
    if ($file.PSIsContainer -or $file.Extension -ne '.exe') {
        throw "Expected a Windows executable for $Name. Received $source"
    }
    return $file.FullName
}

function Write-JsonFile([string]$Path, [hashtable]$Value) {
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 4), $utf8)
}

$toolPaths = @{
    YtDlp = Resolve-Executable 'yt-dlp' $YtDlp
    Ffmpeg = Resolve-Executable 'ffmpeg' $Ffmpeg
    Deno = Resolve-Executable 'deno' $Deno
}

$frameworkRoot = Join-Path $env:WINDIR 'Microsoft.NET'
$compiler = Join-Path $frameworkRoot 'Framework64/v4.0.30319/csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $compiler = Join-Path $frameworkRoot 'Framework/v4.0.30319/csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler)) {
    throw 'The .NET Framework 4.x C# compiler is required.'
}

New-Item -ItemType Directory -Force -Path $native | Out-Null
$sourceFiles = @('native/Host.cs', 'native/FolderPicker.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
$sourceId = (Get-FileHash -LiteralPath $sourceFiles -Algorithm SHA256 |
    ForEach-Object { $_.Hash.Substring(0, 16).ToLowerInvariant() }) -join '-'
$hostExe = Join-Path $native "yt-dlp-frontend-host-$sourceId.exe"
if (-not (Test-Path -LiteralPath $hostExe -PathType Leaf)) {
    & $compiler /nologo /target:winexe /codepage:65001 /r:System.Web.Extensions.dll "/out:$hostExe" @sourceFiles
    if ($LASTEXITCODE -ne 0) { throw 'Native host compilation failed.' }
}
Write-JsonFile (Join-Path $native 'tools.json') $toolPaths

$extensions = @{
    chrome = @{
        registry = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"
        access = @{ allowed_origins = @('chrome-extension://jhnmfgldkckleiekmkkndohjaajjnocf/') }
    }
    firefox = @{
        registry = "HKCU:\Software\Mozilla\NativeMessagingHosts\$hostName"
        access = @{ allowed_extensions = @('yt-dlp-frontend@local.tools') }
    }
}

foreach ($browser in @('chrome', 'firefox')) {
    $extension = Join-Path $build $browser
    New-Item -ItemType Directory -Force -Path $extension | Out-Null
    Get-ChildItem -File -LiteralPath (Join-Path $PSScriptRoot 'extension') |
        Copy-Item -Destination $extension -Force
    $manifestSource = Join-Path $PSScriptRoot "manifests/$browser.json"
    Copy-Item -LiteralPath $manifestSource -Destination (Join-Path $extension 'manifest.json') -Force

    $manifest = @{
        name = $hostName
        description = 'yt-dlp Downloader'
        path = $hostExe
        type = 'stdio'
    } + $extensions[$browser].access
    $manifestPath = Join-Path $native "$browser.json"
    Write-JsonFile $manifestPath $manifest
    if (-not $BuildOnly) {
        $registry = $extensions[$browser].registry
        New-Item -Path $registry -Force | Out-Null
        Set-Item -LiteralPath $registry -Value $manifestPath
    }
    Write-Output "$browser extension: $extension"
}
