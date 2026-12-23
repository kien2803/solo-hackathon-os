// Devin API v3 adapter — verified against docs.devin.ai/api-reference/v3:
//   POST   /v3/organizations/{org}/sessions            → {session_id, url, status}
//   GET    /v3/organizations/{org}/sessions/{id}       → {status, status_detail, acus_consumed, pull_requests[]}
//   GET    /v3/organizations/{org}/sessions/{id}/messages → {items[], end_cursor, has_next_page}
//   POST   /v3/organizations/{org}/sessions/{id}/messages {message}
//   DELETE /v3/organizations/{org}/sessions/{id}       → terminate (irreversible)
//   GET    /v3/self                                  → credential check
// status enum: new | claimed | running | exit | error | suspended | resuming
// status_detail (running): working | waiting_for_user | waiting_for_approval | finished
// status_detail (suspended): inactivity | user_request | usage_limit_exceeded |
//   out_of_credits | out_of_quota | no_quota_allocation | payment_declined |
//   org_usage_limit_exceeded | user_usage_limit_exceeded |
//   total_session_limit_exceeded | contract_expired | error
// A COMPLETED task reports status 'running' + status_detail 'finished' —
// 'exit' appears only once the session process ends. Reading `status`
// alone would poll a finished session as 'running' forever.
// Billing unit is the ACU — `acus_consumed` is an ACTUAL metric and is
// recorded into the usage ledger as such. Credentials stay server-side
// (SHOS_EXEC_DEVIN_*); starting a session requires explicit Founder
// confirmation (enforced in ExecutionService.delegate).
import { execFile } from 'node:child_process';
import type { ExecConfig } from '../../config.js';
import { DomainError } from '../../domain/errors.js';
import type { ExecutionSession, ExecPullRequest } from '@shos/shared';
import type {
  BridgeSessionStatus, CollectedResult, DispatchOutcome,
  ExecutionBridge, RemoteInfo, StopOutcome,
} from './bridge.js';

interface DevinSessionDoc {
  session_id?: string;
  url?: string;
  status?: string;
  status_detail?: string | null;
  acus_consumed?: number;
  pull_requests?: Array<{ pr_url?: string; url?: string; repo_name?: string }>;
  title?: string;
}

interface DevinMessagesDoc {
  items?: Array<{ message?: string; source?: string; created_at?: number }>;
  end_cursor?: string;
  has_next_page?: boolean;
}

// Exact-match status vocabularies — never substring-match (`finished`
// would otherwise match 'unfinished').
const STATUS_DONE = new Set(['exit', 'exited']);
const STATUS_BAD = new Set(['error', 'terminated', 'expired', 'failed']);
// 'suspended' needs the detail: inactivity/user_request are pauses the
// session can resume from (work, incl. PRs, may already exist) — only
// quota/credit/limit suspensions are true failures.
const SUSPEND_RESUMABLE = new Set(['inactivity', 'user_request', '']);

// ── GitHub verification (best-effort) ───────────────────────────────────
// Devin reports pull_requests URLs; GitHub is the source of truth for
// what a PR actually contains. `gh` is used when present — it carries
// the founder's own auth, so no new credential is needed. Every call is
// bounded and failure only degrades the report (PR stays unverified,
// never fabricated).

function gh(args: string[], timeoutMs: number): Promise<{ ok: boolean; out: string }> {
  return new Promise(resolve => {
    execFile('gh', args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && err.code === undefined) {
          resolve({ ok: false, out: (stderr || err.message || 'gh failed').slice(0, 300) });
          return;
        }
        resolve({ ok: !err, out: (err ? stderr : stdout).slice(-8 * 1024 * 1024) });
      });
  });
}

interface CheckRollupEntry {
  state?: string;      // StatusContext entries
  status?: string;     // CheckRun entries (COMPLETED/IN_PROGRESS/QUEUED…)
  conclusion?: string; // CheckRun result when completed (SUCCESS/FAILURE/…)
}

