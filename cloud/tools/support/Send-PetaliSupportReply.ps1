<#
.SYNOPSIS
  Replies to a Petali support request through the Resend API, from PowerShell. No admin panel.

.DESCRIPTION
  Uses the approach that was already tested by hand: the Resend API key is requested with Read-Host -AsSecureString, sent as a Bearer token and the message is
  posted with Invoke-RestMethod to https://api.resend.com/emails.

  * The API key is NEVER written to disk, never put in a script, an environment variable or the command line. It is asked for once per PowerShell window and kept
    only as a SecureString in memory (-ForgetKey clears it; closing the window clears it too).
  * Sender: "Petali Support <support@...>" (override with -From or $env:PETALI_SUPPORT_FROM). Reply-To is the support address, so the answer to your reply
    comes back to the inbox this system reads.
  * Conversation: -InReplyTo and -References (the values are in the notification email) make the reply thread under the user's message in their mail client.
  * Plain text is turned into a clean HTML email (paragraphs, escaped, Petali look) with the plain text as the alternative. Use -Html if your Body already is HTML.
  * Safe by default: it shows what it will send and asks for confirmation (-Yes skips the question, -WhatIf sends nothing). The same message cannot be sent twice
    within 24 hours by accident (Idempotency-Key).

.EXAMPLE
  .\Send-PetaliSupportReply.ps1 -To 'jane@example.com' -Subject 'Re: My CPU temperature is missing' -InReplyTo '<abc@example.com>' -Body "Hello Jane,`n`nThank you for writing. ..."

.EXAMPLE
  # long answer from a file, HTML, no question asked
  .\Send-PetaliSupportReply.ps1 -To 'jane@example.com' -Subject 'Re: Sync' -BodyFile .\answer.html -Html -Yes

.EXAMPLE
  .\Send-PetaliSupportReply.ps1 -ForgetKey
#>
[CmdletBinding(SupportsShouldProcess = $true, DefaultParameterSetName = 'Send')]
param(
  [Parameter(ParameterSetName = 'Send', Mandatory = $true, Position = 0)][string]$To,
  [Parameter(ParameterSetName = 'Send', Mandatory = $true, Position = 1)][string]$Subject,
  [Parameter(ParameterSetName = 'Send')][string]$Body,
  [Parameter(ParameterSetName = 'Send')][string]$BodyFile,
  [Parameter(ParameterSetName = 'Send')][switch]$Html,
  [Parameter(ParameterSetName = 'Send')][string]$TextBody,
  [Parameter(ParameterSetName = 'Send')][string]$InReplyTo,
  [Parameter(ParameterSetName = 'Send')][string]$References,
  [Parameter(ParameterSetName = 'Send')][string[]]$Cc,
  [Parameter(ParameterSetName = 'Send')][string[]]$Bcc,
  [Parameter(ParameterSetName = 'Send')][string]$From,
  [Parameter(ParameterSetName = 'Send')][string]$ReplyTo,
  [Parameter(ParameterSetName = 'Send')][switch]$Yes,
  [Parameter(ParameterSetName = 'Forget', Mandatory = $true)][switch]$ForgetKey
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

# The default sender. Change it once with:  $env:PETALI_SUPPORT_FROM = 'Petali Support <support@your-verified-domain>'   (or pass -From)
$DefaultFrom = 'Petali Support <support@alex.lives-in-the.cloud>'
$ApiBase = if ($env:PETALI_RESEND_API_URL) { $env:PETALI_RESEND_API_URL.TrimEnd('/') } else { 'https://api.resend.com' }   # only tests change this

if ($PSCmdlet.ParameterSetName -eq 'Forget') {
  Remove-Variable -Name PetaliResendApiKey -Scope Global -ErrorAction SilentlyContinue
  Write-Host 'The API key was removed from this PowerShell session.'
  return
}

function Test-Address([string]$a) { return $a -match '^[A-Za-z0-9._%+\-]{1,64}@([A-Za-z0-9]([A-Za-z0-9\-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$' }
function Get-BareAddress([string]$a) { if ($a -match '<([^<>]+)>\s*$') { return $Matches[1].Trim() } else { return $a.Trim() } }
function Format-MessageId([string]$id) { $t = $id.Trim(); if ($t.Length -eq 0) { return '' }; if (-not $t.StartsWith('<')) { $t = '<' + $t }; if (-not $t.EndsWith('>')) { $t = $t + '>' }; return $t }
function ConvertTo-HtmlText([string]$s) { return [System.Net.WebUtility]::HtmlEncode($s) }
function Get-ErrorText($err) {
  # PowerShell 7 keeps the response body in ErrorDetails; Windows PowerShell 5.1 needs the response stream.
  if ($err.ErrorDetails -and $err.ErrorDetails.Message) { return $err.ErrorDetails.Message }
  try { $r = $err.Exception.Response; if ($r) { $sr = New-Object System.IO.StreamReader($r.GetResponseStream()); return $sr.ReadToEnd() } } catch { }
  return $err.Exception.Message
}

# ---- 1. check everything BEFORE asking for the key ----
foreach ($x in @($To) + @($Cc) + @($Bcc)) { if ($x -and -not (Test-Address (Get-BareAddress $x))) { throw "Not a valid email address: $x" } }
$Subject = ($Subject -replace '[\r\n]+', ' ').Trim()
if ($Subject.Length -eq 0) { throw 'The subject is empty.' }
if ($Subject.Length -gt 300) { throw 'The subject is too long (300 characters at most).' }
if ($BodyFile) { if (-not (Test-Path -LiteralPath $BodyFile)) { throw "File not found: $BodyFile" }; $Body = Get-Content -LiteralPath $BodyFile -Raw -Encoding UTF8 }
if ([string]::IsNullOrWhiteSpace($Body)) { throw 'The message is empty: use -Body or -BodyFile.' }
if (-not $From) { $From = if ($env:PETALI_SUPPORT_FROM) { $env:PETALI_SUPPORT_FROM } else { $DefaultFrom } }
if (-not (Test-Address (Get-BareAddress $From))) { throw "The sender is not valid: $From" }
if (-not $ReplyTo) { $ReplyTo = Get-BareAddress $From }
if (-not (Test-Address (Get-BareAddress $ReplyTo))) { throw "The reply-to address is not valid: $ReplyTo" }

# ---- 2. the message: plain text + HTML ----
$sig = "`n`n--`nPetali Support"
if ($Html) {
  $htmlBody = $Body
  $plain = if ($TextBody) { $TextBody } else { (($Body -replace '(?i)<br\s*/?>|</p>|</div>', "`n") -replace '<[^>]+>', '') }
  $plain = [System.Net.WebUtility]::HtmlDecode($plain).Trim() + $sig
} else {
  $plain = $Body.Trim() + $sig
  $paras = ($Body.Trim() -split "(\r?\n){2,}") | Where-Object { $_.Trim().Length -gt 0 -and $_ -notmatch '^\r?\n$' }
  $htmlBody = ($paras | ForEach-Object { '<p style="margin:0 0 14px;">' + ((ConvertTo-HtmlText $_.Trim()) -replace "\r?\n", '<br>') + '</p>' }) -join "`n"
}
$htmlDoc = @"
<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#ebf5e9;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#ebf5e9;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#f9fbf5;border:1px solid #cce8cc;border-radius:16px;font-family:Manrope,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17312c;">
<tr><td style="padding:26px 28px 6px;font-size:15px;line-height:1.6;">$htmlBody</td></tr>
<tr><td style="padding:6px 28px 24px;font-size:14px;line-height:1.6;"><div style="border-top:1px solid #cce8cc;padding-top:12px;color:#55706a;"><strong style="color:#25664a;">Petali Support</strong></div></td></tr>
</table></td></tr></table></body></html>
"@

$headers = @{}
if ($InReplyTo) { $headers['In-Reply-To'] = Format-MessageId $InReplyTo }
if ($References) { $headers['References'] = (($References -split '\s+' | Where-Object { $_ } | ForEach-Object { Format-MessageId $_ }) -join ' ') }
elseif ($InReplyTo) { $headers['References'] = Format-MessageId $InReplyTo }
foreach ($k in @($headers.Keys)) { if ($headers[$k].Length -gt 1000 -or $headers[$k] -match '[\r\n]') { throw "Invalid $k header." } }

$payload = [ordered]@{ from = $From; to = @($To); subject = $Subject; html = $htmlDoc; text = $plain; reply_to = $ReplyTo }
if ($Cc) { $payload['cc'] = @($Cc) }
if ($Bcc) { $payload['bcc'] = @($Bcc) }
if ($headers.Count -gt 0) { $payload['headers'] = $headers }

# A repeated identical run within 24 hours is recognised by Resend and sends nothing a second time.
$sha = [System.Security.Cryptography.SHA256]::Create()
$idem = 'support-reply/' + (([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("$From|$To|$Subject|$InReplyTo|$plain"))) -replace '-', '').ToLower().Substring(0, 40))

