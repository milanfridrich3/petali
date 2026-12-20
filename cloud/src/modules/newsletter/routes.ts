import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { clientInfo, limiter, requireAuth } from '../../http/middleware';
import { parseBody } from '../../http/validate';
import type { AuthService } from '../auth/service';
import { CONSENT_TEXT_VERSION, type NewsletterService } from './service';

const setSchema = z.strictObject({ subscribed: z.boolean(), consentTextVersion: z.string().min(1).max(40).optional() });
const tokenSchema = z.strictObject({ token: z.string().min(10).max(200) });

export function newsletterRoutes(auth: AuthService, svc: NewsletterService, config: Config): Router {
  const r = Router(); const QUARTER = 900_000;
  const uid = (req: { auth?: unknown }): string => (req.auth as { userId: string }).userId;

  // The signed-in person's own state and choice. The wording version they saw is sent back so the record shows what they agreed to.
  r.get('/', requireAuth(auth), async (req, res, next) => { try { res.json({ ...(await svc.get(uid(req))), consentTextVersion: undefined, currentConsentTextVersion: CONSENT_TEXT_VERSION }); } catch (e) { next(e); } });
  r.get('/history', requireAuth(auth), async (req, res, next) => { try { res.json({ events: await svc.history(uid(req)) }); } catch (e) { next(e); } });
  r.put('/', limiter(config.rateLimit.sensitive, QUARTER), requireAuth(auth), async (req, res, next) => {
    try { const b = parseBody(setSchema, req); res.json(await svc.set(uid(req), b.subscribed, 'settings', b.consentTextVersion ?? CONSENT_TEXT_VERSION)); } catch (e) { next(e); }
  });

  // PUBLIC (no sign-in): the unsubscribe page of the website posts here. It is a POST so a mail scanner that merely opens the link cannot unsubscribe anyone by
  // accident or be used to fish for valid tokens by GET.
  r.post('/unsubscribe', limiter(config.rateLimit.sensitive, QUARTER), async (req, res, next) => {
    try { const b = parseBody(tokenSchema, req); res.json(await svc.unsubscribeByToken(b.token, 'email_link')); } catch (e) { next(e); }
  });

  // RFC 8058 one-click: the mail client POSTs "List-Unsubscribe=One-Click" to the URL of the List-Unsubscribe header, which carries the token in the query.
  r.post('/unsubscribe/one-click', limiter(config.rateLimit.sensitive, QUARTER), async (req, res, next) => {
    try {
      void clientInfo; const token = typeof req.query['token'] === 'string' ? req.query['token'] : '';
      res.json(await svc.unsubscribeByToken(token, 'one_click'));
    } catch (e) { next(e); }
  });
  return r;
}
