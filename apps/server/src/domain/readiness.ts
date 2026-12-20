import type {
  AgentTask, ApprovalRequest, Artifact, EvidenceItem, Project,
} from '@shos/shared';

// Rubric-based submission readiness — deterministic, like the progress
// report. Each check is pass/warn/fail and every detail names real entity
// ids. The verdict is computed, never asserted:
//   ready      — every check passes
//   needs_work — no hard failures, but warnings remain
//   not_ready  — at least one hard failure

export type CheckStatus = 'pass' | 'warn' | 'fail';
export type Verdict = 'ready' | 'needs_work' | 'not_ready';

export interface ReadinessCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface ReadinessInput {
  project: Project;
  tasks: AgentTask[];
  artifacts: Artifact[];
  approvals: ApprovalRequest[];
  evidence: EvidenceItem[];
  demo: boolean;
}

export interface ReadinessResult {
  verdict: Verdict;
  checks: ReadinessCheck[];
  report: string;    // markdown → submission/readiness-report.md
  checklist: string; // markdown → submission/demo-checklist.md
}

// The Dreamer deliverable set — required before calling the work submittable.
const DELIVERABLES: { id: string; label: string; path: string }[] = [
  { id: 'problem-brief', label: 'Problem brief', path: 'research/problem-brief.md' },
  { id: 'solution-concept', label: 'Solution concept', path: 'innovation/solution-concept.md' },
  { id: 'architecture', label: 'Solution architecture', path: 'architecture/solution-architecture.md' },
  { id: 'mvp-plan', label: 'MVP build plan', path: 'implementation/mvp-build-plan.md' },
  { id: 'jury-review', label: 'Jury review', path: 'testing/jury-review.md' },
];

export function buildReadiness(input: ReadinessInput): ReadinessResult {
  const { project, tasks, artifacts, approvals, evidence, demo } = input;
  const checks: ReadinessCheck[] = [];

  const artAt = (p: string) => artifacts.find(a => a.path === p);
  for (const d of DELIVERABLES) {
    const a = artAt(d.path);
    checks.push({
      id: d.id, label: `${d.label} (${d.path})`,
      status: a ? 'pass' : 'fail',
      detail: a ? `present — v${a.version}, ${a.status}` : 'missing — run the corresponding stage',
    });
  }

  // Evidence coverage: claims must exist and be resolved one way or the
  // other. Unverified/unknown are warnings; refuted is fine (it means the
  // claim was checked and honestly struck) — unless it's a demo_assertion,
  // where a refuted item breaks the demo plan.
  const evCount = evidence.length;
  const unverified = evidence.filter(e => e.status === 'unverified' || e.status === 'unknown');
  const refutedDemo = evidence.filter(e => e.kind === 'demo_assertion' && e.status === 'refuted');
  if (evCount === 0) {
    checks.push({
      id: 'evidence', label: 'Evidence register',
      status: 'fail',
      detail: 'empty — every claim in the pitch needs an evidence record or an explicit "unknown"',
    });
  } else if (unverified.length > 0 || refutedDemo.length > 0) {
    checks.push({
      id: 'evidence', label: 'Evidence register',
      status: 'warn',
      detail: `${evCount} record(s) — ${unverified.length} unverified/unknown` +
        (refutedDemo.length ? `, ${refutedDemo.length} refuted demo assertion(s)` : ''),
    });
  } else {
    checks.push({
      id: 'evidence', label: 'Evidence register',
      status: 'pass',
      detail: `${evCount} record(s), all verified or refuted`,
    });
  }

  const pendingApprovals = approvals.filter(a => a.status === 'pending');
  checks.push({
    id: 'approvals', label: 'Open decisions',
    status: pendingApprovals.length ? 'warn' : 'pass',
    detail: pendingApprovals.length
      ? `${pendingApprovals.length} approval(s) still pending human decision`
      : 'no pending approvals',
  });

  const unfinished = tasks.filter(t => !['completed', 'cancelled'].includes(t.status));
  checks.push({
    id: 'tasks', label: 'Workflow completion',
    status: unfinished.length ? 'warn' : 'pass',
    detail: unfinished.length
      ? `${unfinished.length} task(s) not completed: ${unfinished.map(t => `"${t.title}" (${t.status})`).join(', ')}`
      : 'all tasks completed',
  });

  const verdict: Verdict =
    checks.some(c => c.status === 'fail') ? 'not_ready'
    : checks.some(c => c.status === 'warn') ? 'needs_work'
    : 'ready';

  return { verdict, checks, report: renderReport(input, verdict, checks), checklist: renderChecklist(input) };
}

