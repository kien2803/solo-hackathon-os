import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Project, Agent } from '@shos/shared';

// localStorage is stubbed in src/test-setup.ts (zustand/persist needs it
// before the store module is created).
// The store is the app's only data plumbing — mock the API boundary and
// verify loading/selection/error behaviour without a server.
vi.mock('../api/client', () => {
  const api = {
    listProjects: vi.fn(),
    listAgents: vi.fn(),
    listTasks: vi.fn(),
    listArtifacts: vi.fn(),
    listEvents: vi.fn(),
    listApprovals: vi.fn(),
    listEvidence: vi.fn(),
    listExecutions: vi.fn(),
    createProject: vi.fn(),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    transitionTask: vi.fn(),
    decideApproval: vi.fn(),
    createEvidence: vi.fn(),
    updateEvidence: vi.fn(),
  };
  return { api };
});

import { api } from '../api/client';
import { useApp } from './useApp';

const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const project = (id: string, name = id): Project => ({
  id, name, description: '', goal: '', status: 'active', execBackend: '', appUrl: '',
  createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z',
});

const agent = (id: string): Agent => ({
  id, name: id, role: id, description: '', capabilities: [],
  model: null, status: 'idle', currentTaskId: null,
  createdAt: '2025-01-01T00:00:00Z',
});

beforeEach(() => {
  vi.clearAllMocks();
  useApp.setState({
    projects: [], currentProjectId: null, tasks: [], agents: [],
    artifacts: [], events: [], approvals: [], evidence: [], executions: [],
    loading: false, error: null, guideDismissed: true,
  });
});

describe('useApp store', () => {
  it('bootstrap loads projects+agents and auto-selects the first project', async () => {
    mocked.listProjects.mockResolvedValue([project('p1'), project('p2')]);
    mocked.listAgents.mockResolvedValue([agent('builder')]);
    // refresh/select pulls the per-project bundles
    for (const k of ['listTasks', 'listArtifacts', 'listEvents', 'listApprovals', 'listEvidence', 'listExecutions']) {
      mocked[k].mockResolvedValue([]);
    }
    await useApp.getState().bootstrap();
    const s = useApp.getState();
    expect(s.projects.map(p => p.id)).toEqual(['p1', 'p2']);
    expect(s.agents).toHaveLength(1);
    expect(s.currentProjectId).toBe('p1');
    expect(s.error).toBeNull();
  });

  it('bootstrap keeps a persisted currentProjectId when the project still exists', async () => {
    useApp.setState({ currentProjectId: 'p2' });
    mocked.listProjects.mockResolvedValue([project('p1'), project('p2')]);
    mocked.listAgents.mockResolvedValue([]);
    for (const k of ['listTasks', 'listArtifacts', 'listEvents', 'listApprovals', 'listEvidence', 'listExecutions']) {
      mocked[k].mockResolvedValue([]);
    }
    await useApp.getState().bootstrap();
    expect(useApp.getState().currentProjectId).toBe('p2');
  });

  it('bootstrap surfaces a friendly error when the server is unreachable', async () => {
    mocked.listProjects.mockRejectedValue(new Error('fetch failed'));
    mocked.listAgents.mockRejectedValue(new Error('fetch failed'));
    await useApp.getState().bootstrap();
    expect(useApp.getState().error).toContain('Cannot reach server');
  });

  it('selectProject clears project-scoped state before refreshing', async () => {
    useApp.setState({ currentProjectId: 'p1', tasks: [{ id: 'stale' } as never] });
    mocked.listProjects.mockResolvedValue([project('p1'), project('p2')]);
    for (const k of ['listTasks', 'listArtifacts', 'listEvents', 'listApprovals', 'listEvidence', 'listExecutions']) {
      mocked[k].mockResolvedValue([]);
    }
    mocked.listAgents.mockResolvedValue([]);
    await useApp.getState().selectProject('p2');
    const s = useApp.getState();
    expect(s.currentProjectId).toBe('p2');
    expect(s.tasks).toEqual([]);
    expect(mocked.listTasks).toHaveBeenCalledWith('p2');
  });
});
