# Prompts for production secrets with hidden input and sends them to Fly.io.
# Values never appear on screen, in shell history or in this repository.
# Leave a prompt empty to skip that secret.
# -NewSessionSecret also generates a fresh random SESSION_SECRET (needed on a
# new app; on an existing one it signs everybody out).
param([string]$App = 'model-hive-api-2', [switch]$NewSessionSecret)

$ErrorActionPreference = 'Stop'
$names = @('ALLOWED_EMAILS', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'CEREBRAS_API_KEY', 'GOOGLE_AI_API_KEY', 'TAVILY_API_KEY', 'BRAVE_SEARCH_API_KEY')
$lines = New-Object System.Collections.Generic.List[string]

if ($NewSessionSecret) {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $lines.Add('SESSION_SECRET=' + (($bytes | ForEach-Object { $_.ToString('x2') }) -join ''))
  Write-Host 'SESSION_SECRET: generated (not shown).'
}

foreach ($name in $names) {
  $secure = Read-Host -AsSecureString "$name (Enter = skip)"
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  if ($value) { $lines.Add("$name=$value") }
  Remove-Variable value -ErrorAction SilentlyContinue
}

if ($lines.Count -eq 0) { Write-Host 'Nothing to set.'; exit 0 }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("fly-secrets-" + [guid]::NewGuid() + '.env')
try {
  [IO.File]::WriteAllText($tmp, ($lines -join "`n") + "`n", (New-Object System.Text.UTF8Encoding $false))
  cmd /c "flyctl secrets import --app $App < `"$tmp`""
  if ($LASTEXITCODE -ne 0) { throw "flyctl secrets import failed ($LASTEXITCODE)" }
  Write-Host "Set $($lines.Count) secret(s) on $App. Fly restarts the machine automatically."
} finally {
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  $lines.Clear()
}
