import fs from 'node:fs';
import path from 'node:path';
import type { WorkspaceFile } from '@shos/shared';
import { DomainError } from '../domain/errors.js';

// WorkspaceManager — the ONLY way files under data/workspaces/<projectId>/
// are read or written. Every path is resolved against the project root and
// escape attempts are rejected. Agents and routes both go through this.

const MAX_FILE_BYTES = 512 * 1024;

// Canonical form for workspace-relative paths: POSIX separators, `.` folded,
// `..` resolved textually (rejected once it would leave the root). Used for
// artifact registry keys so './a.md', 'a\a.md' and 'a//a.md' all map to the
// same file AND the same registry path.
export function normalizeRelPath(relPath: string): string {
  if (/\0/.test(relPath)) throw new DomainError('BAD_INPUT', 'path contains NUL byte');
  const cleaned = relPath.replace(/\\/g, '/');
  const out: string[] = [];
  for (const seg of cleaned.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) {
        throw new DomainError('PATH_ESCAPE', `Path escapes workspace: ${relPath}`, 403);
      }
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}

// Dreamer deliverable templates — seeded into templates/ so agents can read
// the expected structure before producing the real artifact.
const STARTER_TEMPLATES: Record<string, string> = {
  'problem-brief.md': `# Problem Brief — starter template

## User segment

## Situation / trigger

## Job to be done

## Current workflow

## Painful step and consequence

## Evidence register
| Claim | Evidence / source | Date | Confidence | Label |
|---|---|---|---|---|

## Existing alternatives

## Problem statement

## Validation hypotheses
1.
2.
3.

## Validation plan

## Reasons not to build this

## Human Lead decision
- [ ] Approve problem
- [ ] Request changes
- [ ] Reject
`,
  'solution-concept.md': `# Solution Concept — starter template

## Approved problem

## Concepts considered
| Concept | User value | AI necessity | Differentiation | Feasibility | Demo clarity | Main risk |
|---|---|---|---|---|---|---|

## Recommended concept

## Core user journey

## AI contribution
- Input:
- Model/API capability required:
- Output:
- Human control / verification:
- Deterministic logic around the model:

## Organizer API fit
| Product function | Required API/model | Verified in catalog? | Fallback |
|---|---|---|---|

## Competitor and alternative comparison

## Differentiation claim and proof plan

## Top risks

## Human Lead decision
`,
  'mvp-build-plan.md': `# MVP Build Plan — starter template

## Demo promise

## One end-to-end vertical slice

## Explicit non-goals

## Build sequence
| Order | Slice | Dependencies | Acceptance criteria | Test evidence |
|---|---|---|---|---|

## Data and API contracts

## Failure and fallback behavior

## Demo seed data

## Manual demo script

## Coding-agent prompts

## Human Lead decisions / credentials required
`,
  'jury-review.md': `# Jury Review — starter template

## Overall verdict

## Scorecard
| Criterion | Score / 5 | Evidence | Gap |
|---|---:|---|---|

## Unsupported claims

## User and problem fit

## AI necessity and effectiveness

## Differentiation

## Architecture and feasibility

## MVP and demo quality

## Top 3 weaknesses
1.
2.
3.

## Prioritized fixes
### Must fix
### Should fix
### Defer

## Evidence needed to improve the score

## Human Lead decision
- [ ] Approve
- [ ] Request changes
- [ ] Reject
`,
};

const WORKSPACE_SKELETON: { dir: string; files: Record<string, string> }[] = [
  {
    dir: 'project',
    files: {
      'overview.md': '# Project Overview\n\n_Describe the project here._\n',
      'goals.md': '# Goals\n\n- [ ] Define the primary goal\n',
      'requirements.md': '# Requirements\n\n_To be filled by the Product Strategist._\n',
      'constraints.md': '# Constraints & Assumptions\n\n_Record time, API, data, privacy, platform, and competition constraints. Label assumptions._\n',
    },
  },
  { dir: 'research', files: {} },
  { dir: 'innovation', files: {} },
  { dir: 'product', files: {} },
  { dir: path.join('architecture', 'adr'), files: {} },
  { dir: 'architecture', files: {} },
  { dir: path.join('implementation', 'tickets'), files: {} },
  { dir: path.join('implementation', 'reports'), files: {} },
  { dir: 'implementation', files: {} },
  { dir: path.join('testing', 'test-results'), files: {} },
  { dir: path.join('testing', 'evaluation-reports'), files: {} },
  { dir: 'testing', files: {} },
  { dir: path.join('logs', 'agent-traces'), files: {} },
  { dir: path.join('logs', 'execution-logs'), files: {} },
  { dir: 'reports', files: {} },
  { dir: 'pitch', files: {} },
  { dir: 'submission', files: {} },
  { dir: 'templates', files: STARTER_TEMPLATES },
];

