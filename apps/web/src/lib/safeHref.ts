/**
 * Link sanitizer for model-generated Markdown.
 *
 * Chat answers come from AI models, which can be tricked (prompt injection)
 * into writing links such as `javascript:...` or `data:text/html,...`.
 * Clicking such a link would run code inside ModelHive with the user's session.
 * Only plain web links and email links are allowed; anything else (including
 * relative links) is rendered as text.
 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function safeHref(href: string | null | undefined): string | null {
  if (typeof href !== 'string') return null;
  const value = href.trim();
  if (!value) return null;
  // Control characters and whitespace inside a scheme are classic filter bypasses
  // ("java\tscript:"); a real URL never needs them.
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null; // relative or malformed
  }
  return ALLOWED_PROTOCOLS.has(url.protocol) ? value : null;
}
