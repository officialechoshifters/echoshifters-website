
$token = (Get-Content '.netlify-token' -Raw).Trim()
$headers = @{ Authorization = "Bearer $token" }
$site = '1a06a770-7710-4808-ad2a-1d3e6a3612a7'
# Try function logs endpoints
foreach ($u in @(
  "https://api.netlify.com/api/v1/sites/$site/functions/youtube-publish-scheduled/logs",
  "https://api.netlify.com/api/v1/sites/$site/function-logs",
  "https://api.netlify.com/api/v1/sites/$site/forms"
)) {
  try {
    $r = Invoke-WebRequest -Uri $u -Headers $headers -UseBasicParsing
    Write-Output "$u => $($r.StatusCode) len=$($r.Content.Length)"
  } catch {
    Write-Output "$u => $($_.Exception.Response.StatusCode.value__)"
  }
}
