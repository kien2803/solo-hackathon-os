import type { Agent, AgentTask } from '@shos/shared';
import type { RunnerDeps } from './engine.js';
import { outputPathFor } from './prompts.js';

// Context builder — assembles everything an agent sees at run start.
// Related artifacts (from dependency tasks + linked artifacts) are inlined so
// upstream deliverables (e.g. the research report) reach downstream agents
// even before they make a single tool call. Content is capped to keep the
// prompt bounded.

const MAX_ARTIFACT_CHARS = 4_000;
const MAX_TOTAL_CHARS = 16_000;
const MAX_INLINE = 6; // critic reviews up to 4 upstream deliverables
const MAX_INDEX = 15;

export interface RunContext {
  project: { id: string; name: string; goal: string; description: string };
  task: {
    title: string;
    description: string;
    acceptanceCriteria: string[];
    dependencies: { id: string; title: string; status: string }[];
  };
  agent: { id: string; name: string; role: string };
  outputPath: string;
  availableTools: string[];
  artifactIndex: { path: string; name: string; ownerAgent: string; version: number }[];
  relatedArtifacts: { path: string; artifactId: string; content: string }[];
}

export function buildRunContext(s: RunnerDeps, task: AgentTask, agent: Agent): RunContext {
  const project = s.projects.get(task.projectId);
  const all = s.artifacts.list(task.projectId);

  const relevantIds = new Set<string>();
  for (const depId of task.dependencies) relevantIds.add(depId);
  const linkedIds = new Set(task.artifacts);

  const related = all.filter(a =>
    linkedIds.has(a.id) || (a.sourceTaskId !== null && relevantIds.has(a.sourceTaskId)));

  const relatedArtifacts: RunContext['relatedArtifacts'] = [];
  let budget = MAX_TOTAL_CHARS;
  for (const a of related.slice(0, MAX_INLINE)) {
    const raw = s.artifacts.readContent(a.id);
    const content = raw.slice(0, Math.min(MAX_ARTIFACT_CHARS, budget));
    if (content.length === 0) continue;
    budget -= content.length;
    relatedArtifacts.push({ path: a.path, artifactId: a.id, content });
    if (budget <= 0) break;
  }

  return {
    project: { id: project.id, name: project.name, goal: project.goal, description: project.description },
    task: {
      title: task.title,
      description: task.description,
      acceptanceCriteria: task.acceptanceCriteria,
      dependencies: task.dependencies.map(id => {
        try {
          const d = s.tasks.get(id);
          return { id: d.id, title: d.title, status: d.status };
        } catch {
          return { id, title: id, status: 'missing' };
        }
      }),
    },
    agent: { id: agent.id, name: agent.name, role: agent.role },
    outputPath: outputPathFor(agent.id),
    availableTools: [], // filled in by the engine
    artifactIndex: all.slice(0, MAX_INDEX).map(a => ({
      path: a.path, name: a.name, ownerAgent: a.ownerAgent, version: a.version,
    })),
    relatedArtifacts,
  };
}