# ---- 3. show it, confirm it ----
Write-Host ''
Write-Host "From:        $From"
Write-Host "To:          $To"
if ($Cc) { Write-Host "Cc:          $($Cc -join ', ')" }
if ($Bcc) { Write-Host "Bcc:         $($Bcc -join ', ')" }
Write-Host "Subject:     $Subject"
if ($headers.ContainsKey('In-Reply-To')) { Write-Host "In-Reply-To: $($headers['In-Reply-To'])" }
Write-Host '----'
Write-Host $plain
Write-Host '----'
if (-not $PSCmdlet.ShouldProcess($To, "Send support reply '$Subject'")) { Write-Host 'Nothing was sent.'; return }
if (-not $Yes) { $a = Read-Host 'Send this message? (y/N)'; if ($a -notmatch '^(y|yes|a|ano)$') { Write-Host 'Cancelled. Nothing was sent.'; return } }

# ---- 4. the key: asked once per PowerShell window, kept only as a SecureString in memory ----
if (-not $Global:PetaliResendApiKey) { $Global:PetaliResendApiKey = Read-Host -Prompt 'Resend API key (typing is hidden; it is not saved)' -AsSecureString }
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Global:PetaliResendApiKey)
try {
  $plainKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  if ([string]::IsNullOrWhiteSpace($plainKey)) { Remove-Variable -Name PetaliResendApiKey -Scope Global -ErrorAction SilentlyContinue; throw 'No API key was entered.' }
  $json = $payload | ConvertTo-Json -Depth 6
  try {
    $res = Invoke-RestMethod -Method Post -Uri "$ApiBase/emails" `
      -Headers @{ Authorization = "Bearer $plainKey"; 'Idempotency-Key' = $idem } `
      -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json))
    Write-Host "Sent. Resend id: $($res.id)"
  } catch {
    $text = Get-ErrorText $_
    if ($text -match '"statusCode"\s*:\s*(401|403)' -or $text -match 'API key') { Remove-Variable -Name PetaliResendApiKey -Scope Global -ErrorAction SilentlyContinue; Write-Error "Resend rejected the API key (it was forgotten; run the command again and enter a valid key). Resend said: $text" }
    else { Write-Error "Resend did not send the message: $text" }
  }
} finally {
  if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  $plainKey = $null
}
