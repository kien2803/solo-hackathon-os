import type { SearchConfig } from '../config.js';
import { DomainError } from '../domain/errors.js';
import { guardedFetch } from './ssrf.js';

// ResearchProvider — external knowledge behind the same honesty contract
// as LLMProvider: no configured backend means labelled synthetic results,
// never invented "facts" presented as real.
//
// Agents reach this through the typed `research.search` / `research.fetch`
// tools (capability `research.web`). Fetching is http/https-only,
// time- and size-bounded — it is a reading tool, not a browser.

export interface ResearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface FetchedPage {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

export interface ResearchProvider {
  name: string;
  isDemo: boolean;
  search(query: string, limit?: number): Promise<ResearchResult[]>;
  fetch(url: string): Promise<FetchedPage>;
}

const DEMO_LABEL = '[DEMO RESULT — not a real source]';

export class DemoResearchProvider implements ResearchProvider {
  name = 'demo';
  isDemo = true;

  async search(query: string, limit = 5): Promise<ResearchResult[]> {
    const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'query';
    return Array.from({ length: Math.min(limit, 5) }, (_, i) => ({
      title: `${DEMO_LABEL} Synthetic result ${i + 1} for "${query.slice(0, 60)}"`,
      url: `https://demo.invalid/research/${slug}/${i + 1}`,
      snippet:
        `Demo research provider has no web access — this placeholder exercises ` +
        `the search→fetch→cite pipeline only. Configure SHOS_SEARCH_PROVIDER/` +
        `SHOS_SEARCH_API_KEY for real results.`,
    }));
  }

  async fetch(url: string): Promise<FetchedPage> {
    assertHttpUrl(url);
    return {
      url,
      title: `${DEMO_LABEL} ${url}`,
      text:
        `Demo fetch placeholder. Nothing was retrieved — a real fetch tool ` +
        `would return extracted page text here.`,
      truncated: false,
    };
  }
}

// Brave Search adapter — one REST call, API key in a header (server-side
// only; the key never reaches the browser or tool arguments).
export class BraveResearchProvider implements ResearchProvider {
  name = 'brave';
  isDemo = false;

  constructor(private cfg: SearchConfig) {}

  async search(query: string, limit = 5): Promise<ResearchResult[]> {
    const res = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.min(limit, 20)}`,
      {
        headers: { 'X-Subscription-Token': this.cfg.apiKey ?? '', 'Accept': 'application/json' },
        signal: AbortSignal.timeout(this.cfg.fetchTimeoutMs),
      },
    );
    if (!res.ok) {
      throw new DomainError('RESEARCH_UPSTREAM',
        `search request failed (HTTP ${res.status}) — check SHOS_SEARCH_API_KEY`, 502);
    }
    const data = await res.json() as {
      web?: { results?: { title?: string; url?: string; description?: string }[] };
    };
    return (data.web?.results ?? [])
      .filter(r => r.url)
      .slice(0, limit)
      .map(r => ({ title: r.title ?? '', url: r.url!, snippet: r.description ?? '' }));
  }

  async fetch(url: string): Promise<FetchedPage> {
    const res = await guardedFetch(url, {
      timeoutMs: this.cfg.fetchTimeoutMs,
      allowPrivate: this.cfg.allowPrivate ?? false,
      headers: { 'Accept': 'text/html,application/xhtml+xml,text/plain' },
    });
    if (!res.ok) {
      throw new DomainError('RESEARCH_FETCH', `fetch failed (HTTP ${res.status})`, 502);
    }
    // Bounded read: res.text() loads the entire body into memory before
    // the cap applies — an unbounded page on an agent-controlled URL
    // could OOM the server. Read one byte past the cap to detect
    // truncation, then drop the excess.
    const maxBytes = this.cfg.fetchMaxChars * 4;
    const raw = await readBounded(res, maxBytes + 1);
    const truncated = raw.length > maxBytes;
    const html = truncated ? raw.slice(0, maxBytes) : raw;
    const title = html.match(/<title[^>]*>([^<]{0,200})<\/title>/i)?.[1]?.trim() ?? url;
    const text = stripHtml(html).slice(0, this.cfg.fetchMaxChars);
    return { url: res.url || url, title, text, truncated };
  }
}

// Stream the response body with a byte cap — never holds more than
// `cap` decoded characters in memory.
async function readBounded(res: Response, cap: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || out.length >= cap) break;
      out += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return out;
}

function assertHttpUrl(url: string): string {
  let parsed: URL;
  try { parsed = new URL(url); } catch {
    throw new DomainError('BAD_ARGS', `invalid url '${url}'`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DomainError('BAD_ARGS', `only http/https URLs can be fetched ('${parsed.protocol}')`);
  }
  return parsed.toString();
}

// Minimal HTML→text extraction: drop scripts/styles/tags, collapse
// whitespace. Deliberately crude — enough for citation snippets, not a
// readability engine.
function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

export function resolveResearchProvider(cfg: SearchConfig): ResearchProvider {
  if (cfg.provider === 'brave' && cfg.apiKey) return new BraveResearchProvider(cfg);
  return new DemoResearchProvider();
}
