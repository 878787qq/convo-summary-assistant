# 开发 / CI 验收：只运行 core/tests 的合成测试，绝不访问真实微信数据。
# 用法：powershell -File scripts\verify-wechat-export.ps1
# 预期：53 项通过（原始 48 项 + 事件回调/原子输出新增 5 项）。

[CmdletBinding()]
param(
    [string]$CoreDir = '',
    [string]$WheelsDir = '',
    [string]$BundledPython = '',
    [string]$Python = 'python',
    [string]$VenvPython = ''
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$bundle = Join-Path $repoRoot 'apps\desktop\src-tauri\resources\wechat-export'
if ($CoreDir -eq '') { $CoreDir = Join-Path $bundle 'core' }
if ($WheelsDir -eq '') { $WheelsDir = Join-Path $bundle 'wheels' }
if ($BundledPython -eq '') { $BundledPython = Join-Path $bundle 'python\python.exe' }
if ($VenvPython -eq '') {
    $VenvPython = Join-Path $env:LOCALAPPDATA 'Convo Insight\wechat-export\venv\Scripts\python.exe'
}

if (-not (Test-Path -LiteralPath (Join-Path $CoreDir 'tests\conftest.py'))) {
    throw "未找到合成测试目录：$CoreDir"
}

if (-not (Test-Path -LiteralPath $VenvPython)) {
    $base = $Python
    if (Test-Path -LiteralPath $BundledPython) { $base = $BundledPython }
    $venvDir = Split-Path -Parent (Split-Path -Parent $VenvPython)
    New-Item -ItemType Directory -Path (Split-Path -Parent $venvDir) -Force | Out-Null
    & $base -m venv $venvDir
    if ($LASTEXITCODE -ne 0) { throw '创建独立虚拟环境失败' }
}

& $VenvPython -B -c "import sys,sqlite3; assert sys.version_info >= (3,11); assert hasattr(sqlite3.Connection,'deserialize')"
if ($LASTEXITCODE -ne 0) { throw 'Python 运行时不满足要求（3.11+ 且支持 sqlite3.deserialize）' }

# 全离线安装；--no-index 保证不联网。dev 依赖只用于合成测试。
& $VenvPython -m pip install --no-index --find-links $WheelsDir --only-binary=:all: `
    --disable-pip-version-check -r (Join-Path $CoreDir 'requirements-dev.txt') | Out-Null
if ($LASTEXITCODE -ne 0) { throw '离线安装合成测试依赖失败' }

Write-Output "运行合成测试：$CoreDir\tests（不读取真实微信数据）"
& $VenvPython -B -m pytest -q (Join-Path $CoreDir 'tests') -p no:cacheprovider
if ($LASTEXITCODE -ne 0) { throw '合成测试未全部通过' }

Write-Output '验收通过：合成测试全部通过；开发验证过程未读取真实微信数据。'
