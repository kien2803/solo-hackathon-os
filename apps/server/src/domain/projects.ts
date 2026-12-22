import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { Project } from '@shos/shared';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { WorkspaceManager } from '../workspace/workspace.js';

interface ProjectRow {
  id: string; name: string; description: string; goal: string;
  status: string; exec_backend: string; app_url: string;
  created_at: string; updated_at: string;
}

function toProject(r: ProjectRow): Project {
  return {
    id: r.id, name: r.name, description: r.description, goal: r.goal,
    status: r.status as Project['status'],
    execBackend: r.exec_backend ?? '',
    appUrl: r.app_url ?? '',
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export class ProjectService {
  constructor(
    private db: DatabaseSync,
    private events: EventLog,
    private workspace: WorkspaceManager,
  ) {}

  list(): Project[] {
    const rows = this.db.prepare(
      'SELECT * FROM projects ORDER BY created_at DESC',
    ).all() as unknown as ProjectRow[];
    return rows.map(toProject);
  }

  get(id: string): Project {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined;
    if (!row) throw notFound(`Project '${id}'`);
    return toProject(row);
  }

  create(input: { name: string; description?: string; goal?: string }, actor = 'human'): Project {
    if (!input.name?.trim()) {
      throw new DomainError('BAD_INPUT', 'Project name is required');
    }
    const t = now();
    const project: Project = {
      id: newId('prj'), name: input.name.trim(),
      description: input.description ?? '', goal: input.goal ?? '',
      status: 'active', execBackend: '', appUrl: '', createdAt: t, updatedAt: t,
    };
    this.db.prepare(`
      INSERT INTO projects (id, name, description, goal, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(project.id, project.name, project.description, project.goal,
      project.status, project.createdAt, project.updatedAt);
    this.workspace.seedProject(project.id, project.name);
    this.events.append(project.id, 'project.created', actor, `Project "${project.name}" created`);
    return project;
  }

  update(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'goal' | 'status' | 'execBackend' | 'appUrl'>>, actor = 'human'): Project {
    const project = this.get(id);
    if (patch.status && !['active', 'paused', 'archived'].includes(patch.status)) {
      throw new DomainError('BAD_STATUS', `Invalid project status '${patch.status}'`);
    }
    if (patch.appUrl != null && patch.appUrl !== '') {
      let u: URL;
      try { u = new URL(patch.appUrl); } catch {
        throw new DomainError('BAD_INPUT', `Invalid app URL '${patch.appUrl}'`);
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        throw new DomainError('BAD_INPUT', `App URL must be http(s), got '${u.protocol}'`);
      }
    }
    const next = { ...project, ...patch, id: project.id, updatedAt: now() };
    this.db.prepare(`
      UPDATE projects SET name = ?, description = ?, goal = ?, status = ?, exec_backend = ?, app_url = ?, updated_at = ?
      WHERE id = ?
    `).run(next.name, next.description, next.goal, next.status, next.execBackend, next.appUrl, next.updatedAt, id);
    this.events.append(id, 'project.updated', actor, `Project "${next.name}" updated`,
      { data: { changed: Object.keys(patch) } });
    return this.get(id);
  }

  /** Phase 7 — per-project execution routing; '' = use the global default. */
  execBackendOf(id: string): string {
    return this.get(id).execBackend ?? '';
  }
}
