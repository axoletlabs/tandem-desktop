$ErrorActionPreference = 'Stop'

$version = 'build-20261004-3'
$archiveName = 'libmpv-e470f8986e-windows-x64.zip'
$releaseUrl = "https://github.com/peschuster/libmpv-build/releases/download/$version"
$archiveSha256 = 'd9b014fdbdd56830c835dc2eae360ee8e1b188160cdc4141bd816317c6fc9e91'
$sourceArchive = 'libmpv-e470f8986e-windows-x64-sources.tar.gz'

$scratch = Join-Path $PSScriptRoot 'target/libmpv-download'
$archive = Join-Path $scratch $archiveName
$expanded = Join-Path $scratch 'expanded'
$destination = Join-Path $PSScriptRoot 'lib'

New-Item -ItemType Directory -Force $scratch | Out-Null
if (-not (Test-Path -LiteralPath $archive) -or
    (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveSha256) {
    Invoke-WebRequest -Uri "$releaseUrl/$archiveName" -OutFile $archive -MaximumRetryCount 3 -RetryIntervalSec 3
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveSha256) {
    throw 'The downloaded libmpv archive did not match its SHA-256 checksum.'
}

Expand-Archive -LiteralPath $archive -DestinationPath $expanded -Force
New-Item -ItemType Directory -Force $destination | Out-Null
Copy-Item -LiteralPath (Join-Path $expanded 'mpv-2.dll') -Destination (Join-Path $destination 'libmpv-2.dll') -Force
Copy-Item -LiteralPath (Join-Path $expanded 'LICENSES') -Destination $destination -Recurse -Force
@"
Tandem uses libmpv and FFmpeg under the GNU LGPL version 2.1 or later.
See LICENSES for their licences and the notices for the linked libraries.

Build information and original Windows x64 binary archive
$releaseUrl/$archiveName

Corresponding source for libmpv, FFmpeg and their linked libraries
$releaseUrl/$sourceArchive

You can use a compatible build by replacing libmpv-2.dll in this folder.

$(Get-Content -LiteralPath (Join-Path $expanded 'BUILD-INFO.txt') -Raw)
"@ | Set-Content -LiteralPath (Join-Path $destination 'libmpv-notice.txt') -Encoding utf8