/** Collapse a gh statusCheckRollup array to 'SUCCESS' | 'FAILURE' |
 *  'PENDING' | '' (no checks). Two entry shapes: StatusContext carries
 *  `state`; CheckRun carries `status` + `conclusion`. Worst wins. */
export function rollupCheckStatus(checks: CheckRollupEntry[]): string {
  if (checks.length === 0) return '';
  const normalized = checks.map(c => {
    if (c.conclusion !== undefined || c.status !== undefined) {
      return c.conclusion || c.status || ''; // CheckRun
    }
    return c.state ?? '';                    // StatusContext
  }).filter(Boolean);
  const FAIL = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
  const PENDING = ['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED'];
  if (normalized.some(s => FAIL.includes(s))) return 'FAILURE';
  if (normalized.some(s => PENDING.includes(s))) return 'PENDING';
  // NEUTRAL/SKIPPED/STALE don't count as pending — a PR whose only checks
  // were skipped is effectively green.
  return 'SUCCESS';
}

/** Verify a PR URL via gh — state, title, size, CI rollup. Empty object on failure. */
async function verifyPr(url: string, timeoutMs: number): Promise<Partial<ExecPullRequest>> {
  const r = await gh(['pr', 'view', url, '--json',
    'state,title,additions,deletions,changedFiles,statusCheckRollup'], timeoutMs);
  if (!r.ok) return {};
  try {
    const d = JSON.parse(r.out) as Partial<ExecPullRequest> & {
      statusCheckRollup?: CheckRollupEntry[] | null;
    };
    return {
      state: d.state, title: d.title,
      additions: d.additions, deletions: d.deletions,
      changedFiles: d.changedFiles,
      checkStatus: rollupCheckStatus(
        Array.isArray(d.statusCheckRollup) ? d.statusCheckRollup : []),
    };
  } catch { return {}; }
}

/** Real unified diff for a PR — `gh pr diff` in patch form. */
async function prDiff(url: string, timeoutMs: number): Promise<string> {
  const r = await gh(['pr', 'diff', url, '--patch'], timeoutMs);
  return r.ok ? r.out.trim() : '';
}

function toPullRequests(doc: DevinSessionDoc): ExecPullRequest[] {
  return (doc.pull_requests ?? [])
    .map(p => ({ url: p.pr_url ?? p.url ?? '' }))
    .filter(p => p.url);
}

export class DevinBridge implements ExecutionBridge {
  name = 'devin';
  isDemo = false;

  constructor(private cfg: ExecConfig) {}

  private base(): string {
    return (this.cfg.devinBaseUrl ?? 'https://api.devin.ai').replace(/\/$/, '');
  }

