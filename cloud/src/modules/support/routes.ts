import express, { Router } from 'express';
import type { Config } from '../../config/env';
import { verifySvix } from './signature';
import type { SupportService } from './service';

// POST /v1/support/inbound/resend : the Resend Inbound webhook. It must be mounted BEFORE the JSON parser (the signature covers the RAW bytes).
//   * disabled (no SUPPORT_WEBHOOK_SECRET)  -> 404, exactly like any unknown path: nothing reveals that an inbox exists;
//   * bad / missing / stale signature        -> 401 and NOTHING is parsed or stored;
//   * valid signature                        -> 200 {status}, or 503 {status:'retry'} while something temporary is missing (Resend then sends the event again).
export function supportRoutes(service: SupportService, config: Config, now: () => number = Date.now): Router {
  const r = Router();
  r.post('/inbound/resend', express.raw({ type: () => true, limit: '256kb' }), async (req, res, next) => {
    try {
      if (!config.support.enabled || !config.support.webhookSecret) { res.status(404).json({ error: { code: 'not_found', message: 'Not found.' } }); return; }
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const h = (n: string): string | undefined => { const v = req.headers[n]; return typeof v === 'string' ? v : undefined; };
      const v = verifySvix(raw, { id: h('svix-id'), timestamp: h('svix-timestamp'), signature: h('svix-signature') }, config.support.webhookSecret, now());
      if (!v.ok) { res.status(401).json({ error: { code: 'invalid_signature', message: 'Invalid webhook signature.' } }); return; }
      let event: unknown; try { event = JSON.parse(raw.toString('utf8')); } catch { res.status(400).json({ error: { code: 'invalid_json', message: 'The body is not JSON.' } }); return; }
      const out = await service.handleEvent(event);
      res.status(out.status === 'retry' ? 503 : 200).json(out);
    } catch (e) { next(e); }
  });
  return r;
}
