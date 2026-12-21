import type { FastifyInstance } from 'fastify';
import type { AgentRun } from '@shos/shared';

// Runs are asynchronous (M9.1): POST /api/tasks/:id/run and
// /api/projects/:id/run-next return 202 with the run record while the
// engine drives the loop in the background. Tests wait on the terminal
// state here — never on wall-clock sleeps longer than the loop needs.

const POLL_MS = 25;
const TIMEOUT_MS = 30_000;

export async function waitForRun(app: FastifyInstance, runId: string): Promise<AgentRun> {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const res = await app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    const run = res.json() as AgentRun;
    if (run.status !== 'running') return run;
    if (Date.now() > deadline) {
      throw new Error(`run ${runId} still running after ${TIMEOUT_MS}ms`);
    }
    await new Promise(r => setTimeout(r, POLL_MS));
  }
}

export async function waitForTask(
  app: FastifyInstance, taskId: string,
  statuses: string[] = ['review', 'failed', 'completed'],
): Promise<unknown> {
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const res = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}` });
    const task = res.json() as { status: string };
    if (statuses.includes(task.status)) return task;
    if (Date.now() > deadline) {
      throw new Error(`task ${taskId} still ${task.status} after ${TIMEOUT_MS}ms`);
    }
    await new Promise(r => setTimeout(r, POLL_MS));
  }
}
