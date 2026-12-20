
import { z } from 'zod';
import { RATES_SOURCE, resolveRates } from '../modules/alex/neurons';

// All configuration comes from environment variables and is validated once, at start-up. A bad or missing
// value stops the process with a clear message instead of running half-configured. Nothing secret has a default.
const PLACEHOLDER_SECRETS = ['change-me', 'changeme', 'secret', 'replace-me', 'your-secret', 'example', 'password'];

const bool = z.union([z.boolean(), z.string()]).transform((v, ctx) => {
  if (typeof v === 'boolean') return v;
  const s = v.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', ''].includes(s)) return false;
  ctx.addIssue({ code: 'custom', message: 'must be true or false' });
  return z.NEVER;
});

const int = (min: number, max: number, def: number) => z.coerce.number().int().min(min).max(max).default(def);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).optional(),
  PORT: int(0, 65535, 8787),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Behind a reverse proxy: the number of proxies to trust for X-Forwarded-For (0 = none, the default).
  TRUST_PROXY: int(0, 10, 0),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: bool.default(false),
  DB_POOL_MAX: int(1, 100, 10),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters (use: openssl rand -base64 48)'),
  JWT_ISSUER: z.string().min(1).default('petali-cloud'),
  JWT_AUDIENCE: z.string().min(1).default('petali-desktop'),
  ACCESS_TOKEN_TTL_SECONDS: int(60, 3600, 900),
  REFRESH_IDLE_DAYS: int(1, 365, 30),      // a session that is not used for this long expires
  SESSION_MAX_DAYS: int(1, 730, 180),      // a session can never live longer than this, however often it is used

  ARGON2_MEMORY_KIB: int(1024, 1048576, 19456),
  ARGON2_TIME_COST: int(1, 20, 2),
  ARGON2_PARALLELISM: int(1, 16, 1),

  RATE_LIMIT_REGISTER_MAX: int(1, 100000, 10),     // per IP per hour
  RATE_LIMIT_LOGIN_MAX: int(1, 100000, 20),        // per IP per 15 minutes
  RATE_LIMIT_REFRESH_MAX: int(1, 100000, 60),      // per IP per 15 minutes
  RATE_LIMIT_SENSITIVE_MAX: int(1, 100000, 10),    // password / email / deletion, per IP per 15 minutes
  RATE_LIMIT_GENERAL_MAX: int(1, 1000000, 600),    // everything else, per IP per minute
  LOGIN_LOCK_THRESHOLD: int(1, 100, 5),
  RATE_LIMIT_SYNC_MAX: int(1, 1000000, 300),       // sync requests, per IP per 15 minutes
  RATE_LIMIT_DEVICES_MAX: int(1, 1000000, 120),    // device management requests (list, detail, rename, summary), per IP per 15 minutes
  RATE_LIMIT_DEVICE_REMOVE_MAX: int(1, 100000, 20), // device removal, per IP per 15 minutes
  RATE_LIMIT_FAMILY_MAX: int(1, 1000000, 300),       // Petali Family requests (read and manage), per IP per 15 minutes
  RATE_LIMIT_FAMILY_INVITE_MAX: int(1, 100000, 30),  // creating / resending / answering invitations by code, per IP per 15 minutes
  FAMILY_INVITE_TTL_DAYS: int(1, 60, 7),             // how long an invitation can be accepted
  FAMILY_TRANSFER_TTL_DAYS: int(1, 30, 3),           // how long a device hand-over can be accepted
  FAMILY_MAX_MEMBERS: int(2, 6, 6),                  // members of one family (product rule: at most 6, no subscription)
  AGE_CONSENT_AGE: int(10, 18, 15),                  // below this age an account is a CHILD account and needs verified parental consent (15 = Czech age of digital consent; confirm with a lawyer)
  AGE_ADULT_AGE: int(16, 21, 18),                    // from this age an account is an adult account and may approve a child / administer a family
  PARENTAL_CONSENT_REQUEST_TTL_DAYS: int(1, 60, 7),   // how long an unanswered approval request can still be approved
  PARENTAL_CONSENT_VALIDITY_DAYS: int(0, 3650, 0),    // 0 = an approval lasts until withdrawn; N > 0 = it must be renewed after N days
  FAMILY_MAX_PENDING_INVITATIONS: int(1, 100, 20),   // open invitations of one family
  SYNC_USER_QUOTA_MB: int(1, 10000, 100),          // cloud storage one account may use for synchronised documents
  SYNC_MAX_OPS_PER_PUSH: int(1, 500, 50),            // failures in a row before the account/email is paused

  // Petali ID web app / PWA (1.5.0 Phase 5). The browser talks to this API through the same-origin proxy of the website (see PETALI-WEB.md),
  // so the refresh token can live in a first-party HttpOnly cookie. All values are optional; the defaults match the production site.
  CORS_ALLOWED_ORIGINS: z.string().default('https://petali.netlify.app'),   // browser origins that may call the API cross-origin (comma-separated); production: https only
  CORS_PREVIEW_ORIGINS: z.string().default(''),                            // extra origins, listed explicitly (e.g. one Netlify deploy preview); never a wildcard
  WEB_ALLOWED_ORIGINS: z.string().default('https://petali.netlify.app'),   // comma-separated origins allowed to use the cookie session endpoints
  WEB_COOKIE_PATH: z.string().regex(/^\/[A-Za-z0-9/_.-]*$/, 'must be an absolute URL path').default('/id/api/v1/web/session'),   // the path the BROWSER sees (behind the proxy)
  WEB_COOKIE_SECURE: bool.optional(),                                       // default: true in production, false otherwise
  RATE_LIMIT_WEB_MAX: int(1, 1000000, 300),                                 // web read endpoints (overview, health, performance, reports), per IP per 15 minutes

  // Email (1.5.0 Phase 6): verification emails. NOTHING here has a default that sends mail: with EMAIL_PROVIDER unset ("none") no email is sent and the
  // API says so honestly (it never reports a delivery that did not happen). The API key lives only in the server environment, never in the browser.
  EMAIL_PROVIDER: z.enum(['none', 'resend']).default('none'),
  EMAIL_API_KEY: z.string().min(8).max(500).optional(),
  EMAIL_API_URL: z.string().default('https://api.resend.com'),              // overridable so integration tests can point at a local stand-in
  EMAIL_FROM: z.string().min(3).max(200).optional(),                        // sender identity; default (when ALEX_EMAIL_DOMAIN is set): "Petali <noreply@ALEX_EMAIL_DOMAIN>", i.e. noreply@alex.lives-in-the.cloud in production
  EMAIL_REPLY_TO: z.string().min(3).max(200).optional(),
  EMAIL_TIMEOUT_MS: int(1000, 30000, 8000),
  EMAIL_VERIFY_BASE_URL: z.string().optional(),                             // origin of the Petali ID site used in links; default: the first WEB_ALLOWED_ORIGINS entry
  EMAIL_VERIFY_TTL_HOURS: int(1, 168, 24),
  // Newsletter (1.7.0): the public URL of THIS API (used for the one-click List-Unsubscribe POST) and the minimum days between two campaigns (default about monthly).
  NEWSLETTER_API_BASE_URL: z.string().optional(),
  NEWSLETTER_TOKEN_SECRET: z.string().min(32).max(500).optional(),            // signs unsubscribe links; default: JWT_ACCESS_SECRET (set its own value so rotating the JWT secret never breaks old links)
  NEWSLETTER_MIN_INTERVAL_DAYS: int(1, 365, 25),
  // Accounts created at or after this instant must verify their email before using sync, computers and the web views. Accounts created BEFORE it
  // are never locked out. Unset = nothing is enforced yet (emails are still sent and verification works). Set it at deploy time, with approval.
  EMAIL_VERIFICATION_ENFORCE_FROM: z.string().optional(),

  // Alex (1.7.0 Phase 3): the sender identity for the planned Alex emails. It reuses the Resend account (EMAIL_PROVIDER / EMAIL_API_KEY / EMAIL_API_URL) and
  // only adds WHO the mail comes from. Unset = Alex cannot send (the rest of Petali is unaffected). What Alex sends, and when, is not defined yet (see PETALI-ALEX.md).
  ALEX_EMAIL_FROM: z.string().min(3).max(200).optional(),                   // e.g. "Alex <noreply@alex.lives-in-the.cloud>" (an address on a domain verified in Resend)
  ALEX_EMAIL_REPLY_TO: z.string().min(3).max(200).optional(),
  ALEX_EMAIL_DOMAIN: z.string().max(253).optional(),                        // the domain Resend must have verified for Alex; ALEX_EMAIL_FROM must be on it
  ALEX_EMAIL_MAX_ATTEMPTS: int(1, 5, 3),
  // Support inbox (1.7.0 final improvements): Resend Inbound -> this backend -> database -> a notification to the owner. Off unless SUPPORT_WEBHOOK_SECRET is set.
  SUPPORT_WEBHOOK_SECRET: z.string().min(16).max(300).optional(),            // the signing secret Resend shows for the webhook ("whsec_...")
  SUPPORT_ADDRESS: z.string().min(3).max(200).optional(),                    // default: support@<ALEX_EMAIL_DOMAIN>
  SUPPORT_NOTIFY_TO: z.string().min(3).max(200).optional(),                  // where "new support request" notifications go (the owner's personal mailbox)
  SUPPORT_NOTIFY_FROM: z.string().min(3).max(200).optional(),                // default: Petali Support <noreply@<ALEX_EMAIL_DOMAIN>>
  SUPPORT_NOTIFY_MAX_PER_HOUR: int(1, 1000, 30),                             // notifications per hour; more are stored and marked 'suppressed' (a flood cannot flood the owner)
  // Public feedback form (1.7.0 feedback system): POST /v1/feedback needs no sign-in. It mails the owner through the SAME Resend account and to the SAME private
  // mailbox as the support notifications (SUPPORT_NOTIFY_TO); nothing is stored in the database. These two limits protect the owner's inbox.
  FEEDBACK_RATE_LIMIT_MAX: int(1, 1000, 5),                                  // feedback submissions per IP per hour
  FEEDBACK_MAX_PER_HOUR: int(1, 1000, 30),                                   // feedback emails per hour for everybody together; more are refused with 503 (the form says: try later)
  SUPPORT_ATTACHMENT_MAX_BYTES: int(0, 25_000_000, 5_000_000),               // one attachment above this is recorded but not stored; 0 = never store attachment bytes
  SUPPORT_MAX_ATTACHMENTS: int(0, 50, 10),                                   // attachments recorded per message
  // Alex, the assistant (1.7.0 Phase 3 continuation): Cloudflare Workers AI is the generative provider; without it Alex runs in Core mode (no AI requests).
  CLOUDFLARE_ACCOUNT_ID: z.string().regex(/^[0-9a-fA-F]{32}$/, 'must be the 32-character Cloudflare account id').optional(),
  CLOUDFLARE_API_TOKEN: z.string().min(20).max(400).optional(),                // a token with Workers AI permission; read only by the backend
  ALEX_AI_MODEL: z.string().regex(/^@(cf|hf)\/[A-Za-z0-9._\/-]{3,120}$/, 'must be a Workers AI model id such as @cf/meta/llama-3.3-70b-instruct-fp8-fast').default('@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
  ALEX_AI_API_URL: z.string().url().default('https://api.cloudflare.com/client/v4'),   // tests point it at a local stand-in
  ALEX_AI_TIMEOUT_MS: int(1000, 60000, 25000),
  ALEX_AI_MAX_OUTPUT_TOKENS: int(64, 2048, 700),
  // Alex's daily allowance is measured in Workers AI NEURONS (not in answers): per account and, as a safety net, for all accounts together (UTC day, the same
  // reset moment as Cloudflare's own allocation). 0 = AI off (Core only). The per-user figure is CALCULATED from the token usage the provider reports for each
  // request and its published Neurons-per-million-tokens rate (see modules/alex/neurons.ts for what Cloudflare does and does not expose).
  ALEX_DAILY_NEURONS_LIMIT: int(0, 10_000_000, 1500),
  ALEX_GLOBAL_DAILY_NEURONS: int(0, 100_000_000, 9000),                       // Cloudflare's free allocation is 10,000 Neurons/day for the whole account
  ALEX_AI_NEURONS_PER_M_INPUT: z.coerce.number().positive().max(10_000_000).optional(),    // only for a model that is not in the verified table: BOTH rates are then required
  ALEX_AI_NEURONS_PER_M_OUTPUT: z.coerce.number().positive().max(10_000_000).optional(),
  ALEX_GLOBAL_DAILY_AI_CALLS: int(0, 1000000, 400),                           // provider calls per UTC day for ALL accounts (protects the free Cloudflare allocation)
  ALEX_MAX_MESSAGE_CHARS: int(50, 4000, 1000),
  ALEX_MAX_TOOL_ROUNDS: int(1, 6, 4),                                         // read-tool rounds inside one turn
  ALEX_PROPOSAL_TTL_SECONDS: int(30, 3600, 300),
  ALEX_EMAILS_PER_DAY: int(0, 50, 5),                                         // conversation summaries one account may email itself per UTC day
  RATE_LIMIT_ALEX_MAX: int(1, 100000, 120),                                   // Alex requests, per IP per 15 minutes
  RATE_LIMIT_ALEX_MESSAGE_MAX: int(1, 100000, 40),                            // messages that can start AI work, per IP per 15 minutes                                    // sending attempts per message for temporary failures (same idempotency key every time)

  // Continue with Google (1.5.0 Phase 7). Everything is optional: with no client id the feature reports itself as "not configured" and nothing else changes.
  // Two OAuth clients exist at Google: a "Web application" client (the website's Petali ID, the backend is the confidential client) and a "Desktop app"
  // client (the Windows app, loopback redirect). The secrets live ONLY in the server environment; no secret is ever sent to a browser or to the app.
  GOOGLE_WEB_CLIENT_ID: z.string().min(10).max(300).optional(),
  GOOGLE_WEB_CLIENT_SECRET: z.string().min(8).max(300).optional(),
  GOOGLE_WEB_REDIRECT_URI: z.string().optional(),                              // e.g. https://petali.netlify.app/id/api/v1/web/google/callback (must be registered at Google)
  GOOGLE_DESKTOP_CLIENT_ID: z.string().min(10).max(300).optional(),
  GOOGLE_DESKTOP_CLIENT_SECRET: z.string().min(8).max(300).optional(),
  GOOGLE_COOKIE_PATH: z.string().regex(/^\/[A-Za-z0-9/_.-]*$/, 'must be an absolute URL path').optional(),   // path of the short-lived sign-in cookie as the BROWSER sees it; default: next to the session path
  // Google endpoints. Overridable ONLY outside production so integration tests can point at a local stand-in; production always uses Google's own.
  GOOGLE_AUTH_URL: z.string().optional(),
  GOOGLE_TOKEN_URL: z.string().optional(),
  GOOGLE_JWKS_URL: z.string().optional(),
  GOOGLE_ISSUERS: z.string().optional(),

});

