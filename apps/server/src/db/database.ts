import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync as DatabaseSyncT } from 'node:sqlite';

// Single access point for node:sqlite — isolates the stdlib driver so a
// swap (e.g. better-sqlite3) never touches domain code.
// createRequire bypasses bundler resolution: Vite 5's builtin list
// predates node:sqlite and would fail to resolve it under vitest.
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => DatabaseSyncT;
};
export type DatabaseSync = DatabaseSyncT;

const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        goal TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        assigned_agent TEXT NOT NULL DEFAULT 'human',
        status TEXT NOT NULL DEFAULT 'pending',
        priority TEXT NOT NULL DEFAULT 'medium',
        dependencies TEXT NOT NULL DEFAULT '[]',
        acceptance_criteria TEXT NOT NULL DEFAULT '[]',
        artifacts TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_tasks_project ON tasks(project_id);

      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        capabilities TEXT NOT NULL DEFAULT '[]',
        model TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        current_task_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE artifacts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'other',
        path TEXT NOT NULL,
        owner_agent TEXT NOT NULL DEFAULT 'human',
        version INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'draft',
        source_task_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, path)
      );

      CREATE TABLE artifact_versions (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id),
        version INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(artifact_id, version)
      );

      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        task_id TEXT,
        type TEXT NOT NULL,
        actor TEXT NOT NULL,
        message TEXT NOT NULL,
        data TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_events_project ON events(project_id, created_at);
      CREATE INDEX idx_events_task ON events(task_id);

      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        task_id TEXT,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        risk TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        requested_by TEXT NOT NULL,
        resolved_by TEXT,
        resolution TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX idx_approvals_project ON approvals(project_id, status);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE agent_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        task_id TEXT NOT NULL REFERENCES tasks(id),
        agent_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        demo INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'running',
        iterations INTEGER NOT NULL DEFAULT 0,
        artifacts_written INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT '',
        trace_path TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX idx_runs_task ON agent_runs(task_id);
      CREATE INDEX idx_runs_project ON agent_runs(project_id);
    `,
  },
  {
    version: 3,
    // Debugger produces RCA/fix-report artifacts — it needs artifact.write.
    sql: `
      UPDATE agents SET capabilities = '["workspace.read","logs.read","code.edit","test.run","artifact.write"]'
      WHERE id = 'debugger';
    `,
  },
  {
    version: 4,
    // Dreamer roster: add innovator, update display metadata, and trim
    // capabilities to the tools that actually exist. IDs stay stable so
    // historical tasks/runs keep resolving.
    sql: `
      -- Only upgrade a populated roster: on a fresh DB seedIfEmpty() owns the
      -- full insert (an unconditional INSERT would make the seed see n>0 and
      -- leave a one-agent table).
      INSERT INTO agents
        (id, name, role, description, capabilities, model, status, current_task_id, created_at)
      SELECT 'innovator', 'Innovation Researcher', 'Innovation Research',
        'Explores solution concepts, meaningful differentiation, AI necessity, organizer API fit, risks. Delivers innovation/solution-concept.md.',
        '["workspace.read","artifact.write"]', NULL, 'idle', NULL, datetime('now')
      WHERE EXISTS (SELECT 1 FROM agents)
        AND NOT EXISTS (SELECT 1 FROM agents WHERE id = 'innovator');

      UPDATE agents SET name = 'Orchestrator', role = 'Chief of Staff',
        description = 'Breaks the approved goal into tasks, tracks dependencies, surfaces decisions, reports progress. Delivers reports/progress-report.md.',
        capabilities = '["task.decompose","task.assign","review.verify"]'
      WHERE id = 'orchestrator';

      UPDATE agents SET name = 'Product Strategist', role = 'Product Strategy',
        description = 'Defines users, pain, current workflow, alternatives, willingness-to-pay hypotheses, validation plan. Delivers research/problem-brief.md.',
        capabilities = '["workspace.read","artifact.write"]'
      WHERE id = 'research';

      UPDATE agents SET name = 'Solution Architect', role = 'Solution Architecture',
        description = 'Defines system boundaries, components, data flow, API contracts, evaluation, privacy, failure handling. Delivers architecture/solution-architecture.md.',
        capabilities = '["workspace.read","artifact.write"]'
      WHERE id = 'architect';

      UPDATE agents SET name = 'MVP Builder', role = 'MVP Planning',
        description = 'Turns approved design into an MVP backlog, acceptance criteria, build sequence, and coding-agent prompts. Delivers implementation/mvp-build-plan.md.',
        capabilities = '["workspace.read","artifact.write"]'
      WHERE id = 'builder';

      UPDATE agents SET name = 'Critic / Jury Reviewer', role = 'Jury Review',
        description = 'Challenges assumptions, tests the proposal against the competition rubric, checks evidence and demo quality. Delivers testing/jury-review.md.',
        capabilities = '["workspace.read","artifact.write"]'
      WHERE id = 'evaluator';

      UPDATE agents SET name = 'Debugger', role = 'Failure Analysis',
        description = 'On-demand root-cause analysis of actual failures with reproducible evidence. Delivers testing/failure-analysis.md.',
        capabilities = '["workspace.read","artifact.write"]'
      WHERE id = 'debugger';
    `,
  },
  {
    version: 5,
    // M7: evidence register — first-class records backing every claim.
    // Producing agents get evidence.record so runs can log claims (always
    // recorded as `unverified`; only a human verifies, and only with a
    // source). No DELETE — refuted entries stay as audit trail.
    sql: `
      CREATE TABLE evidence (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        kind TEXT NOT NULL,
        statement TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'unverified',
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_evidence_project ON evidence(project_id, status);

      UPDATE agents SET capabilities = '["workspace.read","artifact.write","evidence.record"]'
      WHERE id IN ('research','innovator','architect','builder','evaluator','debugger')
        AND capabilities NOT LIKE '%evidence.record%';
    `,
  },
  {
    version: 6,
    // M10+M11: execution sessions + new typed capabilities.
    // `execution.delegate` — handoff to an external coding agent (Orca
    // worker); only the MVP Builder holds it. `research.web` — bounded web
    // search/fetch; the Strategist and Innovation Researcher hold it.
    sql: `
      CREATE TABLE execution_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        task_id TEXT REFERENCES tasks(id),
        agent_id TEXT NOT NULL,
        backend TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'dispatched',
        instructions TEXT NOT NULL,
        worktree TEXT,
        dispatch_id TEXT,
        result_summary TEXT NOT NULL DEFAULT '',
        diff_summary TEXT NOT NULL DEFAULT '',
        verify_command TEXT NOT NULL DEFAULT '',
        verify_status TEXT NOT NULL DEFAULT '',
        verify_output TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_exec_project ON execution_sessions(project_id, status);
      CREATE INDEX idx_exec_task ON execution_sessions(task_id);

      UPDATE agents SET capabilities = '["workspace.read","artifact.write","evidence.record","execution.delegate"]'
      WHERE id = 'builder' AND capabilities NOT LIKE '%execution.delegate%';

      UPDATE agents SET capabilities = '["workspace.read","artifact.write","evidence.record","research.web"]'
      WHERE id IN ('research','innovator') AND capabilities NOT LIKE '%research.web%';
    `,
  },
  {
    version: 7,
    // Phase 0 (blueprint V1): persist backend namespace metadata — Orca
    // Run id and the full worktree selector — so sessions keep provenance
    // for future cleanup and multi-backend routing.
    sql: `
      ALTER TABLE execution_sessions ADD COLUMN run_id TEXT;
      ALTER TABLE execution_sessions ADD COLUMN worktree_id TEXT;
    `,
  },
  {
    version: 8,
    // Blueprint V1 Phase 1: skill packs are versioned repo files; the DB
    // tracks what was loaded (checksum detects drift) and which packs are
    // assigned to which agent. Assignments never grant capabilities —
    // the resolver intersects suggested tools with agent.capabilities.
    sql: `
      CREATE TABLE skills (
        id TEXT PRIMARY KEY,              -- 'skillId@version'
        skill_id TEXT NOT NULL,
        version TEXT NOT NULL,
        kind TEXT NOT NULL,               -- 'agent' | 'shared'
        description TEXT NOT NULL DEFAULT '',
        checksum TEXT NOT NULL,
        path TEXT NOT NULL,               -- repo-relative pack dir
        manifest TEXT NOT NULL,           -- full manifest JSON
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        UNIQUE(skill_id, version)
      );

      CREATE TABLE agent_skill_assignments (
        agent_id TEXT NOT NULL,
        skill_id TEXT NOT NULL REFERENCES skills(id),
        assigned_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, skill_id)
      );
    `,
  },
  {
    version: 9,
    // Blueprint V1 Phase 2: persistent Founder↔agent conversations.
    // Messages record which skill versions were active for a turn and the
    // provider usage returned — provenance for the Phase 4 usage ledger.
    sql: `
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        agent_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'archived'
        task_id TEXT REFERENCES tasks(id),       -- set on convert-to-task
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_conv_project ON conversations(project_id, updated_at);

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        role TEXT NOT NULL,                       -- 'founder' | 'agent' | 'system'
        content TEXT NOT NULL,
        skills TEXT NOT NULL DEFAULT '[]',        -- skill ids active this turn
        usage TEXT,                               -- JSON usage record (agent turns)
        provider TEXT,                            -- provider name (agent turns)
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_msg_conv ON messages(conversation_id, created_at);
    `,
  },
  {
    version: 10,
    // Blueprint V1 Phase 3: auditable agent↔agent handoffs + the shared
    // team room (founder posts, handoff notices, reporter summaries,
    // notable events). `handoff.create` is a capability like any other —
    // granted to all seven agents so specialists can pass work on.
    sql: `
      CREATE TABLE agent_handoffs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        from_agent TEXT NOT NULL,
        to_agent TEXT NOT NULL,
        task_id TEXT REFERENCES tasks(id),        -- origin task (context)
        result_task_id TEXT REFERENCES tasks(id), -- spawned on accept+createTask
        objective TEXT NOT NULL,
        findings TEXT NOT NULL DEFAULT '',
        artifacts TEXT NOT NULL DEFAULT '[]',
        evidence TEXT NOT NULL DEFAULT '[]',
        open_questions TEXT NOT NULL DEFAULT '',
        acceptance_criteria TEXT NOT NULL DEFAULT '',
        next_action TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted | rejected
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_handoffs_project ON agent_handoffs(project_id, created_at);

      CREATE TABLE team_messages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        kind TEXT NOT NULL,             -- 'founder' | 'reporter' | 'handoff' | 'event'
        actor TEXT NOT NULL,
        content TEXT NOT NULL,
        refs TEXT NOT NULL DEFAULT '{}', -- {handoffId?, taskId?, eventType?}
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_team_project ON team_messages(project_id, created_at);

      UPDATE agents SET capabilities = replace(capabilities, ']', ',"handoff.create"]')
      WHERE capabilities NOT LIKE '%handoff.create%';
    `,
  },
  {
    version: 11,
    // Blueprint V1 Phase 4: the usage ledger + budget policies.
    // Honesty rule: metric_source distinguishes 'actual' (provider-
    // reported), 'estimated' (known pricing basis) and 'unavailable' —
    // an estimate is never presented as actual consumption.
    sql: `
      CREATE TABLE usage_records (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        agent_id TEXT,
        conversation_id TEXT,
        task_id TEXT,
        execution_session_id TEXT,
        provider TEXT NOT NULL,
        model TEXT,
        kind TEXT NOT NULL,             -- 'llm_tokens' | 'devin_acu' | 'session_count'
        input_tokens INTEGER,
        output_tokens INTEGER,
        units REAL,                     -- provider-specific units (ACU for Devin)
        metric_source TEXT NOT NULL,    -- 'actual' | 'estimated' | 'unavailable'
        cost_estimate REAL,             -- only when a pricing basis is known
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_usage_project ON usage_records(project_id, created_at);
      CREATE INDEX idx_usage_agent ON usage_records(agent_id);
      CREATE INDEX idx_usage_session ON usage_records(execution_session_id);

      CREATE TABLE budget_policies (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,            -- 'agent' | 'task' | 'project' | 'devin_sessions'
        scope_id TEXT NOT NULL DEFAULT '',
        metric TEXT NOT NULL,           -- 'total_tokens' | 'acus' | 'sessions' | 'cost'
        max_value REAL NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 12,
    // Repair: an earlier v10 form appended ',"handoff.create"' AFTER the
    // closing bracket (`capabilities || ...`), leaving e.g.
    // '["a","b"],"handoff.create"' — invalid JSON that parses as [] and
    // silently strips every agent's capabilities (CAPABILITY_DENIED on
    // all tool calls). Restore the valid array. Targets only the exact
    // corruption pattern; other invalid values are left visible ([]),
    // never guessed at.
    sql: `
      UPDATE agents
      SET capabilities = replace(capabilities, '],"handoff.create"', ',"handoff.create"]')
      WHERE NOT json_valid(capabilities)
        AND capabilities LIKE '%],"handoff.create"';
    `,
  },
  {
    version: 13,
    // Phase 7 — execution isolation: a per-project repository registry and
    // per-project backend routing. Sessions may only target registered
    // repos — never a caller-supplied path.
    sql: `
      CREATE TABLE project_repositories (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        name TEXT NOT NULL,
        kind TEXT NOT NULL,             -- 'local_path' | 'git_remote'
        locator TEXT NOT NULL,          -- absolute path or git URL
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_repos_project ON project_repositories(project_id);

      ALTER TABLE execution_sessions ADD COLUMN repo_id TEXT;
      ALTER TABLE projects ADD COLUMN exec_backend TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 14,
    // Phase 8 — budget reservations. A reservation holds budget headroom
    // for an in-flight provider call so concurrent calls cannot both pass
    // the guard and overshoot. Reservations are released/reconciled when
    // the call settles; expires_at is the crash-leak guard.
    sql: `
      CREATE TABLE usage_reservations (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        agent_id TEXT,
        task_id TEXT,
        execution_session_id TEXT,
        kind TEXT NOT NULL,             -- 'llm_tokens' | 'devin_acu'
        reserved_tokens INTEGER NOT NULL DEFAULT 0,
        reserved_units REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX idx_resv_project ON usage_reservations(project_id, kind);
      CREATE INDEX idx_resv_session ON usage_reservations(execution_session_id);
    `,
  },
  {
    version: 15,
    // Devin-agent-runtime: a run may be driven by an execution backend
    // (a Devin session) rather than the in-process LLM loop. `engine`
    // records which; `execution_session_id` links the run to the session
    // row it drives so recovery and the UI can follow it.
    sql: `
      ALTER TABLE agent_runs ADD COLUMN engine TEXT NOT NULL DEFAULT 'llm';
      ALTER TABLE agent_runs ADD COLUMN execution_session_id TEXT;
      CREATE INDEX idx_runs_session ON agent_runs(execution_session_id);
    `,
  },
  {
    version: 16,
    // Cancelled-but-unconfirmed sessions need follow-up: when stop()
    // returns 'abandoned' the remote worker may still be live and
    // accruing ACU. stop_outcome records what cancel() proved;
    // remote_pending keeps the session pollable until the backend
    // reports a terminal state and the final spend can be settled.
    sql: `
      ALTER TABLE execution_sessions ADD COLUMN stop_outcome TEXT NOT NULL DEFAULT '';
      ALTER TABLE execution_sessions ADD COLUMN remote_pending INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_sessions_remote_pending ON execution_sessions(remote_pending);
    `,
  },
  {
    version: 17,
    // Per-project app preview: the URL the Dashboard iframes for
    // "Run app". The AppRunner fills it when it spawns a dev server from
    // workspaces/<id>/app; the founder can also set it by hand for an app
    // already running elsewhere (e.g. a manually started Vite port).
    sql: `
      ALTER TABLE projects ADD COLUMN app_url TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 18,
    // R1 reliability: PR verification + failure reason on sessions.
    // pull_requests: JSON ExecPullRequest[] the remote produced (Devin),
    // enriched with GitHub state on collect. remote_status_detail: the
    // backend's own reason string (e.g. 'suspended:out_of_quota') — the
    // honest "why" behind a remote failure, previously dropped.
    sql: `
      ALTER TABLE execution_sessions ADD COLUMN pull_requests TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE execution_sessions ADD COLUMN remote_status_detail TEXT NOT NULL DEFAULT '';
    `,
  },
];

export function openDatabase(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'solo-hackathon.db'));
  // Phase 10: enforce REFERENCES — every table declares them but SQLite
  // ignores foreign keys unless the pragma is set.
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);
  const applied = new Set(
    (db.prepare('SELECT version FROM migrations').all() as { version: number }[])
      .map(r => r.version),
  );
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)')
        .run(m.version, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (raw == null || raw === '') return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}
