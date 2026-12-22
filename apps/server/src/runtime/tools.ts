import { DomainError } from '../domain/errors.js';
import type { EvidenceService } from '../domain/evidence.js';
import type { Agent } from '@shos/shared';
import type { RunnerDeps } from './engine.js';
import type { ToolDefinition } from './providers/types.js';
import { normalizeRelPath } from '../workspace/workspace.js';

// Tool registry — the ONLY actions an agent can take during a run.
// Every tool is a typed function; there is no shell, no eval, no exec.
// Each tool declares the capability an agent must hold to call it.

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

interface ToolContext {
  services: RunnerDeps;
  projectId: string;
  taskId: string;
  agent: Agent;
  onArtifactWritten: () => void;
  /** The run's resolved (skill-offered) tool names — the execution-time
   *  allowlist. A tool_call outside it is refused even when the agent's
   *  capabilities would allow the tool: skills NARROW capabilities, so a
   *  hallucinated call must not widen what the run was granted. When
   *  unset, capability checking alone applies. */
  allowedTools?: ReadonlySet<string>;
}

interface ToolSpec {
  def: ToolDefinition;
  requiredCapability: string;
  run: (ctx: ToolContext, args: Record<string, unknown>) => ToolResult | Promise<ToolResult>;
}

function strArg(args: Record<string, unknown>, name: string): string {
  const v = args[name];
  if (typeof v !== 'string' || v === '') {
    throw new DomainError('BAD_ARGS', `tool argument '${name}' must be a non-empty string`);
  }
  return v;
}

const TOOLS: ToolSpec[] = [
  {
    requiredCapability: 'workspace.read',
    def: {
      name: 'workspace.list_files',
      description: 'List all files and directories in the project workspace.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    run: (ctx) => ({ ok: true, data: ctx.services.workspace.listFiles(ctx.projectId) }),
  },
  {
    requiredCapability: 'workspace.read',
    def: {
      name: 'workspace.read_file',
      description: 'Read the contents of a workspace file.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'workspace-relative path' } },
        required: ['path'],
      },
    },
    run: (ctx, args) => {
      const content = ctx.services.workspace.readFile(ctx.projectId, strArg(args, 'path'));
      return { ok: true, data: { content } };
    },
  },
  {
    requiredCapability: 'artifact.write',
    def: {
      name: 'artifact.write',
      description:
        'Create a new artifact (file + registry entry + version) or write a new version if the path is already registered.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'workspace-relative path for the artifact' },
          content: { type: 'string', description: 'full file content' },
          name: { type: 'string', description: 'display name (defaults to path)' },
          note: { type: 'string', description: 'version note' },
        },
        required: ['path', 'content'],
      },
    },
    run: (ctx, args) => {
      // Normalize so './x.md' and 'x.md' hit the same registry row — an
      // unnormalized lookup could register a second artifact for one file.
      const path = normalizeRelPath(strArg(args, 'path'));
      const content = strArg(args, 'content');
      const name = typeof args.name === 'string' ? args.name : '';
      const note = typeof args.note === 'string' ? args.note : '';
      const actor = `agent:${ctx.agent.id}`;
      const existing = ctx.services.artifacts
        .list(ctx.projectId)
        .find(a => a.path === path);
      const artifact = existing
        ? ctx.services.artifacts.updateContent(existing.id, content, actor, note || 'agent update')
        : ctx.services.artifacts.create(
            { projectId: ctx.projectId, path, name, content, sourceTaskId: ctx.taskId },
            actor,
          );
      ctx.onArtifactWritten();
      return { ok: true, data: { artifactId: artifact.id, version: artifact.version } };
    },
  },
  {
    // Agents assert, humans verify — a run can log a claim/observation/
    // benchmark/demo_assertion but it lands as `unverified` (or `unknown`).
    requiredCapability: 'evidence.record',
    def: {
      name: 'evidence.record',
      description:
        'Record a claim, observation, benchmark result, or demo assertion in the project evidence register. It is stored unverified — a human verifies it later.',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            description: 'claim | observation | benchmark | demo_assertion',
          },
          statement: { type: 'string', description: 'the claim being made' },
          source: { type: 'string', description: 'where it came from (url, interview, test run)' },
          status: { type: 'string', description: 'unverified (default) | unknown' },
          notes: { type: 'string', description: 'extra context' },
        },
        required: ['kind', 'statement'],
      },
    },
    run: (ctx, args) => {
      const kind = strArg(args, 'kind') as Parameters<EvidenceService['create']>[0]['kind'];
      const statement = strArg(args, 'statement');
      const source = typeof args.source === 'string' ? args.source : '';
      const notes = typeof args.notes === 'string' ? args.notes : '';
      const status = args.status === 'unknown' ? 'unknown' as const : 'unverified' as const;
      const item = ctx.services.evidence.create(
        { projectId: ctx.projectId, kind, statement, source, status, notes },
        `agent:${ctx.agent.id}`,
      );
      return { ok: true, data: { evidenceId: item.id, status: item.status } };
    },
  },
  {
    // M10: hand a well-specified slice of work to an external coding agent
    // (Orca worker). The agent never gets a shell — this typed call asks
    // the server-side bridge to dispatch a supervised worker; results come
    // back for human collection and review, not to this run.
    requiredCapability: 'execution.delegate',
    def: {
      name: 'execution.delegate',
      description:
        'Delegate an implementation slice to an external coding agent. It runs outside this task in its own worktree; results are collected by the human afterwards. Never claim the work was done — the delegate reports back separately.',
      parameters: {
        type: 'object',
        properties: {
          instructions: { type: 'string', description: 'self-contained instructions for the coding agent: goal, files to touch, acceptance criteria' },
        },
        required: ['instructions'],
      },
    },
    run: async (ctx, args) => {
      const instructions = strArg(args, 'instructions');
      const session = await ctx.services.executions.delegate({
        projectId: ctx.projectId,
        taskId: ctx.taskId,
        agentId: ctx.agent.id,
        instructions,
      }, `agent:${ctx.agent.id}`);
      return {
        ok: true,
        data: {
          sessionId: session.id,
          backend: session.backend,
          status: session.status,
          note: 'Results are collected by the human — do not report them yourself.',
        },
      };
    },
  },
  {
    // M11: bounded web search. Results carry URLs — cite them through
    // evidence.record rather than asserting facts unsourced.
    requiredCapability: 'research.web',
    def: {
      name: 'research.search',
      description: 'Search the web for sources on a topic. Returns titles, URLs and snippets — cite the URL via evidence.record.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'search query' },
          limit: { type: 'number', description: 'max results (default 5, max 10)' },
        },
        required: ['query'],
      },
    },
    run: async (ctx, args) => {
      const query = strArg(args, 'query');
      const limit = typeof args.limit === 'number' ? Math.min(Math.max(1, args.limit), 10) : 5;
      const results = await ctx.services.research.search(query, limit);
      return {
        ok: true,
        data: {
          demo: ctx.services.research.isDemo || undefined,
          results,
        },
      };
    },
  },
  {
    // Phase 3: agent→agent work transfer. The handoff is stored + posted
    // to the team room; acceptance stays with the Founder.
    requiredCapability: 'handoff.create',
    def: {
      name: 'handoff.create',
      description:
        'Hand off work to another agent with full context (objective, findings, open questions, next action). The Founder decides acceptance — the receiver never self-accepts.',
      parameters: {
        type: 'object',
        properties: {
          toAgent: { type: 'string', description: 'receiving agent id (e.g. architect)' },
          objective: { type: 'string', description: 'what the receiver should do' },
          findings: { type: 'string', description: 'what was found/produced so far' },
          openQuestions: { type: 'string', description: 'unresolved questions for the receiver' },
          acceptanceCriteria: { type: 'string', description: 'how the receiver knows the work is done' },
          nextAction: { type: 'string', description: 'recommended next step' },
        },
        required: ['toAgent', 'objective'],
      },
    },
    run: (ctx, args) => {
      const h = ctx.services.handoffs.create({
        projectId: ctx.projectId,
        fromAgent: ctx.agent.id,
        toAgent: strArg(args, 'toAgent'),
        taskId: ctx.taskId,
        objective: strArg(args, 'objective'),
        findings: typeof args.findings === 'string' ? args.findings : '',
        openQuestions: typeof args.openQuestions === 'string' ? args.openQuestions : '',
        acceptanceCriteria: typeof args.acceptanceCriteria === 'string' ? args.acceptanceCriteria : '',
        nextAction: typeof args.nextAction === 'string' ? args.nextAction : '',
      }, `agent:${ctx.agent.id}`);
      return { ok: true, data: { handoffId: h.id, status: h.status } };
    },
  },
  {
    requiredCapability: 'research.web',
    def: {
      name: 'research.fetch',
      description: 'Fetch a web page and extract its text (http/https only, size-bounded). Use for citation snippets.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'http(s) URL to fetch' },
        },
        required: ['url'],
      },
    },
    run: async (ctx, args) => {
      const page = await ctx.services.research.fetch(strArg(args, 'url'));
      return {
        ok: true,
        data: {
          demo: ctx.services.research.isDemo || undefined,
          url: page.url, title: page.title,
          text: page.text.slice(0, 4_000), truncated: page.truncated,
        },
      };
    },
  },
];

