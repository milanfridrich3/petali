import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { limiter, requireAuth } from '../../http/middleware';
import { parseBody } from '../../http/validate';
import type { AuthService } from '../auth/service';
import type { ConsentService } from './service';

const codeSchema = z.strictObject({ code: z.string().trim().toUpperCase().min(8).max(20) });
const withdrawSchema = z.strictObject({ childPetaliId: z.string().trim().min(4).max(32) });
const dobSchema = z.strictObject({ dateOfBirth: z.string().trim().min(8).max(10) });

// /v1/consent: everything about the age of an account and the approval of a child account. Deliberately NOT behind the consent gate (a child must be able to
// ask for approval) and no response ever contains a date of birth.
export function consentRoutes(auth: AuthService, consent: ConsentService, config: Config): Router {
  const r = Router();
  const strict = limiter(config.rateLimit.sensitive, 900_000);
  r.use(requireAuth(auth));
  const me = (req: { auth?: { userId: string; sessionId: string } }) => (req.auth as { userId: string }).userId;

  r.get('/status', async (req, res, next) => { try { res.json(await consent.statusFor(me(req))); } catch (e) { next(e); } });
  r.put('/date-of-birth', strict, async (req, res, next) => { try { res.json(await consent.setDateOfBirth(me(req), parseBody(dobSchema, req).dateOfBirth)); } catch (e) { next(e); } });
  r.post('/request', strict, async (req, res, next) => { try { res.status(201).json(await consent.requestApproval(me(req))); } catch (e) { next(e); } });
  r.post('/approve', strict, async (req, res, next) => { try { res.json(await consent.approve(me(req), parseBody(codeSchema, req).code)); } catch (e) { next(e); } });
  r.post('/reject', strict, async (req, res, next) => { try { res.json(await consent.reject(me(req), parseBody(codeSchema, req).code)); } catch (e) { next(e); } });
  r.post('/withdraw', strict, async (req, res, next) => { try { res.json(await consent.withdraw(me(req), parseBody(withdrawSchema, req).childPetaliId)); } catch (e) { next(e); } });
  r.get('/children', async (req, res, next) => { try { res.json({ children: await consent.listChildren(me(req)) }); } catch (e) { next(e); } });
  return r;
}
