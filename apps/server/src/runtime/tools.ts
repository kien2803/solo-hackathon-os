import { DomainError } from '../domain/errors.js';
import type { Agent } from '@shos/shared';
import type { RunnerDeps } from './engine.js';
import type { ToolDefinition } from './providers/types.js';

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
}

interface ToolSpec {
  def: ToolDefinition;
  requiredCapability: string;
  run: (ctx: ToolContext, args: Record<string, unknown>) => ToolResult;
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
      const path = strArg(args, 'path');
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
];

export function toolDefinitionsFor(agent: Agent): ToolDefinition[] {
  return TOOLS.filter(t => agent.capabilities.includes(t.requiredCapability)).map(t => t.def);
}

export function executeTool(ctx: ToolContext, name: string, args: Record<string, unknown>): ToolResult {
  const spec = TOOLS.find(t => t.def.name === name);
  if (!spec) return { ok: false, error: `unknown tool '${name}'` };
  if (!ctx.agent.capabilities.includes(spec.requiredCapability)) {
    return {
      ok: false,
      error: `CAPABILITY_DENIED: agent '${ctx.agent.id}' lacks '${spec.requiredCapability}' required by '${name}'`,
    };
  }
  try {
    return spec.run(ctx, args);
  } catch (e) {
    const err = e as DomainError | Error;
    return { ok: false, error: `${(err as DomainError).code ?? 'TOOL_ERROR'}: ${err.message}` };
  }
}
