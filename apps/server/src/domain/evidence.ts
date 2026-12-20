import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { EvidenceItem, EvidenceKind, EvidenceStatus } from '@shos/shared';
import { EVIDENCE_KINDS, EVIDENCE_STATUSES } from '@shos/shared';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';

interface EvidenceRow {
  id: string; project_id: string; kind: string; statement: string;
  source: string; status: string; notes: string;
  created_by: string; created_at: string; updated_at: string;
}

function toEvidence(r: EvidenceRow): EvidenceItem {
  return {
    id: r.id, projectId: r.project_id,
    kind: r.kind as EvidenceKind, statement: r.statement,
    source: r.source, status: r.status as EvidenceStatus, notes: r.notes,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

const MAX_STATEMENT_CHARS = 2000;
const MAX_SOURCE_CHARS = 1000;
const MAX_NOTES_CHARS = 2000;

const bad = (msg: string) => new DomainError('BAD_INPUT', msg);

// The evidence register: every claim the proposal makes gets a first-class
// record. Entries start `unverified` (or `unknown`); only a human actor may
// set `verified`, and only with a non-empty source — agents assert, humans
// verify. Entries are never deleted: a wrong claim is `refuted`, keeping the
// audit trail honest.
export class EvidenceService {
  constructor(private db: DatabaseSync, private events: EventLog) {}

  list(projectId: string, filter: { kind?: EvidenceKind; status?: EvidenceStatus } = {}): EvidenceItem[] {
    let rows = this.db.prepare(
      'SELECT * FROM evidence WHERE project_id = ? ORDER BY created_at ASC',
    ).all(projectId) as unknown as EvidenceRow[];
    if (filter.kind) rows = rows.filter(r => r.kind === filter.kind);
    if (filter.status) rows = rows.filter(r => r.status === filter.status);
    return rows.map(toEvidence);
  }

  get(id: string): EvidenceItem {
    const row = this.db.prepare('SELECT * FROM evidence WHERE id = ?')
      .get(id) as EvidenceRow | undefined;
    if (!row) throw notFound(`Evidence '${id}'`);
    return toEvidence(row);
  }

  create(input: {
    projectId: string; kind: EvidenceKind; statement: string;
    source?: string; status?: EvidenceStatus; notes?: string;
  }, actor = 'human'): EvidenceItem {
    const item = this.validate({
      kind: input.kind,
      statement: input.statement,
      source: input.source ?? '',
      status: input.status ?? 'unverified',
      notes: input.notes ?? '',
    });
    // Agents may record claims but may not self-verify — the honesty gate
    // is human-side, same as task completion.
    if (!actor.startsWith('human') && item.status !== 'unverified' && item.status !== 'unknown') {
      throw new DomainError('BAD_INPUT',
        'agents can only record unverified/unknown evidence — verification requires a human');
    }
    const t = now();
    const e: EvidenceItem = {
      id: newId('ev'), projectId: input.projectId, ...item,
      createdBy: actor, createdAt: t, updatedAt: t,
    };
    this.db.prepare(`
      INSERT INTO evidence (id, project_id, kind, statement, source, status,
        notes, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.id, e.projectId, e.kind, e.statement, e.source, e.status,
      e.notes, e.createdBy, e.createdAt, e.updatedAt);
    this.events.append(e.projectId, 'evidence.recorded', actor,
      `Evidence recorded (${e.kind}): ${truncate(e.statement)}`,
      { data: { evidenceId: e.id, kind: e.kind, status: e.status } });
    return e;
  }

  update(id: string, patch: {
    kind?: EvidenceKind; statement?: string; source?: string;
    status?: EvidenceStatus; notes?: string;
  }, actor = 'human'): EvidenceItem {
    const cur = this.get(id);
    const next = this.validate({
      kind: patch.kind ?? cur.kind,
      statement: patch.statement ?? cur.statement,
      source: patch.source ?? cur.source,
      status: patch.status ?? cur.status,
      notes: patch.notes ?? cur.notes,
    });
    if (!actor.startsWith('human') && next.status !== 'unverified' && next.status !== 'unknown') {
      throw new DomainError('BAD_INPUT',
        'agents cannot verify or refute evidence — that is a human decision');
    }
    this.db.prepare(`
      UPDATE evidence SET kind = ?, statement = ?, source = ?, status = ?,
        notes = ?, updated_at = ? WHERE id = ?
    `).run(next.kind, next.statement, next.source, next.status, next.notes, now(), id);
    this.events.append(cur.projectId, 'evidence.updated', actor,
      `Evidence ${id} ${cur.status} → ${next.status}`,
      { data: { evidenceId: id, from: cur.status, to: next.status } });
    return this.get(id);
  }

  private validate(item: {
    kind: EvidenceKind; statement: string; source: string;
    status: EvidenceStatus; notes: string;
  }): { kind: EvidenceKind; statement: string; source: string; status: EvidenceStatus; notes: string } {
    if (!EVIDENCE_KINDS.includes(item.kind)) throw bad(`Invalid evidence kind '${item.kind}'`);
    if (!EVIDENCE_STATUSES.includes(item.status)) throw bad(`Invalid evidence status '${item.status}'`);
    const statement = item.statement.trim();
    if (!statement) throw bad('evidence statement is required');
    if (statement.length > MAX_STATEMENT_CHARS) throw bad('statement too long');
    const source = item.source.trim();
    if (source.length > MAX_SOURCE_CHARS) throw bad('source too long');
    const notes = item.notes.trim();
    if (notes.length > MAX_NOTES_CHARS) throw bad('notes too long');
    if (item.status === 'verified' && !source) {
      throw bad('verified evidence requires a source — where does the claim come from?');
    }
    return { kind: item.kind, statement, source, status: item.status, notes };
  }
}

function truncate(s: string, n = 80): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}