  private requireCreds(): { key: string; org: string } {
    const key = this.cfg.devinApiKey;
    const org = this.cfg.devinOrgId;
    if (!key || !org) {
      throw new DomainError('EXEC_BACKEND_UNAVAILABLE',
        'Devin credentials not configured — set SHOS_EXEC_DEVIN_API_KEY and SHOS_EXEC_DEVIN_ORG_ID', 503);
    }
    return { key, org };
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { key } = this.requireCreds();
    let res: Response;
    try {
      res = await fetch(`${this.base()}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.cfg.pollTimeoutMs + this.cfg.dispatchTimeoutMs),
      });
    } catch (e) {
      throw new DomainError('EXEC_BACKEND_ERROR',
        `devin request failed: ${(e as Error).message}`, 502);
    }
    if (res.status === 429) {
      const retry = res.headers.get('retry-after');
      throw new DomainError('EXEC_RATE_LIMITED',
        `devin rate limited${retry ? ` — retry after ${retry}s` : ''}`, 429);
    }
    const text = await res.text();
    let doc: Record<string, unknown> = {};
    try { doc = text ? JSON.parse(text) : {}; } catch { /* non-JSON error body */ }
    if (!res.ok) {
      const detail = (doc.detail ?? doc.title ?? res.statusText) as string;
      const code = (doc.error_code ?? `http_${res.status}`) as string;
      throw new DomainError('EXEC_BACKEND_ERROR',
        `devin ${code}: ${detail}`, res.status >= 500 ? 502 : 400);
    }
    return doc as T;
  }

  private sessionPath(org: string, id: string): string {
    return `/v3/organizations/${encodeURIComponent(org)}/sessions/${encodeURIComponent(id)}`;
  }

  async dispatch(input: {
    sessionId: string; title: string; instructions: string; projectDir: string;
    repoSlug?: string | null; tags?: string[]; acuLimit?: number | null;
  }): Promise<DispatchOutcome> {
    const { org } = this.requireCreds();
    const body: Record<string, unknown> = {
      prompt: input.instructions,
      title: input.title.slice(0, 120),
      tags: ['base-solutions', `session:${input.sessionId}`, ...(input.tags ?? [])],
    };
    // Per-session spend cap: the caller's effective limit (lowest
    // applicable budget headroom) wins over the configured default.
    const acuLimit = input.acuLimit ?? this.cfg.devinMaxAcu;
    if (acuLimit != null) body.max_acu_limit = acuLimit;
    // Verified v3 field: `repos` takes 'owner/repo' slugs — resolved from
    // the project repository registry by delegate(), never a local path.
    if (input.repoSlug) body.repos = [input.repoSlug];
    const created = await this.req<DevinSessionDoc>(
      'POST', `/v3/organizations/${encodeURIComponent(org)}/sessions`, body);
    if (!created.session_id) {
      throw new DomainError('EXEC_BACKEND_ERROR',
        'devin session create returned no session_id', 502);
    }
    return {
      dispatchId: created.session_id,      // devin-… session id
      runId: created.url ?? null,          // session URL doubles as its locator
      worktree: null,                      // cloud session — no local worktree
      worktreeId: null,
    };
  }

  /** Raw session doc — the single probe both status() and remoteInfo()
   *  build on. Returns null on transient lookup failure. */
  private async doc(session: ExecutionSession): Promise<DevinSessionDoc | null> {
    if (!session.dispatchId) return null;
    try {
      const { org } = this.requireCreds();
      return await this.req<DevinSessionDoc>(
        'GET', this.sessionPath(org, session.dispatchId));
    } catch (e) {
      // Credential problems are configuration errors, not transient
      // lookups — surface them instead of masking as 'unknown'.
      if (e instanceof DomainError && e.message.includes('credentials not configured')) throw e;
      return null;
    }
  }

  private mapStatus(doc: DevinSessionDoc): BridgeSessionStatus {
    const st = (doc.status ?? '').toLowerCase();
    const detail = (doc.status_detail ?? '').toLowerCase();
    // A finished task says 'running' + 'finished' — check detail first.
    if (detail === 'finished' || STATUS_DONE.has(st)) return 'done';
    if (st === 'suspended') {
      return SUSPEND_RESUMABLE.has(detail) ? 'done' : 'failed';
    }
    if (STATUS_BAD.has(st)) return 'failed';
    return 'running';
  }

  async status(session: ExecutionSession): Promise<BridgeSessionStatus> {
    const doc = await this.doc(session);
    return doc ? this.mapStatus(doc) : 'unknown';
  }

  /** R1 — remote reason + PRs the session already produced, so a remote
   *  failure records WHY (e.g. 'suspended:out_of_quota') and a success
   *  records its pull requests. One API call, best-effort. */
  async remoteInfo(session: ExecutionSession): Promise<RemoteInfo> {
    const doc = await this.doc(session);
    if (!doc) return {};
    return {
      statusDetail: [doc.status, doc.status_detail].filter(Boolean).join(':') || undefined,
      pullRequests: toPullRequests(doc),
    };
  }

  async collect(session: ExecutionSession): Promise<CollectedResult> {
    const { org } = this.requireCreds();
    if (!session.dispatchId) return { output: '', diffSummary: '' };

    // Pull the chronological message log (a few pages is plenty for the
    // result artifact; the full log stays in Devin).
    const lines: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      // Verified pagination contract: the param is `after`, fed with the
      // previous page's `end_cursor` (docs.devin.ai pagination).
      const q = cursor ? `?after=${encodeURIComponent(cursor)}` : '';
      const msgs = await this.req<DevinMessagesDoc>(
        'GET', `${this.sessionPath(org, session.dispatchId)}/messages${q}`);
      for (const m of msgs.items ?? []) {
        if (m.message) lines.push(`[${m.source ?? '?'}] ${m.message}`);
      }
      if (!msgs.has_next_page || !msgs.end_cursor) break;
      cursor = msgs.end_cursor;
    }
    const output = lines.join('\n').slice(-24_000);

    // Pull requests are the honest "diff" a cloud session can report.
    // R1: verify each PR on GitHub (state/size via `gh pr view`) and
    // fetch the real unified diff (`gh pr diff`) — verification is
    // best-effort: a gh failure leaves the PR recorded but unverified.
    let diffSummary = '';
    let diffText = '';
    let pullRequests: ExecPullRequest[] = [];
    try {
      const doc = await this.req<DevinSessionDoc>(
        'GET', this.sessionPath(org, session.dispatchId));
      pullRequests = toPullRequests(doc);
      const lines: string[] = [];
      const diffs: string[] = [];
      for (const pr of pullRequests) {
        const v = await verifyPr(pr.url, this.cfg.pollTimeoutMs);
        Object.assign(pr, v);
        lines.push(v.state !== undefined
          ? `${pr.url} — ${v.state ?? '?'} · +${v.additions ?? '?'}/-${v.deletions ?? '?'} · ${v.changedFiles ?? '?'} file(s) · ${v.title ?? ''}`
          : `${pr.url} — unverified (gh unavailable)`);
        const patch = await prDiff(pr.url, this.cfg.pollTimeoutMs);
        if (patch) diffs.push(`# ${pr.url}\n${patch}`);
      }
      if (lines.length) diffSummary = `Pull requests:\n${lines.join('\n')}`;
      diffText = diffs.join('\n\n').slice(-256_000);
      if (doc.acus_consumed != null) {
        diffSummary += `${diffSummary ? '\n' : ''}ACU consumed: ${doc.acus_consumed}`;
      }
    } catch { /* session doc lookup is best-effort */ }
    return { output, diffSummary, pullRequests, diffText };
  }

