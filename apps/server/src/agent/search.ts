import { config } from '../env.js';
import { parseDuckDuckGoHtml, parseDuckDuckGoLite, type SearchHit } from './html.js';
import { guardedFetch, type DnsLookup } from './ssrf.js';

export interface SearchDeps {
  signal: AbortSignal;
  tavilyKey?: string;
  braveKey?: string;
  fetchImpl?: typeof fetch;
  lookup?: DnsLookup;
  limit?: number;
}

async function searchTavily(query: string, deps: SearchDeps, key: string): Promise<SearchHit[]> {
  const response = await guardedFetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ api_key: key, query, max_results: deps.limit ?? 5, include_answer: false, search_depth: 'basic' }),
    signal: deps.signal,
    timeoutMs: 12_000,
    maxBytes: 400_000,
    fetchImpl: deps.fetchImpl,
    lookup: deps.lookup,
  });
  if (response.status >= 400) throw new Error(`Tavily HTTP ${response.status}`);
  const parsed = JSON.parse(response.body) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  return (parsed.results ?? [])
    .map((item) => ({
      title: (item.title ?? '').slice(0, 180),
      url: item.url ?? '',
      snippet: (item.content ?? '').slice(0, 400),
    }))
    .filter((item) => item.title && item.url.startsWith('http'))
    .slice(0, deps.limit ?? 5);
}

async function searchBrave(query: string, deps: SearchDeps, key: string): Promise<SearchHit[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${deps.limit ?? 5}`;
  const response = await guardedFetch(url, {
    headers: { 'x-subscription-token': key, accept: 'application/json' },
    signal: deps.signal,
    timeoutMs: 12_000,
    maxBytes: 400_000,
    fetchImpl: deps.fetchImpl,
    lookup: deps.lookup,
  });
  if (response.status >= 400) throw new Error(`Brave HTTP ${response.status}`);
  const parsed = JSON.parse(response.body) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
  return (parsed.web?.results ?? [])
    .map((item) => ({
      title: (item.title ?? '').slice(0, 180),
      url: item.url ?? '',
      snippet: (item.description ?? '').slice(0, 400),
    }))
    .filter((item) => item.title && item.url.startsWith('http'))
    .slice(0, deps.limit ?? 5);
}

async function searchDuckDuckGo(query: string, deps: SearchDeps): Promise<SearchHit[]> {
  const headers = { 'user-agent': 'Mozilla/5.0 (compatible; ModelHive/1.0)' };
  const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await guardedFetch(htmlUrl, {
    signal: deps.signal,
    timeoutMs: 12_000,
    maxBytes: 800_000,
    fetchImpl: deps.fetchImpl,
    lookup: deps.lookup,
    headers,
  });
  const htmlHits = response.status < 400 ? parseDuckDuckGoHtml(response.body, deps.limit ?? 5) : [];
  if (htmlHits.length > 0) return htmlHits;
  const lite = await guardedFetch(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, {
    signal: deps.signal,
    timeoutMs: 12_000,
    maxBytes: 800_000,
    fetchImpl: deps.fetchImpl,
    lookup: deps.lookup,
    headers,
  });
  if (lite.status >= 400) throw new Error(`Поиск HTTP ${lite.status}`);
  return parseDuckDuckGoLite(lite.body, deps.limit ?? 5);
}

/**
 * Tavily, then Brave, then keyless DuckDuckGo HTML.
 * A failed provider does not stop the next one.
 */
export async function searchWeb(query: string, deps: SearchDeps): Promise<{ provider: string; hits: SearchHit[] }> {
  const tavilyKey = deps.tavilyKey ?? config.tavilyApiKey;
  const braveKey = deps.braveKey ?? config.braveApiKey;
  const errors: string[] = [];
  if (tavilyKey) {
    try {
      const hits = await searchTavily(query, deps, tavilyKey);
      if (hits.length > 0) return { provider: 'tavily', hits };
      errors.push('Tavily ничего не нашёл');
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Tavily');
    }
  }
  if (braveKey) {
    try {
      const hits = await searchBrave(query, deps, braveKey);
      if (hits.length > 0) return { provider: 'brave', hits };
      errors.push('Brave ничего не нашёл');
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Brave');
    }
  }
  try {
    const hits = await searchDuckDuckGo(query, deps);
    if (hits.length > 0) return { provider: 'duckduckgo', hits };
    errors.push('DuckDuckGo ничего не нашёл');
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'DuckDuckGo');
  }
  throw new Error(errors[errors.length - 1] ?? 'Поиск не дал результатов');
}
