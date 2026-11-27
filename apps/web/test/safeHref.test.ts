import { describe, expect, it } from 'vitest';
import { safeHref } from '../src/lib/safeHref';

describe('safeHref', () => {
  it('keeps http, https and mailto links', () => {
    expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHref('http://example.com')).toBe('http://example.com');
    expect(safeHref('mailto:me@example.com')).toBe('mailto:me@example.com');
    expect(safeHref('  HTTPS://Example.com  ')).toBe('HTTPS://Example.com');
  });

  it('drops script and data links, including obfuscated ones', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
    ]) {
      expect(safeHref(bad), bad).toBeNull();
    }
  });

  it('drops relative, empty and missing links', () => {
    expect(safeHref('/chat')).toBeNull();
    expect(safeHref('#top')).toBeNull();
    expect(safeHref('')).toBeNull();
    expect(safeHref(undefined)).toBeNull();
    expect(safeHref(null)).toBeNull();
  });
});
