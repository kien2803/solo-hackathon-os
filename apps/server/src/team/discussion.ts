import type { TeamDiscussStatus } from '@shos/shared';
import { DomainError } from '../domain/errors.js';
import type { AgentRegistry } from '../domain/agents.js';
import type { ProjectService } from '../domain/projects.js';
import type { TeamBoard } from './board.js';
import type { LLMProvider } from '../runtime/providers/types.js';
import type { UsageLedger } from '../usage/ledger.js';
import type { BudgetGuard } from '../usage/budget-guard.js';
import { meteredGenerate } from '../usage/metered.js';
import { humanStyle } from './humanize.js';
import { laneOf, laneRoster } from './lanes.js';

// TeamDiscussion — the group-messenger behavior of the team room. On
// demand the founder starts a discussion: each (non-paused) agent posts
// one short message per round, reacting to what teammates just wrote,
// in plain language — like colleagues explaining to a non-technical
// manager. Every message is one metered LLM call, budget-gated like
// every other provider use; Demo Mode labels itself per message.

const DEFAULT_ROUNDS = 1;
const MAX_ROUNDS = 3;
const TRANSCRIPT_WINDOW = 8;

export class TeamDiscussion {
  private running = new Map<string, string>(); // projectId → topic

  constructor(
    private board: TeamBoard,
    private deps: {
      agents: AgentRegistry;
      projects: ProjectService;
      usage?: UsageLedger;
      budget?: BudgetGuard;
    },
    private provider: LLMProvider,
  ) {}

  status(projectId: string): TeamDiscussStatus {
    return { running: this.running.has(projectId), topic: this.running.get(projectId) ?? '' };
  }

  /** Kick off a discussion in the background — callers poll the message
   *  feed and watch the room fill in. One discussion per project. */
  start(projectId: string, opts: { topic?: string; rounds?: number; language?: string } = {}): TeamDiscussStatus {
    if (this.running.has(projectId)) {
      throw new DomainError('DISCUSSION_RUNNING', 'A team discussion is already in progress', 409);
    }
    const project = this.deps.projects.get(projectId); // 404
    const rounds = Math.min(Math.max(Math.trunc(opts.rounds ?? DEFAULT_ROUNDS), 1), MAX_ROUNDS);
    const topic = opts.topic?.trim() || 'where the project stands and what should happen next';
    this.running.set(projectId, topic);
    this.board.post(projectId, 'event', 'system', `Team discussion started — "${topic}"`);
    void this.run(projectId, project.name, project.goal, topic, rounds, opts.language ?? 'vi')
      .finally(() => this.running.delete(projectId));
    return this.status(projectId);
  }

  private async run(
    projectId: string, projectName: string, goal: string,
    topic: string, rounds: number, language: string,
  ): Promise<void> {
    const lang = language === 'vi' ? 'plain Vietnamese' : 'plain English';
    const transcript: string[] = [];
    try {
      const agents = this.deps.agents.list().filter(a => a.status !== 'paused');
      const roster = laneRoster(agents);
      for (let r = 0; r < rounds; r++) {
        for (const a of agents) {
          const recent = transcript.slice(-TRANSCRIPT_WINDOW).join('\n');
          const resp = await meteredGenerate(
            { provider: this.provider, usage: this.deps.usage, budget: this.deps.budget },
            { projectId, agentId: a.id },
            {
              messages: [
                {
                  role: 'system',
                  content:
                    `You are ${a.name} (${a.role}) on a founder-led AI team building "${projectName}". ` +
                    `The team is chatting in a group room about: "${topic}".\n` +
                    `Write ONE short message (2-3 sentences) in ${lang} — like a colleague ` +
                    `explaining to a non-technical manager. React to what teammates just ` +
                    `said when relevant, and avoid jargon. Do not invent progress — only ` +
                    `claim what the stated facts support.\n` +
                    `Project goal: ${goal || '(not set)'}.\n\n` +
                    `YOUR LANE — the only area you speak on:\n${laneOf(a.id)}\n\n` +
                    `Everyone's lane (who owns what):\n${roster}\n\n` +
                    `Lane rules: if the topic sits outside your lane, say so in one line ` +
                    `and name the teammate who owns it — never cover their area. Never ` +
                    `restate a point another member already made: add something new, ` +
                    `disagree, or defer.\n\n` +
                    humanStyle(language),
                },
                {
                  role: 'user',
                  content: (recent
                    ? `The conversation so far:\n${recent}\n\n`
                    : 'No one has spoken yet — you open the discussion.\n\n') +
                    (language === 'vi'
                      ? `Nhắc lại: bạn là ${a.name}. CHỈ nói về phần của bạn (${laneOf(a.id)}). ` +
                        `Đừng lặp lại ý ai đã nói — thêm ý mới, phản bác, hoặc bảo phần đó là của người khác.`
                      : `Reminder: you are ${a.name}. Speak ONLY on your lane (${laneOf(a.id)}). ` +
                        `Do not restate what others said — add something new, disagree, or defer.`),
                },
              ],
              tools: [],
              // 2-3 sentences ≈ 60-90 tokens; the cap stops a weak model
              // from burning the whole window rambling, and 'background'
              // lets founder-facing calls jump the queue between rounds.
              maxTokens: 160,
              priority: 'background',
            },
          );
          const label = this.provider.isDemo ? '[DEMO] ' : '';
          const content = `${label}${resp.content.trim()}`;
          this.board.post(projectId, 'agent', a.name, content);
          transcript.push(`${a.name}: ${resp.content.trim()}`);
        }
      }
      this.board.post(projectId, 'event', 'system', 'Team discussion ended');
    } catch (err) {
      // Honest failure: the room hears the discussion stopped and why —
      // partial transcripts stay posted, nothing faked.
      this.board.post(projectId, 'event', 'system',
        `Discussion stopped: ${(err as Error).message}`);
    }
  }
}