export function toolDefinitionsFor(agent: Agent): ToolDefinition[] {
  return TOOLS.filter(t => agent.capabilities.includes(t.requiredCapability)).map(t => t.def);
}

/** All registered tool names. */
export function allToolNames(): string[] {
  return TOOLS.map(t => t.def.name);
}

/** Tool name → capability it requires (skill validation + resolution). */
export function capabilityForTool(name: string): string | null {
  return TOOLS.find(t => t.def.name === name)?.requiredCapability ?? null;
}

/** Definitions for an explicit allowlist of tool names (skill-resolved). */
export function toolDefinitionsByName(names: string[]): ToolDefinition[] {
  const wanted = new Set(names);
  return TOOLS.filter(t => wanted.has(t.def.name)).map(t => t.def);
}

export async function executeTool(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const spec = TOOLS.find(t => t.def.name === name);
  if (!spec) return { ok: false, error: `unknown tool '${name}'` };
  if (ctx.allowedTools && !ctx.allowedTools.has(name)) {
    return {
      ok: false,
      error: `TOOL_NOT_GRANTED: '${name}' is not in agent '${ctx.agent.id}'s resolved skill set — skills narrow capabilities, never widen them`,
    };
  }
  if (!ctx.agent.capabilities.includes(spec.requiredCapability)) {
    return {
      ok: false,
      error: `CAPABILITY_DENIED: agent '${ctx.agent.id}' lacks '${spec.requiredCapability}' required by '${name}'`,
    };
  }
  try {
    return await spec.run(ctx, args);
  } catch (e) {
    const err = e as DomainError | Error;
    return { ok: false, error: `${(err as DomainError).code ?? 'TOOL_ERROR'}: ${err.message}` };
  }
}
