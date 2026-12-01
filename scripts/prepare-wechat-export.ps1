# 构建期（CI / 打包机）离线资源准备脚本。
# 它只做三件事：同步 core/、下载离线 wheel、随包内置完整 CPython 3.11+。
# 运行时绝不联网、绝不写 Program Files、也不需要用户自己安装 Python。
# 该脚本不读取微信数据库、密钥或聊天正文。

[CmdletBinding()]
param(
    # 需要刷新导出核心时，指向 wechat-export-integration/core；留空则保留已随包的 core。
    [string]$IntegrationSource = '',
    # 打包机上已有的完整 CPython 3.11+ 安装目录（含 python.exe / Lib / DLLs）。
    [string]$PythonDir = '',
    # 本地已下载的 NuGet python 包（.nupkg），避免重复下载。
    [string]$PythonPackagePath = '',
    # 从 NuGet 下载官方完整 CPython 布局。
    [switch]$DownloadPython,
    # 跳过 wheel 下载（已有离线 wheel 时使用）。
    [switch]$SkipWheels,
    # 是否顺带运行合成测试验收。
    [switch]$Verify,
    [string]$PythonVersion = '3.11.9',
    [string]$ExpectedSha256 = '9283876d58c017e0e846f95b490da3bca0fc0a6ee1134b2870677cfb7eec3c67'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$bundle = Join-Path $repoRoot 'apps\desktop\src-tauri\resources\wechat-export'
$core = Join-Path $bundle 'core'
$wheels = Join-Path $bundle 'wheels'
$pythonBundle = Join-Path $bundle 'python'

New-Item -ItemType Directory -Path $bundle -Force | Out-Null
New-Item -ItemType Directory -Path $pythonBundle -Force | Out-Null

# 1) 同步只读的导出核心源码（不含任何聊天数据、密钥或数据库）。
if ($IntegrationSource -ne '') {
    $sourceCore = Join-Path $IntegrationSource 'core'
    if (-not (Test-Path -LiteralPath (Join-Path $sourceCore 'scripts\export_wechat.py'))) {
        throw "未找到 core/scripts/export_wechat.py：$sourceCore"
    }
    Copy-Item -Path (Join-Path $sourceCore '*') -Destination $core -Recurse -Force
    Write-Output "core 已同步：$core"
} elseif (-not (Test-Path -LiteralPath (Join-Path $core 'scripts\export_wechat.py'))) {
    throw '缺少随包 core，请用 -IntegrationSource 指向 wechat-export-integration。'
}

# 2) 离线 wheel：生产 + 测试依赖，并补齐 CPython 3.11 (win_amd64/cp311) 专用轮子。
if (-not $SkipWheels) {
    New-Item -ItemType Directory -Path $wheels -Force | Out-Null
    & python -m pip download --only-binary=:all: --dest $wheels -r (Join-Path $core 'requirements-dev.txt')
    if ($LASTEXITCODE -ne 0) { throw '下载测试/生产依赖 wheel 失败' }
    & python -m pip download --only-binary=:all: --no-deps --dest $wheels `
        --platform win_amd64 --python-version 311 --implementation cp --abi cp311 `
        'zstandard==0.25.0' 'PyYAML>=6,<7'
    if ($LASTEXITCODE -ne 0) { throw '下载 cp311 平台 wheel 失败' }
    Write-Output "离线 wheel 已就位：$wheels"
}

# 3) 内置完整 CPython 布局（支持 python -m venv 与 sqlite3.deserialize）。
if ($PythonDir -ne '') {
    if (-not (Test-Path -LiteralPath (Join-Path $PythonDir 'python.exe'))) { throw "PythonDir 缺少 python.exe：$PythonDir" }
    Copy-Item -Path (Join-Path $PythonDir '*') -Destination $pythonBundle -Recurse -Force
    Write-Output "已随包内置 Python（来自 $PythonDir）"
} elseif ($DownloadPython -or $PythonPackagePath -ne '') {
    $package = $PythonPackagePath
    if ($package -eq '') {
        $package = Join-Path $env:TEMP "python.$PythonVersion.nupkg"
        $url = "https://www.nuget.org/api/v2/package/python/$PythonVersion"
        Invoke-WebRequest -Uri $url -OutFile $package -UseBasicParsing
    }
    $hash = (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ExpectedSha256 -ne '' -and $hash -ne $ExpectedSha256.ToLowerInvariant()) {
        throw "Python 包 SHA256 不匹配：期望 $ExpectedSha256，实际 $hash"
    }
    $zipCopy = Join-Path $env:TEMP "python.$PythonVersion.staged.zip"
    Copy-Item -LiteralPath $package -Destination $zipCopy -Force
    $expanded = Join-Path $env:TEMP "python.$PythonVersion.extracted"
    Expand-Archive -LiteralPath $zipCopy -DestinationPath $expanded -Force
    $tools = Join-Path $expanded 'tools'
    if (-not (Test-Path -LiteralPath (Join-Path $tools 'python.exe'))) { throw 'NuGet 包中未找到 tools/python.exe' }
    Copy-Item -Path (Join-Path $tools '*') -Destination $pythonBundle -Recurse -Force
    Write-Output "已随包内置 CPython $PythonVersion（SHA256 $hash）"
} else {
    Write-Output '注意：未内置 Python。开发态会回落到本机解释器；正式打包请加 -DownloadPython 或 -PythonDir。'
}

# 4) 校验随包解释器的运行时能力。
$bundledExe = Join-Path $pythonBundle 'python.exe'
if (Test-Path -LiteralPath $bundledExe) {
    & $bundledExe -B -c "import sys,sqlite3; assert sys.version_info >= (3,11); assert hasattr(sqlite3.Connection,'deserialize')"
    if ($LASTEXITCODE -ne 0) { throw '随包 Python 不满足 3.11+ / sqlite3.deserialize 要求' }
    Write-Output '随包 Python 运行时检查通过。'
}

if ($Verify) {
    & (Join-Path $PSScriptRoot 'verify-wechat-export.ps1') -BundledPython $bundledExe
    if ($LASTEXITCODE -ne 0) { throw '合成测试未通过' }
}

Write-Output '资源准备完成；未访问任何真实微信数据。'
