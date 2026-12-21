import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { TeamMessage, TeamMessageKind } from '@shos/shared';
import { parseJson } from '../db/database.js';

// TeamBoard — the shared room (Blueprint 3.3). Three feeds:
// founder posts, handoff notices, reporter summaries, and notable
// activity events. Read side is a single chronological list.

interface Row {
  id: string; project_id: string; kind: string; actor: string;
  content: string; refs: string; created_at: string;
}

function toMessage(r: Row): TeamMessage {
  return {
    id: r.id, projectId: r.project_id, kind: r.kind as TeamMessageKind,
    actor: r.actor, content: r.content,
    refs: parseJson(r.refs, {}), createdAt: r.created_at,
  };
}

export class TeamBoard {
  constructor(private db: DatabaseSync) {}

  post(projectId: string, kind: TeamMessageKind, actor: string, content: string,
    refs: TeamMessage['refs'] = {}): TeamMessage {
    const msg: TeamMessage = {
      id: newId('tmsg'), projectId, kind, actor, content, refs, createdAt: now(),
    };
    this.db.prepare(`
      INSERT INTO team_messages (id, project_id, kind, actor, content, refs, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(msg.id, projectId, kind, actor, content, JSON.stringify(refs), msg.createdAt);
    return msg;
  }

  list(projectId: string, limit = 100): TeamMessage[] {
    const rows = this.db.prepare(
      'SELECT * FROM team_messages WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    ).all(projectId, limit) as unknown as Row[];
    return rows.map(toMessage).reverse();
  }
}
