/**
 * Google sign-in allowlist.
 *
 * Without it, *any* Google account could sign in and spend the server's
 * provider API keys. `ALLOWED_EMAILS` is a comma-separated list of emails that
 * may sign in; matching is case-insensitive and ignores surrounding spaces.
 */

export function parseAllowedEmails(raw: string | undefined): Set<string> {
  const emails = new Set<string>();
  for (const part of (raw ?? '').split(',')) {
    const email = part.trim().toLowerCase();
    if (email) emails.add(email);
  }
  return emails;
}

export type GoogleSignInDecision = 'ok' | 'allowlist_empty' | 'email_not_allowed' | 'email_unverified';

/**
 * Pure decision so it can be unit-tested.
 * - Production with an empty allowlist: refuse everyone (fail closed).
 * - Development with an empty allowlist: allow (keeps local setup simple).
 * - Otherwise the email must be on the list and verified by Google.
 */
export function googleSignInDecision(input: {
  email: string;
  emailVerified: boolean | undefined;
  allowed: Set<string>;
  isProduction: boolean;
}): GoogleSignInDecision {
  if (input.allowed.size === 0) return input.isProduction ? 'allowlist_empty' : 'ok';
  if (input.emailVerified === false) return 'email_unverified';
  return input.allowed.has(input.email.trim().toLowerCase()) ? 'ok' : 'email_not_allowed';
}