export type Config = {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: string;
  trustProxy: number;
  corsOrigins: string[];
  databaseUrl: string;
  databaseSsl: boolean;
  dbPoolMax: number;
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  accessTokenTtlSeconds: number;
  refreshIdleDays: number;
  sessionMaxDays: number;
  argon2: { memoryCost: number; timeCost: number; parallelism: number };
  rateLimit: { register: number; login: number; refresh: number; sensitive: number; general: number; sync: number; devices: number; deviceRemove: number; family: number; familyInvite: number; alex: number; alexMessage: number; feedback: number };
  sync: { userQuotaBytes: number; maxOpsPerPush: number };
  family: { inviteTtlMs: number; transferTtlMs: number; maxMembers: number; maxPendingInvitations: number };
  age: { consentAge: number; adultAge: number; consentRequestTtlMs: number; consentValidityMs: number };
  loginLockThreshold: number;
  web: { allowedOrigins: string[]; cookiePath: string; cookieSecure: boolean; cookieName: string; rateLimit: number };
  google: { web: { clientId: string; clientSecret: string; redirectUri: string } | null; desktop: { clientId: string; clientSecret: string } | null; cookiePath: string; authUrl: string; tokenUrl: string; jwksUrl: string; issuers: string[] };
  newsletter: { tokenSecret: string; apiBaseUrl: string | null; webBaseUrl: string; minIntervalDays: number };
  email: { provider: 'none' | 'resend'; apiKey: string | null; apiUrl: string; from: string | null; replyTo: string | null; timeoutMs: number; verifyBaseUrl: string; verifyTtlMs: number; enforceFrom: number | null };
  alex: { from: string | null; replyTo: string | null; domain: string | null; maxAttempts: number };
  support: { enabled: boolean; webhookSecret: string | null; address: string | null; notifyTo: string | null; notifyFrom: string | null; notifyMaxPerHour: number; attachmentMaxBytes: number; maxAttachments: number; feedbackMaxPerHour: number };
  assistant: { ai: { accountId: string | null; apiToken: string | null; model: string; apiUrl: string; timeoutMs: number; maxOutputTokens: number }; dailyNeuronsLimit: number; globalDailyNeurons: number; neuronRates: { input: number; output: number } | null; globalDailyAiCalls: number; maxMessageChars: number; maxToolRounds: number; proposalTtlSeconds: number; emailsPerDay: number };
};