  /** ACU actually consumed — an ACTUAL metric from the session doc. */
  async usage(session: ExecutionSession): Promise<{ acus: number | null }> {
    if (!session.dispatchId) return { acus: null };
    try {
      const { org } = this.requireCreds();
      const doc = await this.req<DevinSessionDoc>(
        'GET', this.sessionPath(org, session.dispatchId));
      return { acus: doc.acus_consumed ?? null };
    } catch {
      return { acus: null };
    }
  }

  /** Follow-up instruction into a running session. */
  async sendMessage(session: ExecutionSession, message: string): Promise<void> {
    const { org } = this.requireCreds();
    if (!session.dispatchId) {
      throw new DomainError('EXEC_STATE', 'session has no Devin session id', 409);
    }
    await this.req('POST',
      `${this.sessionPath(org, session.dispatchId)}/messages`, { message });
  }

  /** DELETE is confirmed termination — a failure means we can't prove it
   *  stopped, so the caller records 'abandoned', never 'stopped'. */
  async stop(session: ExecutionSession): Promise<StopOutcome> {
    if (!session.dispatchId) return 'stopped';
    try {
      const { org } = this.requireCreds();
      await this.req('DELETE', this.sessionPath(org, session.dispatchId));
      return 'stopped';
    } catch {
      return 'abandoned';
    }
  }
}
