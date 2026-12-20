# Replying to support requests from PowerShell

Run in PowerShell (Windows PowerShell 5.1 or PowerShell 7), from this folder. The notification email contains this command already filled in for the message.

```powershell
.\Send-PetaliSupportReply.ps1 `
  -To 'jane@example.com' `
  -Subject 'Re: My CPU temperature is missing' `
  -InReplyTo '<abc123@mail.example.com>' `
  -References '<abc123@mail.example.com>' `
  -Body "Hello Jane,`n`nThank you for writing. ..."
```

- The script shows the message and asks `Send this message? (y/N)` (`-Yes` skips it, `-WhatIf` sends nothing).
- First time in a PowerShell window it asks for the **Resend API key** with `Read-Host -AsSecureString` (typing is hidden). The key is kept only in memory of that window as a
  SecureString: never written to disk, never in the script, an environment variable or the command line. `.\Send-PetaliSupportReply.ps1 -ForgetKey` removes it.
  Use a key with **Sending access** (a restricted key is enough for replying).
- Sender: `Petali Support <support@alex.lives-in-the.cloud>`; Reply-To is the same address. Change once with `$env:PETALI_SUPPORT_FROM = 'Petali Support <support@your-verified-domain>'`
  or per message with `-From`. **The domain must be the one verified in Resend**, otherwise Resend refuses the message.
- `-InReplyTo` / `-References` take the Message-ID values from the notification; they make the reply thread under the user's message.
- Plain text becomes a clean HTML email (escaped, Petali colours) with the text as alternative. Pass `-Html` if `-Body` / `-BodyFile` already is HTML. Czech characters are sent as UTF-8.
- Long answer from a file: `-BodyFile .\answer.txt`. Also `-Cc`, `-Bcc`, `-ReplyTo`.
- Running the identical command twice within 24 hours does not send twice (Idempotency-Key).

Tested with PowerShell 7.4 against a stand-in API: addresses, threading headers, UTF-8, HTML escaping, confirmation, key reuse and forgetting, rejected key. The hidden
`Read-Host -AsSecureString` prompt itself needs a real console and was not exercised in automation; Windows PowerShell 5.1 was not available.
