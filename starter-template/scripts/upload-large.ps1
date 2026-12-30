param(
  [Parameter(Mandatory = $true)]
  [string]$FilePath,
  [string]$VpsOrderId = ""
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if (-not (Test-Path -LiteralPath $FilePath)) {
  throw "Khong tim thay file: $FilePath"
}

$resolvedFile = (Resolve-Path -LiteralPath $FilePath).Path
$fileInfo = Get-Item -LiteralPath $resolvedFile
$maxBytes = 80 * 1024 * 1024
if ($fileInfo.Length -le 0) {
  throw "File rong: $resolvedFile"
}
if ($fileInfo.Length -gt $maxBytes) {
  throw "File vuot qua gioi han 80MB ($($fileInfo.Length) bytes)."
}

$envFile = Join-Path (Split-Path -Parent $PSScriptRoot) ".env.local"
$apiBase = $env:NEVPS_API_BASE_URL
$token = $env:NEVPS_MCP_TOKEN

if (Test-Path -LiteralPath $envFile) {
  Get-Content -LiteralPath $envFile | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    $idx = $line.IndexOf("=")
    if ($idx -lt 1) { return }
    $k = $line.Substring(0, $idx).Trim()
    $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
    if ($k -eq "NEVPS_API_BASE_URL" -and -not $apiBase) { $apiBase = $v }
    if ($k -eq "NEVPS_MCP_TOKEN" -and -not $token) { $token = $v }
  }
}

if (-not $apiBase) { $apiBase = "https://nevps.cloud" }
$apiBase = $apiBase.TrimEnd("/")

if (-not $token -or $token -eq "<DAN_MA_KET_NOI_VAO_DAY>") {
  throw "Chua cau hinh NEVPS_MCP_TOKEN hop le trong .env.local hoac bien moi truong."
}

$headers = @{
  "Authorization" = "Bearer $token"
  "x-file-name"   = $fileInfo.Name
}
if ($VpsOrderId.Trim()) {
  $headers["x-vps-order-id"] = $VpsOrderId.Trim()
}

$endpoint = "$apiBase/api/customer-agent/artifacts"
Write-Host "Dang upload $($fileInfo.Name) ($([Math]::Round($fileInfo.Length / 1MB, 2)) MB)..."
$response = Invoke-RestMethod -Method Post -Uri $endpoint -Headers $headers -ContentType "application/octet-stream" -InFile $resolvedFile
$response | ConvertTo-Json -Depth 6
