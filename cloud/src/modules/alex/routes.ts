import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { limiter, requireAuth } from '../../http/middleware';
import { parseBody, validateParam } from '../../http/validate';
import { badRequest } from '../../lib/errors';
import type { AuthService } from '../auth/service';
import type { VerificationService } from '../auth/verification';
import type { ConsentService } from '../consent/service';
import { contextSchema } from './prompt';
import type { AlexService } from './service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lang = z.enum(['cs', 'en']);
const messageSchema = z.strictObject({ clientMessageId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/), text: z.string().min(1).max(4000), context: contextSchema });
const toolResultsSchema = z.strictObject({
  results: z.array(z.strictObject({ callId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), ok: z.boolean(), data: z.unknown().optional(), code: z.string().regex(/^[a-z_]{1,40}$/).optional() })).min(1).max(8),
  context: contextSchema,
});
const decisionSchema = z.strictObject({ decision: z.enum(['confirm', 'cancel']), argsHash: z.string().regex(/^[0-9a-f]{64}$/), lang });
const resultSchema = z.strictObject({ results: z.array(z.strictObject({ opId: z.string().regex(/^op[0-9]{1,2}$/), ok: z.boolean(), verified: z.boolean().optional(), code: z.string().regex(/^[a-z_]{1,40}$/).optional() })).min(1).max(8), lang });

// /v1/alex: everything needs a signed-in, verified, consent-cleared account (same gates as devices and family). A conversation is only ever visible to its owner.
export function alexRoutes(auth: AuthService, alex: AlexService, config: Config, verification: VerificationService, consent: ConsentService): Router {
  const r = Router();
  r.use(limiter(config.rateLimit.alex, 900_000));
  r.use(requireAuth(auth)); r.use(verification.gate); r.use(consent.gate);
  const msgLimit = limiter(config.rateLimit.alexMessage, 900_000);
  const uid = (req: { auth?: { userId: string } }) => (req.auth as { userId: string }).userId;
  const id = validateParam('id', UUID_RE);

  r.get('/status', async (req, res, next) => { try { res.json(await alex.status(uid(req))); } catch (e) { next(e); } });
  r.get('/conversations', async (req, res, next) => {
    try { const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) }).safeParse(req.query); if (!q.success) throw badRequest('validation_failed', 'The query is not valid.'); res.json(await alex.listConversations(uid(req), q.data.limit)); } catch (e) { next(e); }
  });
  r.post('/conversations', async (req, res, next) => { try { res.status(201).json(await alex.createConversation(uid(req))); } catch (e) { next(e); } });
  r.get('/conversations/:id', id, async (req, res, next) => { try { res.json(await alex.getConversation(uid(req), req.params['id'] as string)); } catch (e) { next(e); } });
  r.delete('/conversations/:id', id, async (req, res, next) => { try { res.json(await alex.deleteConversation(uid(req), req.params['id'] as string)); } catch (e) { next(e); } });
  r.post('/conversations/:id/messages', msgLimit, id, async (req, res, next) => {
    try { const b = parseBody(messageSchema, req); res.json(await alex.sendMessage(uid(req), req.params['id'] as string, b)); } catch (e) { next(e); }
  });
  r.post('/conversations/:id/tool-results', msgLimit, id, async (req, res, next) => {
    try { const b = parseBody(toolResultsSchema, req); res.json(await alex.submitToolResults(uid(req), req.params['id'] as string, b as Parameters<AlexService['submitToolResults']>[2])); } catch (e) { next(e); }
  });
  r.post('/proposals/:id/decision', id, async (req, res, next) => {
    try { const b = parseBody(decisionSchema, req); res.json(await alex.decide(uid(req), req.params['id'] as string, b)); } catch (e) { next(e); }
  });
  r.post('/proposals/:id/result', id, async (req, res, next) => {
    try { const b = parseBody(resultSchema, req); res.json(await alex.reportResult(uid(req), req.params['id'] as string, b as Parameters<AlexService['reportResult']>[2])); } catch (e) { next(e); }
  });
  return r;
}
