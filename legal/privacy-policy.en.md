# Privacy Policy

**Petali, Petali Lite, Petali ID and the Petali website**
Last updated: 12 December 2026

## 1. Who is responsible for your data

The controller of the personal data described in this policy is **Milan Fridrich** (the "operator").

Contact for anything about privacy, including requests to use your rights: **support@alex.lives-in-the.cloud** (the official Petali Support address).

## 2. The short version

- Petali measures how you use your computer (Active Work, programs used, hardware sensors). **By default all of it stays on your computer.**
- If you create a Petali ID and sign in, Petali can keep a copy of selected data in Petali Cloud so your computers and the Petali ID web app can show it.
- Petali never reads window titles, window contents, screenshots, keystrokes or files. For programs it reads only the file name of the program that is in front.
- There is no advertising, no tracking pixels and no sale of data. The software contains no analytics or advertising service.
- The Petali Newsletter is optional and **off unless you choose it** (the box is never pre-ticked). You can turn it off at any time.
- Petali checks GitHub for new versions (you can turn this off), and the helper Alex can use an AI service only for adult accounts and only in AI mode; see sections 18 and 19.
- You can delete your Petali ID yourself at any time. Deleting it permanently erases the account and its cloud data.

## 3. Data that stays on your computer

Petali (the desktop app, both the full edition and Petali Lite) works without an account. Without a Petali ID it stores the following **only on your computer**, in the application data folder of the app:

- **Active Work**: how long you actively used the computer each day, based on whether the screen is unlocked and the computer is in use (Windows lock state and idle state). Lock and unlock times are used to compute sessions.
- **Programs used**: the file name of the program in the foreground (for example `chrome.exe`) and the time spent in it. Petali does not read window titles, content, screenshots, keystrokes or the files you open.
- **Hardware monitoring**: processor and graphics load, memory, disk, battery and network throughput; in the full edition also temperatures, fan speed and power, read by a helper program (`PetaliSensorHelper.exe`, built on LibreHardwareMonitor) that runs through a Windows scheduled task with administrator rights. Petali Lite does not include this helper.
- **Device Health** events and history derived from those measurements, your plant and its growth, and your settings.

You can delete this data by removing the app data folder or uninstalling Petali.

## 4. Petali ID: your account

When you create a Petali ID (in the desktop app or on the Petali ID web app), Petali Cloud stores:

- your **email address** and, if you chose to set it, a **display name**;
- a **password**, stored only as a salted hash (Argon2id), never in readable form; accounts created with Google have no password;
- a **Petali ID** (a permanent identifier such as `PTL-XXXX-XXXX-XXXX`);
- your **date of birth**, given when you create the account (an account that was created without one, for example before this feature existed or through Google, is asked for it later; it can be given once). It is used only to decide whether the account is a **child account** that needs a parent or guardian's approval. The apps and the service interface never show or return it and it is not written to logs; they show only the result (child, teen or adult). It is stored as a plain date in the database and is erased with the account;
- the dates the account was created and last changed, whether the email is confirmed, and your account preferences (language, whether you want security alerts);
- if you sign in with Google: Google's identifier for your account and the email address Google gave us when you linked it. We do not receive your Google password.

## 5. Sign-in sessions and security records

Each time you sign in, Petali Cloud stores a **session**: a hash of the sign-in token (never the token itself), the name the app gives itself (for example "Petali on Windows"), your **IP address** and **browser/app identification (user agent)**, and when the session was created, last used and expires. Sessions can be ended from Petali ID. By default a session cannot live longer than 180 days, however often it is used.

We also keep **security events** (for example sign-in, password change, session ended) with the IP address and user agent, and short-lived counters used to slow down repeated wrong passwords (stored under a hashed key). Your IP address is also used for rate limiting.

## 6. Computers (Device Management)

When you sign in on a computer, it is registered to your account. Petali Cloud stores its **name** (by default the name of the computer, which you can rename), platform, Petali version, a **description of the hardware** (for example processor model, number of threads, memory, system version, architecture), status, and when it was added and last synchronised. You can rename or remove computers in Petali ID.

## 7. Cloud Sync

While you are signed in, Petali synchronises these kinds of data between your computers and Petali Cloud. There is no separate switch: synchronisation starts when you sign in and stops when you sign out.