export class ConfigError extends Error {}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join('\n')}`);
  }

  const e = parsed.data;

  if (PLACEHOLDER_SECRETS.some((p) => e.JWT_ACCESS_SECRET.toLowerCase().includes(p))) {
    throw new ConfigError('Invalid configuration:\n  - JWT_ACCESS_SECRET: looks like a placeholder; generate a real random secret');
  }

  if (e.NODE_ENV === 'production') {
    // The password hashing cost may only be lowered outside production (the tests do, to stay fast).
    if (e.ARGON2_MEMORY_KIB < 19456 || e.ARGON2_TIME_COST < 2) {
      throw new ConfigError('Invalid configuration:\n  - ARGON2_*: production requires at least 19456 KiB memory and time cost 2 (OWASP minimum for argon2id)');
    }

    if (new Set(e.JWT_ACCESS_SECRET).size < 10) {
      throw new ConfigError('Invalid configuration:\n  - JWT_ACCESS_SECRET: too little variety; generate a real random secret');
    }
  }

  const origins = e.WEB_ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
  for (const o of origins) {
    let u: URL | null = null;
    try { u = new URL(o); } catch { /* reported below */ }
    if (!u || !/^https?:$/.test(u.protocol) || u.origin !== o) throw new ConfigError(`Invalid configuration:\n  - WEB_ALLOWED_ORIGINS: "${o}" is not an origin (expected e.g. https://petali.netlify.app, no path and no trailing slash)`);
  }
  // CORS: exact origins only. No wildcard, no regular expression; production allows https origins only (no localhost).
  const corsOrigins = [...e.CORS_ALLOWED_ORIGINS.split(','), ...e.CORS_PREVIEW_ORIGINS.split(',')].map((o) => o.trim()).filter(Boolean);
  for (const o of corsOrigins) {
    let u: URL | null = null;
    try { u = new URL(o); } catch { /* reported below */ }
    if (o.includes('*') || !u || !/^https?:$/.test(u.protocol) || u.origin !== o) throw new ConfigError(`Invalid configuration:\n  - CORS_ALLOWED_ORIGINS / CORS_PREVIEW_ORIGINS: "${o}" is not an exact origin (e.g. https://petali.netlify.app, no path, no trailing slash, no wildcard)`);
    if (e.NODE_ENV === 'production' && (u.protocol !== 'https:' || /^(localhost|127\.|\[::1\])/.test(u.hostname))) throw new ConfigError(`Invalid configuration:\n  - CORS_ALLOWED_ORIGINS / CORS_PREVIEW_ORIGINS: production allows public https origins only ("${o}")`);
  }
  const cookieSecure = e.WEB_COOKIE_SECURE ?? e.NODE_ENV === 'production';
  if (e.NODE_ENV === 'production' && !cookieSecure) throw new ConfigError('Invalid configuration:\n  - WEB_COOKIE_SECURE: production requires Secure cookies');

  // Canonical sender (1.7.0 readiness audit): every automated / transactional message comes from noreply@<ALEX_EMAIL_DOMAIN> (production: noreply@alex.lives-in-the.cloud).
  // An explicit EMAIL_FROM still wins; without one, the sender is derived from the verified domain instead of failing or inventing another address.
  const emailDomain = e.ALEX_EMAIL_DOMAIN ? e.ALEX_EMAIL_DOMAIN.trim().toLowerCase() : null;
  const emailFrom: string | null = e.EMAIL_FROM ?? (emailDomain && /^[a-z0-9.-]+$/.test(emailDomain) ? `Petali <noreply@${emailDomain}>` : null);
  if (e.EMAIL_PROVIDER !== 'none') {
    if (!e.EMAIL_API_KEY) throw new ConfigError('Invalid configuration:\n  - EMAIL_API_KEY: required when EMAIL_PROVIDER is set');
    if (!emailFrom) throw new ConfigError('Invalid configuration:\n  - EMAIL_FROM: required when EMAIL_PROVIDER is set (a sender on a domain verified with the provider), or set ALEX_EMAIL_DOMAIN and the sender becomes Petali <noreply@that-domain>');
  }
  // Alex Neurons accounting: the rate of the configured model must be known. A model that is not in the verified table needs BOTH rates from the operator;
  // nothing is guessed.
  if ((e.ALEX_AI_NEURONS_PER_M_INPUT === undefined) !== (e.ALEX_AI_NEURONS_PER_M_OUTPUT === undefined)) throw new ConfigError('Invalid configuration:\n  - ALEX_AI_NEURONS_PER_M_INPUT / ALEX_AI_NEURONS_PER_M_OUTPUT: set both or neither');
  const neuronRates = resolveRates(e.ALEX_AI_MODEL, { input: e.ALEX_AI_NEURONS_PER_M_INPUT, output: e.ALEX_AI_NEURONS_PER_M_OUTPUT });
  if (!neuronRates && e.CLOUDFLARE_ACCOUNT_ID && e.CLOUDFLARE_API_TOKEN && e.ALEX_DAILY_NEURONS_LIMIT > 0) throw new ConfigError(`Invalid configuration:\n  - ALEX_AI_MODEL: there is no verified Neuron rate for ${e.ALEX_AI_MODEL}. Set ALEX_AI_NEURONS_PER_M_INPUT and ALEX_AI_NEURONS_PER_M_OUTPUT from the Workers AI pricing page (${RATES_SOURCE}), or use a model from the verified list.`);
  let enforceFrom: number | null = null;
  if (e.EMAIL_VERIFICATION_ENFORCE_FROM) {
    enforceFrom = Date.parse(e.EMAIL_VERIFICATION_ENFORCE_FROM);
    if (!Number.isFinite(enforceFrom)) throw new ConfigError('Invalid configuration:\n  - EMAIL_VERIFICATION_ENFORCE_FROM: must be an ISO date-time, e.g. 2026-12-01T00:00:00Z');
  }
  const verifyBase = (e.EMAIL_VERIFY_BASE_URL ?? origins[0] ?? '').trim();
  if (e.EMAIL_VERIFY_BASE_URL) {
    let u: URL | null = null;
    try { u = new URL(verifyBase); } catch { /* reported below */ }
    if (!u || !/^https?:$/.test(u.protocol) || u.origin !== verifyBase) throw new ConfigError('Invalid configuration:\n  - EMAIL_VERIFY_BASE_URL: must be an origin (no path, no trailing slash)');
  }
  if (e.NODE_ENV === 'production' && e.EMAIL_PROVIDER !== 'none' && !/^https:\/\//.test(verifyBase)) throw new ConfigError('Invalid configuration:\n  - EMAIL_VERIFY_BASE_URL: production links must be https');

  // Alex sender: validated here so a typo fails at start-up, not when the first message is rejected by the provider.
  const alexDomain = e.ALEX_EMAIL_DOMAIN ? e.ALEX_EMAIL_DOMAIN.trim().toLowerCase() : null;
  if (alexDomain && !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(alexDomain)) throw new ConfigError('Invalid configuration:\n  - ALEX_EMAIL_DOMAIN: must be a plain domain name such as alex.example.com');
  if (e.ALEX_EMAIL_FROM) {
    if (e.EMAIL_PROVIDER === 'none') throw new ConfigError('Invalid configuration:\n  - ALEX_EMAIL_FROM: needs EMAIL_PROVIDER=resend and EMAIL_API_KEY (Alex sends through the same Resend account)');
    const addr = parseMailbox(e.ALEX_EMAIL_FROM);
    if (!addr) throw new ConfigError('Invalid configuration:\n  - ALEX_EMAIL_FROM: must look like "Alex <name@domain>" or "name@domain"');
    if (alexDomain && addr.domain !== alexDomain && !addr.domain.endsWith(`.${alexDomain}`)) throw new ConfigError('Invalid configuration:\n  - ALEX_EMAIL_FROM: the address must be on ALEX_EMAIL_DOMAIN (a domain verified in Resend)');
  }
  // 1.7.0 final: automated Alex emails come from "Petali Alex <noreply@domain>", never from alex@domain. A deployment that still carries the old address in
  // ALEX_EMAIL_FROM keeps working (the server must not fail to start over a sender), but it is sent from noreply@ on the same domain, and without a stated
  // ALEX_EMAIL_FROM the sender is derived from ALEX_EMAIL_DOMAIN.
  // Audit 1.7.0: the only permitted local parts are noreply@ (automated) and support@ (replies / inbound support). Any other local part on the verified domain
  // (alex@, hello@, no-reply@ ...) is sent as noreply@ on the same domain, so no deployment can send from a non-canonical address.
  let alexFrom: string | null = e.ALEX_EMAIL_FROM ?? null;
  if (alexFrom) { const a = parseMailbox(alexFrom); if (a && a.address.split('@')[0] !== 'noreply') alexFrom = `Petali Alex <noreply@${a.domain}>`; }
  else if (alexDomain && e.EMAIL_PROVIDER !== 'none') alexFrom = `Petali Alex <noreply@${alexDomain}>`;
  // Reply-To on the verified domain is always support@ (the monitored mailbox); a Reply-To on a different domain is the operator's own mailbox and is left alone.
  let alexReplyTo: string | null = e.ALEX_EMAIL_REPLY_TO ?? null;
  if (alexReplyTo) { const r = parseMailbox(alexReplyTo); if (r && alexDomain && (r.domain === alexDomain || r.domain.endsWith(`.${alexDomain}`)) && r.address.split('@')[0] !== 'support') alexReplyTo = `support@${r.domain}`; }
  // Support inbox: opting in (a webhook secret) requires everything the flow needs, so a half-configured inbox fails at start, not silently at the first message.
  const supportSecret = e.SUPPORT_WEBHOOK_SECRET ?? null;
  const supportAddress = e.SUPPORT_ADDRESS ?? (alexDomain ? `support@${alexDomain}` : null);
  if (supportSecret) {
    const missing: string[] = [];
    if (e.EMAIL_PROVIDER === 'none' || !e.EMAIL_API_KEY) missing.push('EMAIL_PROVIDER=resend and EMAIL_API_KEY (the same Resend account reads the received message and sends the notification)');
    if (!supportAddress) missing.push('SUPPORT_ADDRESS or ALEX_EMAIL_DOMAIN (the support address)');
    if (!e.SUPPORT_NOTIFY_TO) missing.push('SUPPORT_NOTIFY_TO (the mailbox that receives the notifications)');
    if (missing.length) throw new ConfigError(`Invalid configuration:\n  - SUPPORT_WEBHOOK_SECRET: the support inbox also needs ${missing.join('; ')}`);
  }
  for (const [k, v] of [['SUPPORT_ADDRESS', supportAddress], ['SUPPORT_NOTIFY_TO', e.SUPPORT_NOTIFY_TO ?? null], ['SUPPORT_NOTIFY_FROM', e.SUPPORT_NOTIFY_FROM ?? null]] as const) if (v && !parseMailbox(v)) throw new ConfigError(`Invalid configuration:\n  - ${k}: must look like "name@domain" or "Name <name@domain>"`);
  const notifyFrom = e.SUPPORT_NOTIFY_FROM ?? (alexDomain ? `Petali Support <noreply@${alexDomain}>` : null);
  if (e.ALEX_EMAIL_REPLY_TO && !parseMailbox(e.ALEX_EMAIL_REPLY_TO)) throw new ConfigError('Invalid configuration:\n  - ALEX_EMAIL_REPLY_TO: must look like "name@domain"');

  const GOOGLE_DEFAULTS = { authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs', issuers: ['https://accounts.google.com', 'accounts.google.com'] };
  const overridden = !!(e.GOOGLE_AUTH_URL || e.GOOGLE_TOKEN_URL || e.GOOGLE_JWKS_URL || e.GOOGLE_ISSUERS);
  if (overridden && e.NODE_ENV === 'production') throw new ConfigError('Invalid configuration:\n  - GOOGLE_AUTH_URL / GOOGLE_TOKEN_URL / GOOGLE_JWKS_URL / GOOGLE_ISSUERS: may only be set outside production (production always uses Google\'s own endpoints)');
  if ((e.GOOGLE_WEB_CLIENT_ID !== undefined) !== (e.GOOGLE_WEB_CLIENT_SECRET !== undefined)) throw new ConfigError('Invalid configuration:\n  - GOOGLE_WEB_CLIENT_ID and GOOGLE_WEB_CLIENT_SECRET must be set together');
  if ((e.GOOGLE_DESKTOP_CLIENT_ID !== undefined) !== (e.GOOGLE_DESKTOP_CLIENT_SECRET !== undefined)) throw new ConfigError('Invalid configuration:\n  - GOOGLE_DESKTOP_CLIENT_ID and GOOGLE_DESKTOP_CLIENT_SECRET must be set together');
  let webGoogle: Config['google']['web'] = null;
  if (e.GOOGLE_WEB_CLIENT_ID && e.GOOGLE_WEB_CLIENT_SECRET) {
    let ru: URL | null = null;
    try { ru = e.GOOGLE_WEB_REDIRECT_URI ? new URL(e.GOOGLE_WEB_REDIRECT_URI) : null; } catch { /* reported below */ }
    if (!ru || ru.search || ru.hash || ru.username || ru.password) throw new ConfigError('Invalid configuration:\n  - GOOGLE_WEB_REDIRECT_URI: required with the web client; an absolute URL without query or fragment (the exact "Authorized redirect URI" registered at Google)');
    if (e.NODE_ENV === 'production' && ru.protocol !== 'https:') throw new ConfigError('Invalid configuration:\n  - GOOGLE_WEB_REDIRECT_URI: production requires https');
    if (ru.protocol !== 'https:' && !(ru.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(ru.hostname))) throw new ConfigError('Invalid configuration:\n  - GOOGLE_WEB_REDIRECT_URI: must be https (http is allowed for localhost only)');
    webGoogle = { clientId: e.GOOGLE_WEB_CLIENT_ID, clientSecret: e.GOOGLE_WEB_CLIENT_SECRET, redirectUri: ru.toString() };
  }
  const google: Config['google'] = {
    web: webGoogle,
    desktop: e.GOOGLE_DESKTOP_CLIENT_ID && e.GOOGLE_DESKTOP_CLIENT_SECRET ? { clientId: e.GOOGLE_DESKTOP_CLIENT_ID, clientSecret: e.GOOGLE_DESKTOP_CLIENT_SECRET } : null,
    cookiePath: e.GOOGLE_COOKIE_PATH ?? e.WEB_COOKIE_PATH.replace(/\/session\/?$/, '') + '/google',
    authUrl: e.GOOGLE_AUTH_URL ?? GOOGLE_DEFAULTS.authUrl,
    tokenUrl: e.GOOGLE_TOKEN_URL ?? GOOGLE_DEFAULTS.tokenUrl,
    jwksUrl: e.GOOGLE_JWKS_URL ?? GOOGLE_DEFAULTS.jwksUrl,
    issuers: e.GOOGLE_ISSUERS ? e.GOOGLE_ISSUERS.split(',').map((x) => x.trim()).filter(Boolean) : GOOGLE_DEFAULTS.issuers,
  };


  return {
    env: e.NODE_ENV,
    host: e.HOST ?? (e.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    corsOrigins,
    databaseUrl: e.DATABASE_URL,
    databaseSsl: e.DATABASE_SSL,
    dbPoolMax: e.DB_POOL_MAX,
    jwtSecret: e.JWT_ACCESS_SECRET,
    jwtIssuer: e.JWT_ISSUER,
    jwtAudience: e.JWT_AUDIENCE,
    accessTokenTtlSeconds: e.ACCESS_TOKEN_TTL_SECONDS,
    refreshIdleDays: e.REFRESH_IDLE_DAYS,
    sessionMaxDays: e.SESSION_MAX_DAYS,
    argon2: {
      memoryCost: e.ARGON2_MEMORY_KIB,
      timeCost: e.ARGON2_TIME_COST,
      parallelism: e.ARGON2_PARALLELISM,
    },
    rateLimit: {
      register: e.RATE_LIMIT_REGISTER_MAX,
      login: e.RATE_LIMIT_LOGIN_MAX,
      refresh: e.RATE_LIMIT_REFRESH_MAX,
      sensitive: e.RATE_LIMIT_SENSITIVE_MAX,
      general: e.RATE_LIMIT_GENERAL_MAX,
      sync: e.RATE_LIMIT_SYNC_MAX,
      devices: e.RATE_LIMIT_DEVICES_MAX,
      deviceRemove: e.RATE_LIMIT_DEVICE_REMOVE_MAX,
      family: e.RATE_LIMIT_FAMILY_MAX,
      familyInvite: e.RATE_LIMIT_FAMILY_INVITE_MAX,
      alex: e.RATE_LIMIT_ALEX_MAX,
      alexMessage: e.RATE_LIMIT_ALEX_MESSAGE_MAX,
      feedback: e.FEEDBACK_RATE_LIMIT_MAX,
    },
    family: { inviteTtlMs: e.FAMILY_INVITE_TTL_DAYS * 86_400_000, transferTtlMs: e.FAMILY_TRANSFER_TTL_DAYS * 86_400_000, maxMembers: e.FAMILY_MAX_MEMBERS, maxPendingInvitations: e.FAMILY_MAX_PENDING_INVITATIONS },
    age: { consentAge: e.AGE_CONSENT_AGE, adultAge: e.AGE_ADULT_AGE, consentRequestTtlMs: e.PARENTAL_CONSENT_REQUEST_TTL_DAYS * 86_400_000, consentValidityMs: e.PARENTAL_CONSENT_VALIDITY_DAYS * 86_400_000 },
    sync: {
      userQuotaBytes: e.SYNC_USER_QUOTA_MB * 1024 * 1024,
      maxOpsPerPush: e.SYNC_MAX_OPS_PER_PUSH,
    },
    loginLockThreshold: e.LOGIN_LOCK_THRESHOLD,
    web: { allowedOrigins: origins, cookiePath: e.WEB_COOKIE_PATH, cookieSecure, cookieName: cookieSecure ? '__Secure-petali_rt' : 'petali_rt', rateLimit: e.RATE_LIMIT_WEB_MAX },
    google,
    newsletter: { tokenSecret: e.NEWSLETTER_TOKEN_SECRET ?? e.JWT_ACCESS_SECRET, apiBaseUrl: e.NEWSLETTER_API_BASE_URL ? e.NEWSLETTER_API_BASE_URL.replace(/\/+$/, '') : null, webBaseUrl: verifyBase, minIntervalDays: e.NEWSLETTER_MIN_INTERVAL_DAYS },
    email: { provider: e.EMAIL_PROVIDER, apiKey: e.EMAIL_API_KEY ?? null, apiUrl: e.EMAIL_API_URL.replace(/\/+$/, ''), from: emailFrom, replyTo: e.EMAIL_REPLY_TO ?? null, timeoutMs: e.EMAIL_TIMEOUT_MS, verifyBaseUrl: verifyBase, verifyTtlMs: e.EMAIL_VERIFY_TTL_HOURS * 3_600_000, enforceFrom },
    assistant: {
      ai: { accountId: e.CLOUDFLARE_ACCOUNT_ID && e.CLOUDFLARE_API_TOKEN ? e.CLOUDFLARE_ACCOUNT_ID : null, apiToken: e.CLOUDFLARE_ACCOUNT_ID && e.CLOUDFLARE_API_TOKEN ? e.CLOUDFLARE_API_TOKEN : null, model: e.ALEX_AI_MODEL, apiUrl: e.ALEX_AI_API_URL.replace(/\/+$/, ''), timeoutMs: e.ALEX_AI_TIMEOUT_MS, maxOutputTokens: e.ALEX_AI_MAX_OUTPUT_TOKENS },
      dailyNeuronsLimit: e.ALEX_DAILY_NEURONS_LIMIT, globalDailyNeurons: e.ALEX_GLOBAL_DAILY_NEURONS, neuronRates, globalDailyAiCalls: e.ALEX_GLOBAL_DAILY_AI_CALLS, maxMessageChars: e.ALEX_MAX_MESSAGE_CHARS, maxToolRounds: e.ALEX_MAX_TOOL_ROUNDS, proposalTtlSeconds: e.ALEX_PROPOSAL_TTL_SECONDS, emailsPerDay: e.ALEX_EMAILS_PER_DAY,
    },
    alex: { from: alexFrom, replyTo: alexReplyTo, domain: alexDomain, maxAttempts: e.ALEX_EMAIL_MAX_ATTEMPTS },
    support: { enabled: supportSecret !== null, webhookSecret: supportSecret, address: supportAddress ? (parseMailbox(supportAddress)?.address ?? null) : null, notifyTo: e.SUPPORT_NOTIFY_TO ?? null, notifyFrom, notifyMaxPerHour: e.SUPPORT_NOTIFY_MAX_PER_HOUR, attachmentMaxBytes: e.SUPPORT_ATTACHMENT_MAX_BYTES, maxAttachments: e.SUPPORT_MAX_ATTACHMENTS, feedbackMaxPerHour: e.FEEDBACK_MAX_PER_HOUR },
  };
}

// "Name <local@domain>" or "local@domain" -> { address, domain } or null. No control characters (header injection), one address only.
export function parseMailbox(value: string): { address: string; domain: string } | null {
  const m = /^(?:[^<>\r\n\0,;]*<([^<>\r\n\0,;\s]+)>|([^<>\r\n\0,;\s]+))\s*$/.exec(value.trim());
  const address = (m?.[1] ?? m?.[2] ?? '').toLowerCase();
  const at = /^([a-z0-9._%+-]{1,64})@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/.exec(address);
  return at ? { address, domain: at[2] as string } : null;
}
