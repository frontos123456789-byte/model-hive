import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { connectProjectEvents } from '../lib/sse';
import type { Branch, CodeProject, CrewMessage, CrewState, ReviewResult, TeamPlan, ValidationResult } from '../types';

function emptyCrew(crew: CrewState | null | undefined): CrewState {
  return crew ?? { stage: 'lobby', chat: [], roles: {}, contract: null, images: [], baseCss: '' };
}

function replaceBranch(project: CodeProject, branch: Branch): CodeProject {
  return {
    ...project,
    branches: project.branches.map((entry) => (entry.id === branch.id ? branch : entry)),
  };
}

function patchBranch(project: CodeProject, branchId: string, patch: Partial<Branch>): CodeProject {
  return {
    ...project,
    branches: project.branches.map((entry) => (entry.id === branchId ? { ...entry, ...patch } : entry)),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function useProjectLive(projectId: string | undefined) {
  const [project, setProject] = useState<CodeProject | null>(null);
  const [loading, setLoading] = useState(Boolean(projectId));
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const mounted = useRef(true);
  const refreshTicket = useRef(0);

  const refresh = useCallback(async () => {
    if (!projectId) return;
    const ticket = ++refreshTicket.current;
    try {
      const result = await api<{ project: CodeProject }>(`/api/code/projects/${projectId}`);
      if (mounted.current && ticket === refreshTicket.current) {
        setProject(result.project);
        setError(null);
      }
    } catch (loadError) {
      if (mounted.current) setError(loadError instanceof Error ? loadError.message : 'Не удалось загрузить проект');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    mounted.current = true;
    if (!projectId) {
      setProject(null);
      setLoading(false);
      return () => {
        mounted.current = false;
      };
    }
    setLoading(true);
    const controller = new AbortController();
    let stopped = false;

    const handleEvent = (event: { event: string; data: unknown }) => {
      const data = (event.data ?? {}) as Record<string, unknown>;
      if (event.event === 'snapshot') {
        setProject(data.project as CodeProject);
        setLoading(false);
        setConnected(true);
        return;
      }
      setProject((current) => {
        if (!current) return current;
        switch (event.event) {
          case 'project.status':
            return {
              ...current,
              status: (data.status as CodeProject['status']) ?? current.status,
              phase: String(data.phase ?? current.phase),
            };
          case 'phase':
            return {
              ...current,
              phase: String(data.phase ?? current.phase),
              status: (data.status as CodeProject['status']) ?? current.status,
            };
          case 'branch.status':
            return patchBranch(current, String(data.branchId), {
              status: data.status as Branch['status'],
              detail: String(data.detail ?? ''),
              modelId: String(data.modelId ?? ''),
              modelLabel: String(data.modelLabel ?? ''),
              modelColor: String(data.modelColor ?? ''),
              activeFile: (data.activeFile as string | null) ?? null,
              activeLine: typeof data.activeLine === 'number' ? data.activeLine : null,
              tokens: Number(data.tokens ?? 0),
              usage: (data.usage as Branch['usage']) ?? { outputTokens: 0, inputTokens: 0 },
              repairRound: Number(data.repairRound ?? 0),
            });
          case 'activity': {
            const branchId = String(data.branchId);
            const activity = data.activity as Branch['activity'][number];
            return {
              ...current,
              branches: current.branches.map((branch) => {
                if (branch.id !== branchId) return branch;
                if (branch.activity.some((entry) => entry.id === activity.id)) return branch;
                return { ...branch, activity: [...branch.activity, activity].slice(-40) };
              }),
            };
          }
          case 'branch.live.reset':
            return patchBranch(current, String(data.branchId), { liveFiles: [] });
          case 'branch.live': {
            const branchId = String(data.branchId);
            const path = String(data.path);
            const offset = Number(data.offset ?? 0);
            const text = String(data.text ?? '');
            const complete = Boolean(data.complete);
            let gap = false;
            const next = {
              ...current,
              branches: current.branches.map((branch) => {
                if (branch.id !== branchId) return branch;
                const files = [...(branch.liveFiles ?? [])];
                const index = files.findIndex((file) => file.path === path);
                const previous = index >= 0 ? files[index]!.content : '';
                if (offset > previous.length) {
                  // Missed a chunk (e.g. reconnect): resync from the server snapshot.
                  gap = true;
                  return branch;
                }
                const entry = { path, content: previous.slice(0, offset) + text, complete };
                if (index >= 0) files[index] = entry;
                else files.push(entry);
                return {
                  ...branch,
                  liveFiles: files,
                  activeFile: (data.activeFile as string | null) ?? branch.activeFile,
                  activeLine: typeof data.activeLine === 'number' ? data.activeLine : branch.activeLine,
                };
              }),
            };
            if (gap) window.setTimeout(() => void refresh(), 0);
            return next;
          }
          case 'branch.complete': {
            const branch = data.branch as Branch;
            if (!current.branches.some((entry) => entry.id === branch.id)) {
              return { ...current, branches: [...current.branches, branch] };
            }
            return replaceBranch(current, branch);
          }
          case 'team.plan':
            return { ...current, team: data.plan as TeamPlan };
          case 'crew.stage':
            return { ...current, crew: { ...emptyCrew(current.crew), stage: data.stage as CrewState['stage'] } };
          case 'crew.chat': {
            const crew = emptyCrew(current.crew);
            const message = data.message as CrewMessage;
            if (crew.chat.some((entry) => entry.id === message.id)) return current;
            return { ...current, crew: { ...crew, chat: [...crew.chat, message] } };
          }
          case 'crew.roles':
            return { ...current, crew: { ...emptyCrew(current.crew), roles: data.roles as CrewState['roles'] } };
          case 'crew.contract':
            return {
              ...current,
              crew: {
                ...emptyCrew(current.crew),
                contract: data.contract as CrewState['contract'],
                images: (data.images as CrewState['images']) ?? [],
                baseCss: String(data.baseCss ?? ''),
              },
            };
          case 'project': {
            // Full project push (e.g. the merged team result branch was added).
            const next = data.project as CodeProject;
            return { ...current, ...next, branches: next.branches };
          }
          case 'validation':
            return patchBranch(current, String(data.branchId), {
              validation: data.validation as ValidationResult,
            });
          case 'review':
            return patchBranch(current, String(data.branchId), {
              review: data.review as ReviewResult,
            });
          case 'files': {
            const branchId = String(data.branchId);
            return current;
          }
          case 'file.updated': {
            const branchId = String(data.branchId);
            const path = String(data.path);
            const content = String(data.content);
            return {
              ...current,
              branches: current.branches.map((branch) => {
                if (branch.id !== branchId) return branch;
                return {
                  ...branch,
                  files: branch.files.map((file) => (file.path === path ? { ...file, content } : file)),
                };
              }),
            };
          }
          case 'selected': {
            const branchId = String(data.branchId);
            return {
              ...current,
              selectedBranchId: branchId,
              status: data.valid === false ? 'failed' : 'done',
              branches: current.branches.map((branch) => {
                if (branch.id === branchId) return { ...branch, status: 'selected' };
                if (branch.status === 'selected') return { ...branch, status: 'ready' };
                return branch;
              }),
            };
          }
          case 'error':
            return { ...current, error: String(data.message ?? 'Ошибка') };
          case 'sandbox':
            return {
              ...current,
              sandbox:
                data.status === 'running'
                  ? { status: 'running', url: data.url as string, port: data.port as number, logs: data.logs as string[] }
                  : data.status === 'failed'
                    ? { status: 'failed', error: String(data.error ?? 'Sandbox error') }
                    : { status: 'idle' },
            };
          case 'done':
            return current;
          case 'cancelled':
            return { ...current, status: 'cancelled', phase: 'Остановлено пользователем' };
          default:
            return current;
        }
      });
      if (event.event === 'done') {
        window.setTimeout(() => void refresh(), 120);
      }
    };

    void refresh();

    (async () => {
      let attempt = 0;
      while (!stopped) {
        try {
          await connectProjectEvents(projectId, controller.signal, handleEvent);
          attempt = 0;
        } catch (streamError) {
          if (stopped || streamError instanceof DOMException) break;
          if (attempt === 0) console.warn('[live] reconnecting', streamError);
        }
        if (stopped) break;
        setConnected(false);
        await delay(Math.min(4_000, 700 + attempt * 700));
        attempt += 1;
        if (!stopped) await refresh();
      }
    })();

    return () => {
      stopped = true;
      mounted.current = false;
      controller.abort();
    };
  }, [projectId, refresh]);

  return { project, setProject, loading, error, connected, refresh };
}