export class WorkspaceManager {
  constructor(private dataDir: string) {}

  private projectRoot(projectId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) {
      throw new DomainError('BAD_ID', 'Invalid project id', 400);
    }
    return path.join(this.dataDir, 'workspaces', projectId);
  }

  // Resolve a workspace-relative path to an absolute path, or throw.
  resolve(projectId: string, relPath: string): string {
    const root = this.projectRoot(projectId);
    const normalized = normalizeRelPath(relPath);
    if (normalized === '') return root;
    const abs = path.resolve(root, normalized);
    if (!abs.startsWith(root + path.sep)) {
      throw new DomainError('PATH_ESCAPE', `Path escapes workspace: ${relPath}`, 403);
    }
    this.assertNoSymlinkPath(root, abs);
    return abs;
  }

  // Walk the existing ancestors of a resolved path: any symlinked component
  // would let a path escape the project root on disk even though it resolves
  // textually inside it. Checked before any mkdir/write happens.
  private assertNoSymlinkPath(root: string, abs: string): void {
    const rel = path.relative(root, abs);
    if (rel === '') return;
    let cur = root;
    for (const segment of rel.split(path.sep)) {
      cur = path.join(cur, segment);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(cur);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw e;
      }
      if (stat.isSymbolicLink()) {
        throw new DomainError('SYMLINK_NOT_ALLOWED', 'Workspace symlinks are not allowed', 403);
      }
    }
  }

  seedProject(projectId: string, projectName: string): void {
    const root = this.projectRoot(projectId);
    for (const item of WORKSPACE_SKELETON) {
      fs.mkdirSync(path.join(root, item.dir), { recursive: true });
      for (const [file, content] of Object.entries(item.files)) {
        const fp = path.join(root, item.dir, file);
        if (!fs.existsSync(fp)) {
          fs.writeFileSync(
            fp,
            file === 'overview.md'
              ? `# ${projectName}\n\n_Project workspace — Solo Hackathon OS._\n`
              : content,
          );
        }
      }
    }
  }

  listFiles(projectId: string): WorkspaceFile[] {
    const root = this.projectRoot(projectId);
    if (!fs.existsSync(root)) return [];
    const out: WorkspaceFile[] = [];
    const walk = (abs: string) => {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(abs, entry.name);
        const rel = path.relative(root, full).replace(/\\/g, '/');
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          out.push({ path: rel, kind: 'dir', size: 0, updatedAt: stat.mtime.toISOString() });
          walk(full);
        } else if (entry.isFile()) {
          out.push({ path: rel, kind: 'file', size: stat.size, updatedAt: stat.mtime.toISOString() });
        }
      }
    };
    walk(root);
    return out;
  }

  readFile(projectId: string, relPath: string): string {
    const abs = this.resolve(projectId, relPath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new DomainError('NOT_FOUND', `File not found: ${relPath}`, 404);
    }
    const stat = fs.statSync(abs);
    if (stat.size > MAX_FILE_BYTES) {
      throw new DomainError('FILE_TOO_LARGE', `File exceeds ${MAX_FILE_BYTES} bytes`, 413);
    }
    return fs.readFileSync(abs, 'utf8');
  }

  writeFile(projectId: string, relPath: string, content: string): void {
    const abs = this.resolve(projectId, relPath);
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      throw new DomainError('FILE_TOO_LARGE', `Content exceeds ${MAX_FILE_BYTES} bytes`, 413);
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }

  exists(projectId: string, relPath: string): boolean {
    return fs.existsSync(this.resolve(projectId, relPath));
  }
}
