// Shared run-next flow — one place that resolves the engine and asks
// the Founder to confirm before a real (billed) backend session starts.
// Mirrors TaskModal's run path: project execBackend → global default;
// 'llm'/'demo'/'disabled' skip the confirmation, real backends get the
// billed-work dialog and pass confirmed:true.
import { api, ApiError } from './api/client';
import { creditsLabel, engineLabel } from './labels';
import type { AgentRun, Project } from '@shos/shared';

/** Returns the started run, or null when the Founder declines the
 *  billed-work confirmation. Throws on API errors. */
export async function runNextWithConfirm(project: Project): Promise<AgentRun | null> {
  const cfg = await api.execConfig();
  const resolved = project.execBackend || cfg.backend;
  const realBackend = resolved && !['llm', 'demo', 'disabled'].includes(resolved);
  const opts: { confirmed?: boolean } = {};
  if (realBackend) {
    if (resolved === 'devin' && !cfg.devinConfigured) {
      throw new ApiError('EXEC_BACKEND_UNAVAILABLE',
        'Devin backend selected but credentials are not configured on the server.', 503);
    }
    const ok = window.confirm(
      `Run the next ready task via ${engineLabel(resolved)}?` +
      (resolved === 'devin'
        ? (cfg.devinMaxAcu
            ? `\nIt may use up to ${cfg.devinMaxAcu} ${creditsLabel()}.`
            : '\nThere is no per-session credit cap configured.')
        : '\nA real coding worker will run on a registered repository.'));
    if (!ok) return null;
    opts.confirmed = true;
  }
  return api.runNextTask(project.id, opts);
}
