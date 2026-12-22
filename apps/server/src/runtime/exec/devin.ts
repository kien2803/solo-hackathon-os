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
import type { ExecConfig } from '../../config.js';
import { DomainError } from '../../domain/errors.js';
import type { ExecutionSession } from '@shos/shared';
import type {
  BridgeSessionStatus, CollectedResult, DispatchOutcome,
  ExecutionBridge, StopOutcome,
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

  async status(session: ExecutionSession): Promise<BridgeSessionStatus> {
    if (!session.dispatchId) return 'unknown';
    let doc: DevinSessionDoc;
    try {
      const { org } = this.requireCreds();
      doc = await this.req<DevinSessionDoc>(
        'GET', this.sessionPath(org, session.dispatchId));
    } catch (e) {
      // Credential problems are configuration errors, not transient
      // lookups — surface them instead of masking as 'unknown'.
      if (e instanceof DomainError && e.message.includes('credentials not configured')) throw e;
      return 'unknown'; // transient lookup failure — keep last known state
    }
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
    let diffSummary = '';
    try {
      const doc = await this.req<DevinSessionDoc>(
        'GET', this.sessionPath(org, session.dispatchId));
      const prs = (doc.pull_requests ?? [])
        .map(p => p.pr_url ?? p.url).filter(Boolean);
      if (prs.length) diffSummary = `Pull requests:\n${prs.join('\n')}`;
      if (doc.acus_consumed != null) {
        diffSummary += `${diffSummary ? '\n' : ''}ACU consumed: ${doc.acus_consumed}`;
      }
    } catch { /* session doc lookup is best-effort */ }
    return { output, diffSummary };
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