- **Settings**: language, plant choice and name, effects, day/night mode, dashboard layout, notification settings, and the categories you assign to programs.
- **Daily usage and Active Work** of each computer.
- **Programs used per day** (program file names and time spent, also per hour).
- **Hardware summaries** (daily and hourly summaries of load, temperature and similar values) and **Device Health events**.
- **Plant growth** credits and, if you use Petali Family, the **outcome of wellbeing rules** (for example whether a daily limit was reached).

The same limits apply as on the computer: no window titles, contents, screenshots or keystrokes. Synchronised data is tied to your account and the computer it came from.

## 8. Petali Family (optional)

If you create or join a family, Petali Cloud also stores: the family and its members with their roles (for example parent or child), the permissions and privacy choices of each member, invitations (sent by Petali ID or by email address; open invitations expire after 7 days by default), computers shared with a family, **wellbeing rules** (daily limits, schedules, breaks) and their daily outcomes, and an **audit log** of family actions (including the IP address of the person who did the action). Members see only what the permissions and privacy choices of the family allow. A member makes rules for themselves; a parent with the right permission can set rules for a child (a member in the child role whose account is not an adult account). A parent's rule applies at once: the child sees it and is notified, and cannot decline, change or switch it off. Only a parent can. Nobody can set rules for a parent or an adult account.

Petali Family is meant to be set up by a parent or guardian. A parent can mark a daily limit, a schedule or a bedtime rule as **enforced**; the child does not have to accept it. The child's own Windows computer measures the usage locally (from Petali's existing Active Work and application tracking), evaluates the rule from a copy of the rules kept on that computer (it keeps working without an internet connection) and, when the limit is reached or the restricted time begins, shows a notice and **locks the Windows session**. Petali does not close or delete anything. The day's enforcement state (how often the computer was locked, which restriction already had its notice) is stored in a small file on that computer, protected against accidental or casual edits by a keyed checksum; it is not uploaded. A rule that is not marked as enforced only reminds.

Parental consent for a child account: see section 17.

## 9. Website, Petali ID web app and cookies

- The website and the Petali ID web app are hosted on **Netlify**, which processes technical request data (such as IP address and requested address) to deliver the pages. Requests of the web app to Petali Cloud pass through the website to the backend hosted on **Render**.
- The Petali ID web app uses a **first-party session cookie** (HttpOnly, SameSite=Strict) that keeps you signed in, and your browser's local storage, IndexedDB and a service worker for your theme choice, a short-lived offline copy of your data and the installable app. These are necessary for the app to work; there are no advertising or analytics cookies. They are cleared when you sign out or delete your account in that browser.
- The website pages and the Petali ID web app serve all their **fonts from the site itself** (Fraunces, Work Sans, JetBrains Mono, Manrope, DM Mono); no font service is contacted and no page loads any third-party script, image or tracker. We use no analytics and no advertising.
- **Sign in with Google** (where it is offered) sends you to Google's sign-in page; Google's own privacy policy applies there. While you sign in, a short-lived, signed first-party cookie (HttpOnly, SameSite=Lax) holds the state of that sign-in and is then discarded.
- The optional **Support Petali** page needs no account, no cookies and no backend: it draws a SEPA payment QR code in your browser from the amount you choose and the public recipient details of the operator. The page itself collects nothing about you and cannot see whether you pay. A payment is an ordinary bank transfer, which your bank and the operator's bank process under their own terms, and the operator's bank statement shows what any bank transfer shows.
- The **feedback form** (website, opened from the Windows app or Petali ID) sends what you type (the message, the type, and an email address only if you add one) to Petali Cloud, which emails it through **Resend** to the operator's private mailbox. It needs no account. The message is not stored in the database; it exists in the operator's mailbox and in the email provider's delivery records, and the operator uses an address you add only to reply to you. Protection against abuse uses your IP address for a short-lived request limit.
- **Email to the support address** (support@alex.lives-in-the.cloud): a message you send there is received through **Resend**, stored in Petali Cloud's database (the sender's address and name, the subject, the text of the message, technical mail headers and, within size and file-type limits, attachments) and announced to the operator in a notification email. It is used only to answer you and to handle your request. Messages are not deleted automatically; write to the support address and we will delete the messages you sent. Do not send passwords or other sensitive data by email.

## 10. Email

