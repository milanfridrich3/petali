# Account deletion

## What was wrong
Before this change, `POST /v1/account/deletion-request` only wrote `users.deletion_requested_at`; the code comment said "nothing is erased yet". Both clients said the same ("Account deletion is only being prepared"). Nothing was ever deleted. Accounts created with Google could not even ask, because the call required a password they do not have.

## Behaviour now
`POST /v1/account/delete` (POST, so the confirmation body survives every proxy). Body: `{ "confirmPetaliId": "PTL-...", "password": "..." }`.

| Check | Rule |
|---|---|
| Authentication | Normal access token. The caller can only ever delete their own account. |
| Typed Petali ID | Required for everyone; must equal the account's Petali ID (case-insensitive). `400 confirmation_mismatch` otherwise. |
| Password accounts | `password` required (`400 password_required`); wrong password `403 invalid_password` (counted by the existing re-authentication throttle). |
| Google-only accounts | No password. The session used must have been created in the last 10 minutes, otherwise `403 recent_sign_in_required` (sign out, sign in with Google, delete within 10 minutes). |
| Family owner with other members | `409 family_owner_must_transfer`. Nothing is erased. Hand over the ownership or dissolve the family first. |

On success: `200 { "deleted": true, "deletedAt": "..." }`.

## What happens, in one transaction
1. Lock the user row (`FOR UPDATE`), so a concurrent deletion, password change or email change waits and then finds the account gone.
2. Family: a sole owner's family and its audit history are erased; a plain member leaves (a `member_left` audit entry with reason `account_deleted` is written for the family).
3. Rows that point at the user **without** cascading are cleaned first: pending wellbeing proposals made by the user, proposed changes by the user on active rules, open invitations sent by the user, invitations addressed to the user's email, private (`audience = 'actor'`) audit entries; the IP address is removed from the remaining audit entries; the login/re-auth throttle rows of the account are removed.
4. `DELETE FROM users`. `ON DELETE CASCADE` removes sessions, devices, synchronised documents, account settings, security events, the Google link, family membership and everything hanging off it.
5. Insert one anonymous row into `account_deletions` (SHA-256 of the Petali ID, method, time).

If any step fails, the transaction rolls back and the account is exactly as before (tested by forcing the last step to fail). After the commit a best-effort "account deleted" email is sent (never blocks or undoes the deletion; the address is not kept).

## Tokens and sessions
`authenticate()` checks the session row on every request, so deleting the user (and its sessions) makes every access token fail at once with `401 session_revoked`; refresh tokens fail with `401 invalid_refresh_token`; login fails. A repeated deletion with the old token is a clean `401`, not a 500. Two simultaneous deletions: one gets `200`, the other `401`/`404`.

## What is kept, and for how long
| Kept | Why | Until |
|---|---|---|
| `account_deletions` row: hash of the Petali ID, method, date. No email, no name. | Answer "was my account deleted?" | 12 months (purged by the maintenance job) |
| Family audit entries of other families that mention the user | Belong to those families | Anonymised (actor/target become NULL, IP removed); 400 days |
| Database backups, provider logs | Provider-controlled | See `legal/OWNER-REVIEW.md` (to confirm) |

No data is kept because of a legal retention obligation: Petali issues no invoices.

## Clients
- **Desktop**: `account-service.deleteAccount()` (IPC `account:delete`). After `deleted: true` the PC is signed out and stored credentials are wiped; usage data stored on the PC is not touched. A lost answer (network error) keeps the user signed in and says the outcome is unconfirmed; if the next attempt finds the session gone, it is reported as a deletion.
- **Web**: `Settings > Delete account`: typed Petali ID, password (not for Google accounts), an "I understand" checkbox. After success the browser drops its tokens and wipes its offline cache.
- The old `deletion-request` / cancel endpoints are kept for installed 1.6.0 apps. They still only record a request.

## Operations
- Apply migration `0007_account_deletion.sql` (additive; creates `account_deletions`) before deploying this backend.
- Tests: `cloud/test/account-deletion.test.ts` (13 tests against PostgreSQL), including a generic orphan scan over every foreign key.


## Newsletter consent and account deletion
* A subscribed account writes an `unsubscribed` line (source `admin`) into the append-only newsletter consent log **inside the deletion transaction, before** the subscription row cascades away; the line is then unlinked from the user (pseudonymised evidence only). Test: `test/security-email.test.ts` ("account deletion with the 1.7.0 final additions").
* The new two-factor challenges, recovery codes and known-device records cascade with the account. The access token is dead at once (its session row is gone); a new sign-in is impossible.
* The confirmation email is sent **after the commit**, in the account's language, and never blocks or undoes the deletion; a wrong password deletes nothing and sends nothing.
