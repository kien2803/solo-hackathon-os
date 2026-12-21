import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { Artifact, ArtifactStatus, ArtifactType } from '@shos/shared';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { WorkspaceManager } from '../workspace/workspace.js';
import { normalizeRelPath } from '../workspace/workspace.js';
import type { TaskService } from './tasks.js';

interface ArtifactRow {
  id: string; project_id: string; name: string; type: string; path: string;
  owner_agent: string; version: number; status: string;
  source_task_id: string | null; created_at: string; updated_at: string;
}

function toArtifact(r: ArtifactRow): Artifact {
  return {
    id: r.id, projectId: r.project_id, name: r.name,
    type: r.type as ArtifactType, path: r.path, ownerAgent: r.owner_agent,
    version: r.version, status: r.status as ArtifactStatus,
    sourceTaskId: r.source_task_id, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

const ARTIFACT_TYPES: ArtifactType[] = ['markdown', 'code', 'json', 'diagram', 'report', 'other'];

export class ArtifactManager {
  tasks!: TaskService; // wired post-construction

  constructor(
    private db: DatabaseSync,
    private events: EventLog,
    private workspace: WorkspaceManager,
  ) {}

  list(projectId: string): Artifact[] {
    const rows = this.db.prepare(
      'SELECT * FROM artifacts WHERE project_id = ? ORDER BY updated_at DESC',
    ).all(projectId) as unknown as ArtifactRow[];
    return rows.map(toArtifact);
  }

  get(id: string): Artifact {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as ArtifactRow | undefined;
    if (!row) throw notFound(`Artifact '${id}'`);
    return toArtifact(row);
  }

  // Creates the artifact record AND writes its content into the workspace.
  // Paths are normalized so './a.md' and 'a/a.md' share one registry row and
  // one file. If a file already exists at path, content must be provided —
  // otherwise create() would silently truncate it.
  create(input: {
    projectId: string; name: string; path: string;
    type?: ArtifactType; ownerAgent?: string; sourceTaskId?: string;
    content?: string; status?: ArtifactStatus;
  }, actor = 'human'): Artifact {
    if (input.type && !ARTIFACT_TYPES.includes(input.type)) {
      throw new DomainError('BAD_INPUT', `Invalid artifact type '${input.type}'`);
    }
    const relPath = normalizeRelPath(input.path);
    if (relPath === '') throw new DomainError('BAD_INPUT', 'Artifact path is required');
    const existing = this.db.prepare(
      'SELECT id FROM artifacts WHERE project_id = ? AND path = ?',
    ).get(input.projectId, relPath);
    if (existing) {
      throw new DomainError('PATH_TAKEN', `Artifact already registered at ${relPath}`, 409);
    }
    if (input.content === undefined && this.workspace.exists(input.projectId, relPath)) {
      throw new DomainError('CONTENT_REQUIRED',
        `File already exists at ${relPath} — provide content to adopt it as v1`, 400);
    }
    const t = now();
    const artifact: Artifact = {
      id: newId('art'), projectId: input.projectId,
      name: input.name.trim() || relPath,
      type: input.type ?? guessType(relPath),
      path: relPath, ownerAgent: input.ownerAgent ?? actor,
      version: 1, status: input.status ?? 'draft',
      sourceTaskId: input.sourceTaskId ?? null,
      createdAt: t, updatedAt: t,
    };
    this.workspace.writeFile(input.projectId, relPath, input.content ?? '');
    this.db.prepare(`
      INSERT INTO artifacts (id, project_id, name, type, path, owner_agent, version,
        status, source_task_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(artifact.id, artifact.projectId, artifact.name, artifact.type, artifact.path,
      artifact.ownerAgent, artifact.version, artifact.status, artifact.sourceTaskId,
      artifact.createdAt, artifact.updatedAt);
    this.db.prepare(`
      INSERT INTO artifact_versions (id, artifact_id, version, note, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(newId('artv'), artifact.id, 1, 'created', actor, t);
    if (artifact.sourceTaskId) this.tasks?.linkArtifact(artifact.sourceTaskId, artifact.id);
    this.events.append(artifact.projectId, 'artifact.created', actor,
      `Artifact "${artifact.name}" created (v1)`,
      { taskId: artifact.sourceTaskId, data: { artifactId: artifact.id, path: artifact.path } });
    return artifact;
  }

  readContent(id: string): string {
    const a = this.get(id);
    return this.workspace.exists(a.projectId, a.path)
      ? this.workspace.readFile(a.projectId, a.path)
      : '';
  }

  // Write a new version of the artifact's file.
  updateContent(id: string, content: string, actor = 'human', note = ''): Artifact {
    const a = this.get(id);
    const version = a.version + 1;
    const t = now();
    this.workspace.writeFile(a.projectId, a.path, content);
    this.db.prepare('UPDATE artifacts SET version = ?, updated_at = ? WHERE id = ?')
      .run(version, t, id);
    this.db.prepare(`
      INSERT INTO artifact_versions (id, artifact_id, version, note, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(newId('artv'), id, version, note, actor, t);
    this.events.append(a.projectId, 'artifact.updated', actor,
      `Artifact "${a.name}" → v${version}`,
      { taskId: a.sourceTaskId, data: { artifactId: id, version } });
    return this.get(id);
  }

  updateStatus(id: string, status: ArtifactStatus, actor = 'human'): Artifact {
    if (!['draft', 'review', 'approved', 'archived'].includes(status)) {
      throw new DomainError('BAD_STATUS', `Invalid artifact status '${status}'`);
    }
    const a = this.get(id);
    this.db.prepare('UPDATE artifacts SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now(), id);
    this.events.append(a.projectId, 'artifact.status_changed', actor,
      `Artifact "${a.name}": ${a.status} → ${status}`, { data: { artifactId: id } });
    return this.get(id);
  }

  versions(id: string): { version: number; note: string; createdBy: string; createdAt: string }[] {
    this.get(id);
    const rows = this.db.prepare(`
      SELECT version, note, created_by, created_at FROM artifact_versions
      WHERE artifact_id = ? ORDER BY version DESC
    `).all(id) as unknown as { version: number; note: string; created_by: string; created_at: string }[];
    return rows.map(r => ({ version: r.version, note: r.note, createdBy: r.created_by, createdAt: r.created_at }));
  }
}

function guessType(p: string): ArtifactType {
  if (p.endsWith('.md')) return 'markdown';
  if (p.endsWith('.mmd')) return 'diagram';
  if (p.endsWith('.json')) return 'json';
  if (/\.(ts|tsx|js|jsx|py|sql|css|html)$/.test(p)) return 'code';
  return 'other';
}
