import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { ProjectRepository } from '@shos/shared';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';

// RepositoryRegistry — Phase 7 execution isolation. Execution sessions
// may only target repositories the Founder registered for the project;
// the locator (absolute path / git URL) is resolved server-side and is
// the only thing a bridge ever sees. Callers supply a repo ID, never a
// raw path — a session cannot be pointed at an unregistered repository.

interface Row {
  id: string; project_id: string; name: string; kind: string;
  locator: string; is_default: number; created_at: string;
}

function toRepo(r: Row): ProjectRepository {
  return {
    id: r.id, projectId: r.project_id, name: r.name,
    kind: r.kind as ProjectRepository['kind'],
    locator: r.locator, isDefault: r.is_default === 1, createdAt: r.created_at,
  };
}

/**
 * Normalize a git_remote locator to the 'owner/repo[...]' slug cloud
 * backends (Devin's `repos` field) expect. Accepts 'owner/repo',
 * 'https://host/owner/repo(.git)' and 'git@host:owner/repo.git' —
 * never guesses a slug from a display name. Returns null when the
 * locator can't be reduced to a clean slug.
 */
export function gitRemoteSlug(locator: string): string | null {
  let s = locator.trim();
  const ssh = s.match(/^git@[^:]+:(.+)$/);
  if (ssh) s = ssh[1];
  else s = s.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\//i, '');
  s = s.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)+$/.test(s)) return null;
  return s;
}

export class RepositoryRegistry {
  constructor(private db: DatabaseSync, private events: EventLog) {}

  list(projectId: string): ProjectRepository[] {
    const rows = this.db.prepare(
      'SELECT * FROM project_repositories WHERE project_id = ? ORDER BY is_default DESC, created_at',
    ).all(projectId) as unknown as Row[];
    return rows.map(toRepo);
  }

  get(id: string): ProjectRepository {
    const row = this.db.prepare(
      'SELECT * FROM project_repositories WHERE id = ?',
    ).get(id) as Row | undefined;
    if (!row) throw notFound(`Repository '${id}'`);
    return toRepo(row);
  }

  /** Resolve the repo a delegation may target: explicit repoId, else the
   *  project's default, else null. Throws when repoId belongs elsewhere. */
  resolveFor(projectId: string, repoId?: string | null): ProjectRepository | null {
    if (repoId) {
      const repo = this.get(repoId);
      if (repo.projectId !== projectId) {
        throw new DomainError('BAD_INPUT',
          `repository '${repoId}' belongs to a different project`, 400);
      }
      return repo;
    }
    return this.list(projectId).find(r => r.isDefault) ?? null;
  }

  register(input: {
    projectId: string; name: string;
    kind: ProjectRepository['kind']; locator: string; isDefault?: boolean;
  }, actor: string): ProjectRepository {
    if (!input.name?.trim()) throw new DomainError('BAD_INPUT', 'repository name is required');
    if (!input.locator?.trim()) throw new DomainError('BAD_INPUT', 'repository locator is required');
    if (input.kind !== 'local_path' && input.kind !== 'git_remote') {
      throw new DomainError('BAD_INPUT', `kind must be 'local_path' | 'git_remote'`);
    }
    // Devin targets repos by slug — a git_remote locator must normalize
    // to 'owner/repo'. Validate at registration so a broken locator can't
    // sit in the registry until a dispatch fails on it.
    if (input.kind === 'git_remote' && !gitRemoteSlug(input.locator)) {
      throw new DomainError('BAD_INPUT',
        `git_remote locator '${input.locator}' can't be reduced to an ` +
        `owner/repo slug — register e.g. 'https://github.com/owner/repo' or 'owner/repo'`);
    }
    const locator = input.kind === 'local_path'
      ? path.resolve(input.locator.trim())
      : input.locator.trim();
    const id = newId('repo');
    // The first repo a project registers becomes the default — otherwise
    // resolveFor() finds nothing and every delegation fails REPO_REQUIRED
    // even though a repo exists.
    const isDefault =
      (input.isDefault || this.list(input.projectId).length === 0) ? 1 : 0;
    this.db.exec('BEGIN');
    try {
      if (isDefault) {
        this.db.prepare('UPDATE project_repositories SET is_default = 0 WHERE project_id = ?')
          .run(input.projectId);
      }
      this.db.prepare(`
        INSERT INTO project_repositories (id, project_id, name, kind, locator, is_default, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, input.projectId, input.name.trim(), input.kind, locator, isDefault, now());
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.events.append(input.projectId, 'repository.registered', actor,
      `Repository "${input.name.trim()}" registered (${input.kind}: ${locator})`,
      { data: { repoId: id, kind: input.kind } });
    return this.get(id);
  }

  setDefault(id: string, actor: string): ProjectRepository {
    const repo = this.get(id);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE project_repositories SET is_default = 0 WHERE project_id = ?')
        .run(repo.projectId);
      this.db.prepare('UPDATE project_repositories SET is_default = 1 WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.events.append(repo.projectId, 'repository.default', actor,
      `Repository "${repo.name}" is now the execution default`,
      { data: { repoId: id } });
    return this.get(id);
  }

  remove(id: string, actor: string): void {
    const repo = this.get(id);
    this.db.prepare('DELETE FROM project_repositories WHERE id = ?').run(id);
    this.events.append(repo.projectId, 'repository.removed', actor,
      `Repository "${repo.name}" removed from the registry`,
      { data: { repoId: id } });
  }
}
