// Date of birth and age classification (Petali 1.7.0 Phase 2). Pure functions: no database, no clock of their own.
//
// What is decided here, and what is NOT:
//   * A date of birth must be a real calendar date, in the past, not before 1900-01-01. Nothing else is validated: there is NO minimum age, because
//     a minimum age is a legal / product decision that has not been made (see legal/OWNER-REVIEW.md, section H).
//   * Classification is DERIVED from the date and the operator's thresholds, never stored, so it cannot go stale when a child grows up.
//   * Three outcomes, deliberately not one "under N" rule:
//       child     younger than the age of digital consent: needs verified parental consent before cloud features unlock;
//       minor     from that age up to adulthood: an ordinary account that has no consent step, but cannot administer a family;
//       adult     from the adult age: an ordinary account that may approve a child and administer a family.
//     A legacy account with no date of birth is 'unknown': it keeps working exactly as before and is never treated as a child.
//   * The thresholds (AGE_CONSENT_AGE = 15, AGE_ADULT_AGE = 18) are configuration. 15 is the age of digital consent in the Czech Republic as the
//     owner's legal review materials state it; whether it applies to Petali's processing at all is a point for a lawyer, not code.
//   * A birthday on 29 February counts as 1 March in years without one (the later date), so a person is never classified older than they are.
export type AgePolicy = { consentAge: number; adultAge: number };
export type AgeBand = 'child' | 'minor' | 'adult' | 'unknown';
export type AccountType = 'child' | 'standard';
export type Classification = { accountType: AccountType; ageBand: AgeBand; consentRequired: boolean; canAdministerFamily: boolean; canApproveChildren: boolean };

export type DobResult = { ok: true; value: string } | { ok: false; reason: 'format' | 'invalid_date' | 'future' | 'too_old' };

const RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function parseDateOfBirth(input: unknown, now: Date): DobResult {
  if (typeof input !== 'string') return { ok: false, reason: 'format' };
  const m = RE.exec(input);
  if (!m) return { ok: false, reason: 'format' };
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return { ok: false, reason: 'invalid_date' };
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const given = Date.UTC(y, mo - 1, d);
  if (given > today) return { ok: false, reason: 'future' };
  if (y < 1900) return { ok: false, reason: 'too_old' };
  return { ok: true, value: input };
}

// Whole years completed on the UTC calendar day of `at`.
export function ageOn(dob: string, at: Date): number {
  const m = RE.exec(dob);
  if (!m) throw new Error('invalid date of birth');
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const ty = at.getUTCFullYear(); const tm = at.getUTCMonth() + 1; const td = at.getUTCDate();
  if (mo === 2 && d === 29 && daysIn(ty, 2) === 28) { /* no 29 February this year: the birthday counts from 1 March */ return ty - y - (tm < 3 ? 1 : 0); }
  let age = ty - y;
  if (tm < mo || (tm === mo && td < d)) age -= 1;
  return age;
}

export function assertPolicy(p: AgePolicy): AgePolicy {
  if (!(Number.isInteger(p.consentAge) && Number.isInteger(p.adultAge) && p.consentAge > 0 && p.consentAge <= p.adultAge)) throw new Error('AGE_CONSENT_AGE must not be greater than AGE_ADULT_AGE');
  return p;
}

export function classify(dob: string | null | undefined, now: Date, policy: AgePolicy): Classification {
  if (!dob) return { accountType: 'standard', ageBand: 'unknown', consentRequired: false, canAdministerFamily: true, canApproveChildren: false };
  const age = ageOn(dob, now);
  if (age < policy.consentAge) return { accountType: 'child', ageBand: 'child', consentRequired: true, canAdministerFamily: false, canApproveChildren: false };
  if (age < policy.adultAge) return { accountType: 'standard', ageBand: 'minor', consentRequired: false, canAdministerFamily: false, canApproveChildren: false };
  return { accountType: 'standard', ageBand: 'adult', consentRequired: false, canAdministerFamily: true, canApproveChildren: true };
}
