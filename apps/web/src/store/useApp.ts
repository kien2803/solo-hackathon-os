import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  Project, AgentTask, Agent, Artifact, ActivityEvent,
  ApprovalRequest, TaskStatus, EvidenceItem, ExecutionSession,
} from '@shos/shared';
import { api } from '../api/client';

interface AppState {
  projects: Project[];
  currentProjectId: string | null;
  tasks: AgentTask[];
  agents: Agent[];
  artifacts: Artifact[];
  events: ActivityEvent[];
  approvals: ApprovalRequest[];
  evidence: EvidenceItem[];
  executions: ExecutionSession[];
  loading: boolean;
  error: string | null;
  /** First-run setup guide dismissed (persisted — UI preference, not data). */
  guideDismissed: boolean;

  bootstrap: () => Promise<void>;
  selectProject: (id: string | null) => Promise<void>;
  refreshProject: () => Promise<void>;
  createProject: (input: { name: string; description?: string; goal?: string }) => Promise<Project>;
  createTask: (input: Partial<AgentTask> & { title: string }) => Promise<AgentTask>;
  updateTask: (id: string, patch: Partial<AgentTask>) => Promise<AgentTask>;
  transitionTask: (id: string, to: TaskStatus, note?: string) => Promise<AgentTask>;
  decideApproval: (id: string, decision: 'approved' | 'rejected' | 'changes_requested', resolution?: string) => Promise<void>;
  createEvidence: (input: Parameters<typeof api.createEvidence>[1]) => Promise<EvidenceItem>;
  updateEvidence: (id: string, patch: Parameters<typeof api.updateEvidence>[1]) => Promise<EvidenceItem>;
  setError: (e: string | null) => void;
  setGuideDismissed: (v: boolean) => void;
}

export const useApp = create<AppState>()(persist((set, get) => ({
  projects: [], currentProjectId: null,
  tasks: [], agents: [], artifacts: [], events: [], approvals: [], evidence: [], executions: [],
  loading: false, error: null, guideDismissed: false,

  bootstrap: async () => {
    try {
      const [projects, agents] = await Promise.all([api.listProjects(), api.listAgents()]);
      set({ projects, agents, error: null });
      const cur = get().currentProjectId;
      if (cur && projects.some(p => p.id === cur)) {
        await get().refreshProject();
      } else if (projects.length > 0) {
        await get().selectProject(projects[0].id);
      }
    } catch (e) {
      set({ error: `Cannot reach server — is it running on :3210? (${(e as Error).message})` });
    }
  },

  selectProject: async (id) => {
    set({ currentProjectId: id, tasks: [], artifacts: [], events: [], approvals: [], evidence: [], executions: [] });
    if (id) await get().refreshProject();
  },

  refreshProject: async () => {
    const pid = get().currentProjectId;
    if (!pid) return;
    set({ loading: true });
    try {
      const [tasks, artifacts, events, approvals, agents, evidence, executions] = await Promise.all([
        api.listTasks(pid), api.listArtifacts(pid),
        api.listEvents(pid), api.listApprovals(pid), api.listAgents(),
        api.listEvidence(pid), api.listExecutions(pid),
      ]);
      set({ tasks, artifacts, events, approvals, agents, evidence, executions, loading: false, error: null });
    } catch (e) {
      set({ loading: false, error: (e as Error).message });
    }
  },

  createProject: async (input) => {
    const p = await api.createProject(input);
    await get().bootstrap();
    await get().selectProject(p.id);
    return p;
  },

  createTask: async (input) => {
    const pid = get().currentProjectId!;
    const t = await api.createTask(pid, input);
    await get().refreshProject();
    return t;
  },

  updateTask: async (id, patch) => {
    const t = await api.updateTask(id, patch);
    await get().refreshProject();
    return t;
  },

  transitionTask: async (id, to, note) => {
    const t = await api.transitionTask(id, to, note);
    await get().refreshProject();
    return t;
  },

  decideApproval: async (id, decision, resolution) => {
    await api.decideApproval(id, decision, resolution);
    await get().refreshProject();
  },

  createEvidence: async (input) => {
    const e = await api.createEvidence(get().currentProjectId!, input);
    await get().refreshProject();
    return e;
  },

  updateEvidence: async (id, patch) => {
    const e = await api.updateEvidence(id, patch);
    await get().refreshProject();
    return e;
  },

  setError: (e) => set({ error: e }),
  setGuideDismissed: (v) => set({ guideDismissed: v }),
}), {
  name: 'shos-app-v1',
  partialize: (s) => ({ currentProjectId: s.currentProjectId, guideDismissed: s.guideDismissed }),
}));
