import { classify, type AgePolicy } from '../../lib/age-policy';

// What the API shows about an account. The internal UUID of a user is never part of any response: clients identify
// an account by its Petali ID, and the server identifies the caller only by the verified access token.
export type UserRow = {
  id: string; petali_id: string; email: string; email_normalized: string; password_hash: string; display_name: string | null;
  email_verified_at: Date | null; email_changed_at: Date | null; password_changed_at: Date; password_usable?: boolean; two_factor_email_enabled?: boolean; deletion_requested_at: Date | null;
  date_of_birth?: Date | string | null; dob_required?: boolean;      // NEVER copied into a DTO: only the derived classification below is
  created_at: Date; updated_at: Date;
};

export type UserDto = {
  petaliId: string; email: string; emailVerified: boolean; displayName: string | null;
  createdAt: string; updatedAt: string; passwordChangedAt: string; deletionRequestedAt: string | null;
  accountType?: 'standard' | 'child'; ageBand?: 'child' | 'minor' | 'adult' | 'unknown'; consentRequired?: boolean; dateOfBirthMissing?: boolean;   // additive (1.7.0): derived from the date of birth, which itself is never returned
  twoFactorEmailEnabled?: boolean;   // additive (1.7.0 final): whether sign-in asks for an emailed code
  hasPassword: boolean;     // false for an account created through Google that has no password (Phase 7); additive, existing clients ignore it
};

// pg returns a DATE column as a Date at LOCAL midnight; reading it back with local getters gives the stored calendar date whatever the server time zone is.
export const dobToString = (v: Date | string | null | undefined): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  return `${String(v.getFullYear()).padStart(4, '0')}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
};
export type AgeContext = { policy: AgePolicy; now: () => number };

export const toUserDto = (u: UserRow, ctx?: AgeContext): UserDto => ({
  petaliId: u.petali_id,
  email: u.email,
  emailVerified: u.email_verified_at !== null,
  displayName: u.display_name,
  createdAt: u.created_at.toISOString(),
  updatedAt: u.updated_at.toISOString(),
  passwordChangedAt: u.password_changed_at.toISOString(),
  deletionRequestedAt: u.deletion_requested_at ? u.deletion_requested_at.toISOString() : null,
  hasPassword: u.password_usable !== false,
  twoFactorEmailEnabled: u.two_factor_email_enabled === true,
  ...(ctx ? (() => { const dob = dobToString(u.date_of_birth); const c = classify(dob, new Date(ctx.now()), ctx.policy); return { accountType: c.accountType, ageBand: c.ageBand, consentRequired: c.consentRequired, dateOfBirthMissing: dob === null && u.dob_required === true }; })() : {}),
});

export type SessionRow = {
  id: string; user_id: string; device_label: string | null; user_agent: string | null; ip_address: string | null;
  created_at: Date; last_used_at: Date; expires_at: Date; max_expires_at: Date; revoked_at: Date | null;
};

export const toSessionDto = (s: SessionRow, currentSessionId: string) => ({
  id: s.id,
  current: s.id === currentSessionId,
  deviceLabel: s.device_label,
  ipAddress: s.ip_address,
  createdAt: s.created_at.toISOString(),
  lastUsedAt: s.last_used_at.toISOString(),
  expiresAt: (s.expires_at < s.max_expires_at ? s.expires_at : s.max_expires_at).toISOString(),
});