const CHECK_ICON: Record<CheckStatus, string> = { pass: '✅', warn: '⚠️', fail: '❌' };

function renderReport(
  input: ReadinessInput, verdict: Verdict, checks: ReadinessCheck[],
): string {
  const { project, evidence, demo } = input;
  const lines: string[] = [
    `# Submission Readiness — ${project.name}`,
    ``,
    `_Generated ${new Date().toISOString()} — deterministic rubric over live state._`,
    demo ? `_Provider: DEMO MODE — agent deliverables are synthetic; do not submit._` : ``,
    ``,
    `## Verdict: ${verdict.toUpperCase().replace('_', ' ')}`,
    ``,
    `## Rubric`,
    ``,
    `| Check | Result | Detail |`,
    `|---|---|---|`,
    ...checks.map(c => `| ${c.label} | ${CHECK_ICON[c.status]} ${c.status} | ${c.detail} |`),
    ``,
    `## Evidence register`,
    ``,
  ];
  if (evidence.length === 0) {
    lines.push('_No evidence recorded. Every claim in the pitch is currently unsourced._', '');
  } else {
    lines.push('| Id | Kind | Status | Statement | Source |', '|---|---|---|---|---|');
    for (const e of evidence) {
      lines.push(`| ${e.id} | ${e.kind} | ${e.status} | ${e.statement} | ${e.source || '_none_'} |`);
    }
    lines.push('');
  }
  const gaps = checks.filter(c => c.status !== 'pass');
  lines.push('## To do before submitting', '');
  if (gaps.length === 0) {
    lines.push('_Nothing — all checks pass._', '');
  } else {
    for (const g of gaps) lines.push(`- **${g.label}:** ${g.detail}`);
    lines.push('');
  }
  return lines.join('\n');
}

function renderChecklist(input: ReadinessInput): string {
  const { project, evidence, demo } = input;
  const demoAssertions = evidence.filter(e => e.kind === 'demo_assertion');
  const lines: string[] = [
    `# Demo Checklist & Fallback Plan — ${project.name}`,
    ``,
    `_Generated ${new Date().toISOString()} from the evidence register._`,
    ``,
    `## Demo assertions`,
    ``,
  ];
  if (demoAssertions.length === 0) {
    lines.push(
      '_No `demo_assertion` evidence recorded — record each thing the demo',
      'will claim to prove, then verify it before demo day._',
      '',
    );
  } else {
    for (const e of demoAssertions) {
      const box = e.status === 'verified' ? '[x]' : '[ ]';
      lines.push(`- ${box} ${e.statement} — ${e.status}${e.source ? ` (${e.source})` : ''}`);
    }
    lines.push('');
  }
  const risky = demoAssertions.filter(e => e.status !== 'verified');
  lines.push('## Fallback plan', '');
  if (risky.length === 0 && demoAssertions.length > 0) {
    lines.push('_All demo assertions verified — keep the recorded fallback anyway._', '');
  } else {
    for (const e of risky) {
      lines.push(`- **Do not rely on:** "${e.statement}" (${e.status}) — prepare a fallback: ` +
        `recorded video, screenshots, or a scripted walkthrough of this step.`);
    }
    lines.push('');
  }
  lines.push(
    '## Standard safety items', '',
    '- [ ] Full run-through recorded (video) — the ultimate fallback',
    '- [ ] Offline path tested (no wifi dependency in the room)',
    '- [ ] Demo mode labelled if synthetic output is shown' + (demo ? ' — **currently DEMO MODE**' : ''),
    '- [ ] Backup hardware / hotspot packed',
    '',
  );
  return lines.join('\n');
}
