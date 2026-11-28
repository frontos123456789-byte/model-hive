import { load } from 'cheerio';

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export function extractReadableText(html: string, maxChars = 12_000): { title: string; text: string } {
  const $ = load(html);
  $('script, style, noscript, svg, iframe, canvas, form, nav, footer, header, aside').remove();
  const title = $('title').first().text().replace(/\s+/g, ' ').trim() || $('h1').first().text().replace(/\s+/g, ' ').trim();
  const article = $('article').first();
  const main = $('main').first();
  const root = article.length > 0 ? article : main.length > 0 ? main : $('body');
  const text = root
    .text()
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title: title.slice(0, 200), text: text.slice(0, maxChars) };
}

function decodeDuckLink(href: string): string {
  const value = href.trim();
  if (!value) return '';
  try {
    const absolute = value.startsWith('//') ? `https:${value}` : value;
    const url = new URL(absolute, 'https://duckduckgo.com');
    const target = url.searchParams.get('uddg');
    if (target) return target;
  } catch {
    return '';
  }
  if (value.startsWith('http://') || value.startsWith('https://')) return value;
  return '';
}

/** Parse the keyless DuckDuckGo HTML results page. */
export function parseDuckDuckGoHtml(html: string, limit = 5): SearchHit[] {
  const $ = load(html);
  const hits: SearchHit[] = [];
  $('.result, .web-result').each((_, element) => {
    if (hits.length >= limit) return;
    const node = $(element);
    const link = node.find('a.result__a').first();
    const title = link.text().replace(/\s+/g, ' ').trim();
    const url = decodeDuckLink(link.attr('href') ?? '');
    const snippet = node.find('.result__snippet').first().text().replace(/\s+/g, ' ').trim();
    if (!title || !url.startsWith('http')) return;
    hits.push({ title: title.slice(0, 180), url, snippet: snippet.slice(0, 400) });
  });
  return hits;
}

/** Lite HTML uses `a.result-link` instead of `.result`. */
export function parseDuckDuckGoLite(html: string, limit = 5): SearchHit[] {
  const $ = load(html);
  const hits: SearchHit[] = [];
  $('a.result-link').each((_, element) => {
    if (hits.length >= limit) return;
    const link = $(element);
    const title = link.text().replace(/\s+/g, ' ').trim();
    const url = decodeDuckLink(link.attr('href') ?? '');
    if (!title || !url.startsWith('http')) return;
    const snippet = link.parent().nextAll().find('.result-snippet').first().text().replace(/\s+/g, ' ').trim();
    hits.push({ title: title.slice(0, 180), url, snippet: snippet.slice(0, 400) });
  });
  return hits;
}
