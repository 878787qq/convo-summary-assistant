$env:TAURI_SIGNING_PRIVATE_KEY = "C:\Users\Administrator\.tauri\convo-insight.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "convo-insight-update"

$pnpm = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $pnpm) {
  Write-Error "pnpm was not found. Install Node.js then run: npm install -g pnpm@9, or run this script from the CodeBuddy integrated terminal."
  exit 1
}

& $pnpm.Source package:desktop
