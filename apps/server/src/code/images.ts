import type { CrewImage } from '../types.js';

/**
 * Free photos for agents from Wikimedia Commons (open licenses, attribution
 * kept). The server only talks to the Commons API and only downloads from
 * *.wikimedia.org, so this cannot be used to reach arbitrary hosts.
 */

const API = 'https://commons.wikimedia.org/w/api.php';
const USER_AGENT = 'ModelHive/0.1 (open-source multi-agent site builder)';
const MAX_BYTES = 320_000;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

interface CommonsPage {
  title?: string;
  imageinfo?: {
    thumburl?: string;
    mime?: string;
    descriptionurl?: string;
    extmetadata?: Record<string, { value?: string }>;
  }[];
}

function stripTags(value: string | undefined): string {
  return (value ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function isWikimediaUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'wikimedia.org' || url.hostname.endsWith('.wikimedia.org'));
  } catch {
    return false;
  }
}

export async function findCommonsImage(
  key: string,
  query: string,
  alt: string,
  signal: AbortSignal,
): Promise<CrewImage | null> {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `${query} filetype:bitmap`,
    gsrlimit: '6',
    prop: 'imageinfo',
    iiprop: 'url|mime|extmetadata',
    iiurlwidth: '800',
    origin: '*',
  });
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  const response = await fetch(`${API}?${params}`, { headers: { 'user-agent': USER_AGENT }, signal: timeout });
  if (!response.ok) return null;
  const data = (await response.json()) as { query?: { pages?: Record<string, CommonsPage> } };
  const pages = Object.values(data.query?.pages ?? {});
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (!info || !ALLOWED_TYPES.has(info.mime ?? '') || !isWikimediaUrl(info.thumburl)) continue;
    const meta = info.extmetadata ?? {};
    const license = stripTags(meta.LicenseShortName?.value) || 'см. источник';
    // Only freely licensed media.
    if (!/cc|public domain|pd|gfdl/i.test(license)) continue;
    const image = await fetch(info.thumburl, { headers: { 'user-agent': USER_AGENT }, signal: timeout, redirect: 'error' });
    const type = (image.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!image.ok || !ALLOWED_TYPES.has(type)) continue;
    const bytes = Buffer.from(await image.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_BYTES) continue;
    return {
      key,
      alt: alt || stripTags(page.title?.replace(/^File:/, '')),
      query,
      dataUri: `data:${type};base64,${bytes.toString('base64')}`,
      title: stripTags(page.title?.replace(/^File:/, '').replace(/\.[a-z]+$/i, '')),
      author: stripTags(meta.Artist?.value) || 'неизвестный автор',
      license,
      source:
        info.descriptionurl && /^https:\/\/commons\.wikimedia\.org\//.test(info.descriptionurl)
          ? info.descriptionurl
          : 'https://commons.wikimedia.org/',
    };
  }
  return null;
}
