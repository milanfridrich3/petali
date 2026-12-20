import { Router } from 'express';
import type { Config } from '../../config/env';
import { parseBody } from '../../http/validate';
import { limiter } from '../../http/middleware';
import { FeedbackBody, type FeedbackService } from './service';

// POST /v1/feedback : public, no sign-in. Body: { type: bug|idea|other, message, email?, source?, website? (honeypot), elapsedMs }. Answers { status: "sent" }.
// Errors are the API's usual { error: { code, message } }: 400 validation_failed, 422 feedback_too_many_links, 429 rate_limited, 503 feedback_unavailable |
// feedback_delivery_failed | feedback_busy (all three with Retry-After; the form keeps the text). Mounted after the JSON parser (16 kB limit).
export function feedbackRoutes(service: FeedbackService, config: Config): Router {
  const r = Router();
  r.post('/', limiter(config.rateLimit.feedback, 3_600_000), async (req, res, next) => {
    try { res.json(await service.submit(parseBody(FeedbackBody, req))); } catch (e) { next(e); }
  });
  return r;
}