Petali Cloud sends email only if the operator has set up an email provider (**Resend** is the one the software supports); the apps tell you when email is not available. The emails are an address confirmation message, an invitation message when someone invites you to a Petali Family by email address (it contains the inviter's name, the family name, the role offered and an invitation code), and a notice after your account is deleted. We do not send advertising. The **Petali Newsletter** is the only message that is not about your account, and you receive it only if you choose it (see below). Your "security alerts" preference is stored in your account; the software does not currently send separate alert emails.

**Petali Newsletter.** The newsletter contains tips, news about new features and important updates, and is sent rarely (about once a month at most). It is voluntary: you can tick the box when you create your Petali ID (it is never ticked for you) or switch it on later in your Petali ID settings, and you can switch it off there at any time. It is sent only to addresses that are verified. Every newsletter has an unsubscribe link that works without signing in, and the message headers support one-click unsubscribe in mail programs; an unsubscribe takes effect immediately and no message is sent to you after it. Our legal basis is your consent (Article 6(1)(a) GDPR, and section 7 of Czech Act No. 480/2004 Coll. for commercial communications); you can withdraw it at any time, and withdrawing does not affect anything done before. To be able to show your choice we record, for each change, whether you subscribed or unsubscribed, when, from where (registration, settings, the email link or one-click unsubscribe) and which version of the wording was shown. This record is kept for as long as it may be needed to prove when consent was given or withdrawn. When you delete your account the subscription is deleted and the record keeps no email address and no link to you; it keeps only a keyed hash of the address. Newsletters are sent through the email provider named above.

## 11. Why we use your data (purposes and legal bases)

| What | Why | Legal basis (GDPR) |
|---|---|---|
| Account, sign-in, sessions, computers, Cloud Sync, Family | To provide Petali ID and the features you ask for | Art. 6(1)(b) performance of a contract |
| Security events, IP address, throttling, abuse prevention, service logs | To protect accounts and the service | Art. 6(1)(f) legitimate interests |
| Feedback and support messages | To answer you and improve Petali | Art. 6(1)(f) legitimate interests |
| Keeping a record that an account was deleted (a hash only) | To answer questions about a deletion | Art. 6(1)(f) legitimate interests |
| Family rules of children | Set up by parents or guardians within the family | Art. 6(1)(b) and (f); consent of the holder of parental responsibility where required |

## 12. Who receives data

Providers that process data for the operator (processors): **Render** (backend hosting), **Neon** (PostgreSQL database), **Netlify** (website and Petali ID web hosting), **Resend** (email, including delivery of feedback messages, when enabled), **Cloudflare** (the AI service of Alex, only when the operator has enabled it and only in AI mode, see section 18), **GitHub** (the installers and update information, see section 19). **Google** is a separate recipient only for Sign in with Google. We do not sell personal data and we do not share it for advertising.

Some of these providers are based in, or may process data in, the United States. Where personal data is transferred outside the European Economic Area, the transfer must rest on a basis allowed by Chapter V of the GDPR (for example an adequacy decision or standard contractual clauses). The safeguards each provider relies on are described in that provider's own documentation.

## 13. How long we keep data

| Data | Kept |
|---|---|
| Account, computers, synchronised data, settings, family data | Until you delete the account (or remove the computer or family) |
| Sessions | Until they end; ended or expired sessions are erased after 30 days |
| Security events | 90 days |
| Wrong-password counters | Cleared after about 1 day |
| Family audit log | 400 days |
| Finished invitations and device transfers | 90 days |
| Anonymous deletion record (hash of the Petali ID, date, no email) | 12 months |
| Feedback messages | Not stored by Petali Cloud: the form delivers them by email to the operator's mailbox. No fixed deletion period is set |
| Provider server logs | Kept by the hosting providers under their own settings; Petali's code does not set these periods |
| Backups of the database | Petali Cloud's own code makes no backups and deletes none. Any backup made by the database host follows that host's own terms and settings |

## 14. Security

Passwords are hashed with Argon2id. Sign-in tokens are stored only as hashes and are rotated; reuse of an old token ends the session. Connections use HTTPS. Access to the data is limited to the owner of the account (and, in a family, to what its permissions allow); rate limits protect sign-in and sensitive actions. No system is perfectly secure; if a breach puts your rights at risk we will inform you and the authority as the law requires.

## 15. Your rights

Under the GDPR you have the right to access your data, to have it corrected, erased or restricted, to receive it in a portable format, to object to processing based on legitimate interests and to withdraw consent given. In Petali ID you can see and change your account details and computers, end sessions and delete the account yourself. For anything else, including a copy of your data (there is no self-service export yet), write to the contact above; we answer within one month.

You may complain to the Czech supervisory authority, **Úřad pro ochranu osobních údajů** (www.uoou.cz), or to the authority of your own country.

## 16. Deleting your account

In Petali ID (desktop: Account, "Delete account permanently"; web: Settings, "Delete account") you confirm with your Petali ID and password. Deletion is immediate and cannot be undone:

- **Erased**: the account, your email and name, sign-in sessions and security events, all registered computers, all synchronised data, settings and Google link, your membership of a family. If you are the only member of a family, the family is erased with the account. If you own a family with other members you must first hand over the ownership or dissolve the family.
- **Adjusted**: records that belong to other people and mention you (for example family history entries) lose the link to you, and your IP address is removed from them.
- **Kept**: an anonymous deletion record (a hash of the Petali ID and the date) for 12 months; copies in provider logs and in any backup kept by the database host expire under those providers' own settings. Petali Cloud has no payment, invoicing or licence function, so none of your account data is kept for accounting purposes.
- **Not touched**: data stored only on your computers, which you control.
- We send a notice to your email address after deletion, and do not keep the address.

## 17. Children

Petali asks for a date of birth when you create a Petali ID and sorts accounts by it. In the Czech Republic the age of digital consent is 15; that threshold is a setting of the service.

- **Younger than that age (a child account):** the account exists, but sync, computer management and Petali Family stay locked until a parent or guardian gives approval. The child's own session shows a one-time code (valid for 7 days by default). The parent signs in to **their own** Petali ID and enters the code. Only an account whose date of birth shows an adult and whose email address is confirmed can approve it. A request with no answer is an *unverified request* and unlocks nothing; only an approval is recorded as parental consent. A parent can decline, or withdraw an approval later, and the child's cloud features are locked again at once (nothing is deleted). If the approving parent deletes their account, their approval is withdrawn. Petali cannot check that the approver really is the child's parent or guardian: the parent confirms that.
- **From that age to 17 (a teen):** an ordinary account with no approval step; it cannot create a family or be a parent in one.
- **Adults:** an ordinary account; may approve children and administer a family.
- **Older accounts without a date of birth** keep working as before until they give one.

What is stored for this: the date of birth (section 4) and, per approval request, the child and approving accounts, the status, the times, and a checksum of the one-time code (not the code). These records are erased with either account. If you believe a child created an account without permission, write to us and we will delete it.

## 18. Alex, the Petali helper

Alex answers questions about Petali and, after you confirm, can change some Petali settings. Alex has two modes. **Core mode** runs entirely on your computer and sends nothing anywhere. **AI mode** is available only to adult accounts that are signed in, and only when the operator has enabled it. In AI mode your message is sent through Petali Cloud to **Cloudflare Workers AI**, together with the last up to 14 messages of the conversation (each cut to 1,800 characters), the app version, edition, language and theme, a few help entries relevant to your question and the results of the tools Alex used to answer (for example hardware values; the list of programs only if you allowed it). Name, email address, account identifier, computer name and Family data are not sent. Children's accounts use Core mode only. Petali Cloud stores your conversations so you can see the history; you can delete a conversation at any time, and all of them are deleted with your account. The logs keep only codes and counts. Every account can have up to 25 AI answers per day; after that Alex continues in Core mode. Alex never changes anything without your confirmation in a window of the app. If you ask, and after you confirm, Alex can email you the conversation; it is sent only to your own verified address. The legal basis is providing the feature you ask for (Article 6(1)(b) GDPR). Cloudflare may process data in the United States; see section 12.

## 19. Update checks

Petali checks **GitHub Releases** for a newer version when it starts and from time to time, and you can turn this off in the settings (you can still check by hand). GitHub receives the usual data of a web request, such as your IP address, and the request shows the Petali version and edition. No account data is sent. When you choose to update, the installer is downloaded from GitHub and its checksum is verified before it is installed. Your Petali data on your computer is kept during an update.

## 20. Changes

We will update this policy when the software or its data processing changes and show the date above. For significant changes we will inform signed-in users in the app or by email.

## 21. Contact

**Milan Fridrich**, support@alex.lives-in-the.cloud (the official Petali Support address).

