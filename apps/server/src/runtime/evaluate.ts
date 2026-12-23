import type { AgentTask, QualityVerdict } from '@shos/shared';
import { DomainError } from '../domain/errors.js';
import type { ChatMessage } from './providers/types.js';
import { systemPromptFor } from './prompts.js';

// Evaluator quality review — a synchronous, metered critique of the
// artifacts a task actually produced. Distinct from /evaluate (which
// spawns a whole evaluator task): this is a single bounded call that
// returns a parsed verdict the Founder sees BEFORE deciding the review
// approval. It never verifies anything — the verdict is recorded as
// unverified evidence, like every other agent claim.

export type { QualityVerdict };

const badVerdict = (msg: string) =>
  new DomainError('BAD_EVAL', `evaluator verdict rejected: ${msg}`, 502);

/** Prompt asking the evaluator for a JSON-only quality verdict over the
 *  artifacts a task produced. Contents are capped — a huge artifact is
 *  truncated, never silently dropped. */
export function buildEvaluateMessages(
  task: AgentTask,
  artifacts: { path: string; content: string }[],
): ChatMessage[] {
  const system = `${systemPromptFor('evaluator')}

You must reply with ONLY a JSON object of this exact shape:
{
  "score": 3,
  "criteria": [
    { "criterion": "the acceptance criterion text", "verdict": "met|partial|unmet", "note": "why" }
  ],
  "weaknesses": ["concrete weakness"],
  "recommendation": "approve|request_changes|escalate",
  "summary": "two sentences max"
}
- Judge ONLY the artifact contents below — not the task description's
  claims, not what the worker said it did.
- "escalate" means a human must look closely (risk, contradiction, missing
  evidence) — not that the work is bad.
- Score honestly: 5 = production-grade, 3 = usable with known gaps,
  1 = does not deliver. A useful negative verdict beats praise.
- No markdown fences, no commentary — JSON only.`;
  const user = JSON.stringify({
    kind: 'quality_review',
    task: { id: task.id, title: task.title, acceptanceCriteria: task.acceptanceCriteria },
    artifacts: artifacts.map(a => ({
      path: a.path,
      content: a.content.slice(0, 12_000),
      truncated: a.content.length > 12_000,
    })),
  });
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** Extract and validate a QualityVerdict from raw provider output. */
export function parseQualityVerdict(content: string): QualityVerdict {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) throw badVerdict('response contains no JSON object');
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.slice(start, end + 1));
  } catch {
    throw badVerdict('response JSON did not parse');
  }
  const p = parsed as Partial<QualityVerdict>;
  if (typeof p.score !== 'number' || p.score < 1 || p.score > 5) {
    throw badVerdict('"score" must be 1–5');
  }
  if (!Array.isArray(p.criteria)) throw badVerdict('"criteria" must be an array');
  const criteria = p.criteria.map((c, i) => {
    const cc = c as { criterion?: unknown; verdict?: unknown; note?: unknown };
    const verdict = cc?.verdict === 'met' || cc?.verdict === 'partial' ? cc.verdict : 'unmet';
    return {
      criterion: typeof cc?.criterion === 'string' ? cc.criterion : `criterion ${i + 1}`,
      verdict: verdict as 'met' | 'partial' | 'unmet',
      note: typeof cc?.note === 'string' ? cc.note : '',
    };
  });
  const recommendation =
    p.recommendation === 'approve' || p.recommendation === 'request_changes'
      ? p.recommendation : 'escalate';
  return {
    score: Math.round(p.score),
    criteria,
    weaknesses: Array.isArray(p.weaknesses)
      ? p.weaknesses.filter((w): w is string => typeof w === 'string') : [],
    recommendation,
    summary: typeof p.summary === 'string' ? p.summary.slice(0, 500) : '',
  };
}
