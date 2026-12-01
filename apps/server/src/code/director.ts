import { randomUUID } from 'node:crypto';
import type {
  Branch,
  CodeProject,
  ModelActivity,
  ModelPublic,
  ReviewResult,
  TeamPlan,
  TeamSection,
  ValidationResult,
  CrewContract,
  CrewImage,
  CrewMessage,
  CrewRole,
  CrewState,
} from '../types.js';
import {
  assignRoles,
  buildContractMessages,
  buildLobbyMessages,
  buildRoleMessages,
  cleanLobbyReply,
  crewBaseCss,
  fallbackContract,
  mergeCrew,
  parseContract,
  parseRoleOutput,
  roleFromText,
  rolesFor,
  ROLE_INFO,
} from './crew.js';
import { findCommonsImage } from './images.js';
import {
  baseCss,
  buildPlanMessages,
  buildSectionMessages,
  fallbackPlan,
  mergeTeam,
  parsePlan,
  parseSectionPart,
  type SectionPart,
} from './team.js';
import { makeBranchFile } from './workspace.js';
import type { CodeProjectRepository } from '../repositories/codeProjects.js';
import type { CodeEventHub } from './events.js';
import type { ModelRouter } from '../routing/router.js';
import { AllModelsFailedError } from '../routing/router.js';
import { isAbortError } from '../providers/errors.js';
import { BundleStreamTracker, extractJsonValue, parseBundle, type GeneratedBundle, type LiveFile } from './parser.js';
import { buildGenerationMessages, buildReviewMessages } from './prompts.js';
import { scoreBranch, validateSyntax } from './validator.js';
import type { WorkspaceManager } from './workspace.js';
import type { SandboxManager } from './sandbox.js';
import { config } from '../env.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import type { RateLimiter } from '../http/rateLimit.js';
import type { NoteRepository } from '../agent/notes.js';
import { normalizeAgent } from '../agent/prefs.js';
import { CODE_AGENT_SYSTEM } from '../agent/prompts.js';
import { runAgentLoop } from '../agent/loop.js';
import { toolsFor } from '../agent/registry.js';
import { bundleFromAgent } from './materialize.js';
import { MODEL_CATALOG } from '../models/catalog.js';
import { assignCodePlan } from '../orchestrator/run.js';

const MAX_ACTIVITY = 40;

function now(): string {
  return new Date().toISOString();
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });
}

function titleFromBrief(brief: string): string {
  return brief.replace(/\s+/g, ' ').trim().slice(0, 74) || 'Новый проект';
}

function publicModel(model: ModelPublic) {
  return {
    id: model.id,
    label: model.label,
    provider: model.provider,
    color: model.color,
    demo: Boolean(model.demo),
    contextWindow: model.contextWindow,
    scores: model.scores,
  };
}

export class CodeDirector {
  private readonly repo: CodeProjectRepository;
  private readonly router: ModelRouter;
  private readonly workspace: WorkspaceManager;
  private readonly sandbox: SandboxManager;
  private readonly hub: CodeEventHub;
  private readonly notes: NoteRepository;
  private readonly toolLimiter: RateLimiter;
  private readonly profiles: ProfileRepository;
  private readonly controllers = new Map<string, AbortController>();
  private readonly drafts = new Map<string, Map<string, LiveFile[]>>();

  constructor(deps: {
    repo: CodeProjectRepository;
    router: ModelRouter;
    workspace: WorkspaceManager;
    sandbox: SandboxManager;
    hub: CodeEventHub;
    notes: NoteRepository;
    toolLimiter: RateLimiter;
    profiles: ProfileRepository;
  }) {
    this.repo = deps.repo;
    this.router = deps.router;
    this.workspace = deps.workspace;
    this.sandbox = deps.sandbox;
    this.hub = deps.hub;
    this.notes = deps.notes;
    this.toolLimiter = deps.toolLimiter;
    this.profiles = deps.profiles;
  }

  async create(userId: string, brief: string, mode: 'crew' | 'team' | 'arena' = 'crew'): Promise<CodeProject> {
    const selectionStarted = performance.now();
    const classification = this.router.classify(brief);
    const seats = mode === 'crew' ? 4 : 3;
    const toolTeam = this.router.selectTeam('code', seats, {
      estimatedTokens: classification.estimatedTokens,
      requireTools: true,
    });
    const team =
      toolTeam.length >= 2
        ? toolTeam
        : this.router.selectTeam('code', seats, { estimatedTokens: classification.estimatedTokens });
    if (team.length < 2) {
      throw new Error(
        'Для Code Mode нужны минимум 2 доступные модели. Добавьте второй провайдер/ключ или включите MOCK_PROVIDER.',
      );
    }
    const reviewer = this.router.selectReviewer(
      'reasoning',
      team.map((model) => model.id),
      classification.estimatedTokens,
    );
    const selectionMs = Math.round(performance.now() - selectionStarted);

    const createdAt = now();
    const projectId = randomUUID();
    const project: CodeProject = {
      id: projectId,
      userId,
      title: titleFromBrief(brief),
      brief,
      mode,
      team: null,
      crew: null,
      teamResultBranchId: null,
      status: 'planning',
      phase: 'Агенты сами решают, как собрать проект',
      task: classification.task,
      classificationConfidence: classification.confidence,
      selectedBranchId: null,
      branches: team.map((model) => ({ ...this.newBranch(model, createdAt), projectId })),
      events: [],
      createdAt,
      updatedAt: createdAt,
      totalOutputTokens: 0,
      error: null,
      sandbox: { status: 'idle' },
    };
    await this.repo.create(project);

    const controller = new AbortController();
    this.controllers.set(project.id, controller);

    this.hub.publish(project.id, 'project', { project });
    this.hub.publish(project.id, 'team', {
      models: team.map(publicModel),
      reviewer: reviewer ? publicModel(reviewer) : null,
      task: classification.task,
      confidence: classification.confidence,
      classificationReason: classification.reason,
      classificationLatencyMs: classification.latencyMs,
      selectionMs,
    });

    setImmediate(() => {
      // Crew and team no longer follow a fixed role or section script.
      // Every mode is the same autonomous loop; preview and compare still read branch files.
      void this.run(project, team, reviewer, controller);
    });

    return project;
  }

  cancel(userId: string, projectId: string): boolean {
    // Ownership is checked by the route before this call.
    void userId;
    const controller = this.controllers.get(projectId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  isRunning(projectId: string): boolean {
    return this.controllers.has(projectId);
  }

  /** Revise the finished project in place instead of opening a new arena. */
  async followUp(userId: string, projectId: string, instruction: string): Promise<CodeProject> {
    const existing = await this.repo.get(userId, projectId);
    if (!existing) throw new Error('Проект не найден');
    if (this.isRunning(projectId)) throw new Error('Проект ещё выполняется');
    const target = this.revisionTarget(existing);
    if (!target) throw new Error('Нет готовых файлов для доработки');

    const note = instruction.trim().slice(0, 4_000);
    const controller = new AbortController();
    this.controllers.set(projectId, controller);
    await this.repo.mutateProject(userId, projectId, (draft) => {
      draft.status = 'generating';
      draft.phase = 'Дорабатываем по замечанию';
      draft.error = null;
      const addition = `\n\nДоработка: ${note}`;
      draft.brief = `${draft.brief}${addition}`.slice(0, 20_000);
      draft.updatedAt = now();
    });
    const project = await this.repo.get(userId, projectId);
    if (!project) {
      this.controllers.delete(projectId);
      throw new Error('Проект не найден');
    }
    this.hub.publish(projectId, 'project.status', { status: project.status, phase: project.phase });
    setImmediate(() => {
      void this.runFollowUp(userId, projectId, target.id, note, controller);
    });
    return project;
  }

  private revisionTarget(project: CodeProject): Branch | null {
    const withFiles = (id: string | null | undefined) =>
      project.branches.find((branch) => branch.id === id && branch.files.length > 0) ?? null;
    return (
      withFiles(project.selectedBranchId) ??
      withFiles(project.teamResultBranchId) ??
      [...project.branches].reverse().find((branch) => branch.files.length > 0) ??
      null
    );
  }

  private async runFollowUp(
    userId: string,
    projectId: string,
    branchId: string,
    instruction: string,
    controller: AbortController,
  ): Promise<void> {
    try {
      const project = await this.repo.get(userId, projectId);
      const branch = project?.branches.find((entry) => entry.id === branchId);
      if (!project || !branch) return;
      if (controller.signal.aborted) return;
      branch.status = 'writing';
      branch.detail = 'доработка по замечанию';
      branch.error = null;
      this.publishStatus(branch);
      const generated = await this.driveAgent(
        project,
        branch,
        controller.signal,
        `Задача:\n${project.brief}\n\nНовое замечание:\n${instruction}\n\nИзмени проект так, как считаешь нужным.`,
        'доработка по замечанию',
      );
      if (controller.signal.aborted) return;
      const parsed = bundleFromAgent(generated);
      if (!parsed.ok) {
        branch.status = 'failed';
        branch.error = parsed.error;
        branch.detail = 'доработка не применилась';
        project.status = 'failed';
        project.phase = 'Не удалось применить доработку';
        project.error = parsed.error;
        project.updatedAt = now();
        this.publishStatus(branch);
        await this.repo.replace(project);
        this.hub.publish(project.id, 'project', { project });
        return;
      }
      await this.applyBundle(project, branch, parsed.bundle);
      branch.status = 'selected';
      branch.detail = 'доработка применена';
      branch.score = Math.max(branch.score, 1);
      project.selectedBranchId = branch.id;
      project.status = 'done';
      project.phase = 'Доработка применена';
      project.error = null;
      project.totalOutputTokens += generated.outputTokens;
      project.updatedAt = now();
      for (const entry of project.branches) {
        if (entry.id === branch.id) continue;
        if (entry.status === 'selected') entry.status = 'ready';
      }
      await this.repo.replace(project);
      this.hub.publish(project.id, 'branch.complete', { branch });
      this.hub.publish(project.id, 'project', { project });
      this.hub.publish(project.id, 'project.status', { status: project.status, phase: project.phase });
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : 'Не удалось доработать проект';
      const project = await this.repo.get(userId, projectId);
      if (!project) return;
      project.status = 'failed';
      project.phase = 'Доработка остановилась';
      project.error = message;
      project.updatedAt = now();
      const branch = project.branches.find((entry) => entry.id === branchId);
      if (branch) {
        branch.status = 'failed';
        branch.error = message;
        this.publishStatus(branch);
      }
      await this.repo.replace(project);
      this.hub.publish(project.id, 'project', { project });
    } finally {
      if (this.controllers.get(projectId) === controller) this.controllers.delete(projectId);
    }
  }

  /** Up-to-date streamed drafts per branch (the stored project may lag behind). */
  liveDrafts(projectId: string): Map<string, LiveFile[]> | undefined {
    return this.drafts.get(projectId);
  }

  private setDraft(projectId: string, branchId: string, files: LiveFile[] | null): void {
    const byBranch = this.drafts.get(projectId) ?? new Map<string, LiveFile[]>();
    if (files) byBranch.set(branchId, files);
    else byBranch.delete(branchId);
    if (byBranch.size > 0) this.drafts.set(projectId, byBranch);
    else this.drafts.delete(projectId);
  }

  shutdown(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  private newBranch(model: ModelPublic, timestamp: string): Branch {
    return {
      id: randomUUID(),
      projectId: '',
      modelId: model.id,
      modelLabel: model.label,
      modelColor: model.color,
      status: 'queued',
      detail: 'ждёт старта',
      files: [],
      entry: 'index.html',
      kind: 'static',
      score: 0,
      review: null,
      validation: null,
      usage: { outputTokens: 0, inputTokens: 0 },
      tokens: 0,
      activeFile: null,
      activeLine: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      error: null,
      repairRound: 0,
      activity: [],
    };
  }

  private record(branch: Branch, phase: string, text: string, tone: ModelActivity['tone'] = 'neutral'): ModelActivity {
    const activity: ModelActivity = {
      id: randomUUID(),
      at: now(),
      phase,
      text,
      file: branch.activeFile ?? undefined,
      line: branch.activeLine ?? undefined,
      tone,
    };
    branch.activity.push(activity);
    if (branch.activity.length > MAX_ACTIVITY) branch.activity.splice(0, branch.activity.length - MAX_ACTIVITY);
    this.hub.publish(branch.projectId, 'activity', { branchId: branch.id, activity });
    return activity;
  }

  private publishStatus(branch: Branch): void {
    branch.updatedAt = now();
    this.hub.publish(branch.projectId, 'branch.status', {
      branchId: branch.id,
      status: branch.status,
      detail: branch.detail,
      modelId: branch.modelId,
      modelLabel: branch.modelLabel,
      modelColor: branch.modelColor,
      activeFile: branch.activeFile,
      activeLine: branch.activeLine,
      tokens: branch.tokens,
      usage: branch.usage,
      repairRound: branch.repairRound,
    });
  }

  private async persist(project: CodeProject): Promise<void> {
    project.updatedAt = now();
    await this.repo.replace(project);
  }

  private phase(project: CodeProject, phase: string): void {
    project.phase = phase;
    project.updatedAt = now();
    this.hub.publish(project.id, 'phase', { phase, status: project.status });
  }

  private async run(
    project: CodeProject,
    team: ModelPublic[],
    reviewer: ModelPublic | null,
    controller: AbortController,
  ): Promise<void> {
    try {
      project.status = 'generating';
      project.phase = 'Оркестратор решает, кто что пишет';
      this.hub.publish(project.id, 'project.status', { status: project.status, phase: project.phase });
      await this.persist(project);

      let assigned = new Map<string, { title: string; brief: string; modelId: string }>();
      try {
        assigned = await assignCodePlan(this.router, MODEL_CATALOG, project.brief, team, controller.signal);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) throw error;
      }
      if (assigned.size > 0) {
        this.phase(project, `Оркестратор раздал ${assigned.size} задачи`);
        this.hub.publish(project.id, 'plan', {
          steps: [...assigned.entries()].map(([branchId, task]) => ({ branchId, title: task.title })),
        });
      }

      let completed = 0;
      await Promise.all(
        project.branches.map(async (branch) => {
          branch.projectId = project.id;
          // assignCodePlan keys tasks by the team member's model id, and each
          // branch is created from that member (branch.modelId), not by branch.id.
          const task = assigned.get(branch.modelId);
          if (assigned.size > 0 && !task) {
            branch.status = 'failed';
            branch.detail = 'оркестратор не выбрал эту ветку';
            branch.error = null;
            this.publishStatus(branch);
            return;
          }
          if (task) {
            const model = team.find((entry) => entry.id === task.modelId);
            if (model) {
              branch.modelId = model.id;
              branch.modelLabel = model.label;
              branch.modelColor = model.color;
            }
            this.record(branch, 'plan', task.title, 'info');
          }
          await this.runBranch(project, branch, reviewer, controller, task?.brief);
          completed += 1;
          project.totalOutputTokens = project.branches.reduce((sum, entry) => sum + entry.usage.outputTokens, 0);
          if (!controller.signal.aborted) {
            this.phase(project, `${completed} из ${project.branches.length} веток завершили проверку`);
          }
          await this.persist(project);
        }),
      );

      if (controller.signal.aborted) {
        project.status = 'cancelled';
        project.phase = 'Остановлено пользователем';
        for (const branch of project.branches) {
          if (branch.status !== 'ready' && branch.status !== 'failed') {
            branch.status = 'failed';
            branch.error = 'Остановлено пользователем';
          }
        }
        await this.persist(project);
        this.hub.publish(project.id, 'cancelled', {});
        return;
      }

      const scored = [...project.branches].sort((a, b) => b.score - a.score);
      const eligible = scored.filter((branch) => branch.validation?.ok && !branch.error && branch.files.length > 0);
      const best = eligible[0] ?? scored.find((branch) => branch.files.length > 0) ?? null;
      if (!best) {
        project.status = 'failed';
        project.phase = 'Ни одна ветка не дала результата';
        project.error = 'Все модели завершились ошибкой. Проверьте лимиты и ключи и попробуйте снова.';
        await this.persist(project);
        this.hub.publish(project.id, 'error', { message: project.error });
        this.hub.publish(project.id, 'done', { projectId: project.id });
        return;
      }

      best.status = 'selected';
      project.selectedBranchId = best.id;
      const allValid = Boolean(best.validation?.ok) && !best.error;
      project.status = allValid ? 'done' : 'failed';
      project.phase = allValid ? 'Лучшая ветка выбрана' : 'Выбрана лучшая из невалидных веток';
      project.error = allValid ? null : 'Ни одна ветка не прошла все проверки — показана лучшая, с диагностикой.';
      await this.persist(project);

      this.hub.publish(project.id, 'selected', {
        branchId: best.id,
        score: best.score,
        valid: allValid,
        reason: allValid
          ? `Валидация пройдена; ревью ${best.review?.score ?? '—'}/100; ${best.kind === 'node' ? (this.sandbox.enabled ? 'сервер поднялся в sandbox' : 'runtime не проверялся (sandbox отключён)') : 'статические проверки и ревью'}.`
          : 'Не все проверки пройдены, показана ветка с максимальным score.',
        comparison: scored.map((branch) => ({
          branchId: branch.id,
          model: branch.modelLabel,
          score: branch.score,
          valid: Boolean(branch.validation?.ok),
          review: branch.review?.score ?? null,
          files: branch.files.length,
          tokens: branch.usage.outputTokens,
        })),
      });
      if (!allValid) this.hub.publish(project.id, 'error', { message: project.error });
      this.hub.publish(project.id, 'done', { projectId: project.id });
    } catch (error) {
      console.error('[director] project failed', error);
      project.status = controller.signal.aborted ? 'cancelled' : 'failed';
      project.phase = controller.signal.aborted ? 'Остановлено пользователем' : 'Ошибка режиссёра';
      project.error = controller.signal.aborted
        ? null
        : error instanceof Error
          ? error.message
          : 'Неизвестная ошибка режиссёра';
      await this.persist(project).catch(() => undefined);
      if (!controller.signal.aborted) {
        this.hub.publish(project.id, 'error', { message: project.error });
      }
      this.hub.publish(project.id, 'done', { projectId: project.id });
    } finally {
      this.controllers.delete(project.id);
      // The final persisted project already carries any drafts of failed branches.
      this.drafts.delete(project.id);
    }
  }

  private crewSay(project: CodeProject, from: string, author: string, color: string, text: string): void {
    const message: CrewMessage = { id: randomUUID(), from, author, color, text, at: now() };
    project.crew!.chat.push(message);
    this.hub.publish(project.id, 'crew.chat', { message });
  }

  private crewStage(project: CodeProject, stage: CrewState['stage']): void {
    project.crew!.stage = stage;
    this.hub.publish(project.id, 'crew.stage', { stage });
  }

  /**
   * Crew mode: agents gather in a sandbox and agree on roles in their own
   * words, the director writes one shared contract and finds photos, then
   * every agent works on the SAME page at once: text, design, functionality,
   * and a helper that polishes and takes over a role that fails.
   */
  private async runCrew(
    project: CodeProject,
    team: ModelPublic[],
    reviewer: ModelPublic | null,
    controller: AbortController,
  ): Promise<void> {
    const signal = controller.signal;
    project.crew = { stage: 'lobby', chat: [], roles: {}, contract: null, images: [], baseCss: '' };
    const crew = project.crew;
    const director = reviewer ?? team[0] ?? null;
    try {
      this.hub.publish(project.id, 'crew.stage', { stage: 'lobby' });

      // 1. Everyone joins the sandbox.
      for (const branch of project.branches) {
        if (signal.aborted) break;
        branch.projectId = project.id;
        branch.status = 'queued';
        branch.detail = 'в песочнице';
        this.publishStatus(branch);
        this.record(branch, 'join', `${branch.modelLabel} зашла в песочницу`, 'info');
        this.hub.publish(project.id, 'team.join', { branchId: branch.id });
        await abortableDelay(400, signal);
      }

      // 2. Each agent speaks for itself: which role it takes and one idea.
      const available = rolesFor(project.branches.length);
      this.crewSay(project, 'director', 'Директор', '#ffffff', `Задача: «${project.brief.slice(0, 160)}». Роли: ${available.map((role) => ROLE_INFO[role].word).join(', ')}. Кто что берёт?`);
      const requests: Record<string, CrewRole | null> = {};
      for (const branch of project.branches) {
        if (signal.aborted) break;
        branch.detail = 'говорит в песочнице';
        this.publishStatus(branch);
        let text = '';
        try {
          const reply = await this.router.complete({
            messages: buildLobbyMessages(project.brief, branch.modelLabel, available, crew.chat),
            purpose: 'chat',
            task: 'chat',
            preferredModelId: branch.modelId,
            signal,
            maxTokens: 700,
            temperature: 0.7,
            maxAttempts: 2,
          });
          text = cleanLobbyReply(reply.text);
        } catch (error) {
          if (signal.aborted) throw error;
        }
        requests[branch.id] = text ? roleFromText(text) : null;
        this.crewSay(project, branch.id, branch.modelLabel, branch.modelColor, text || '(не ответила вовремя — роль назначит директор)');
        branch.detail = 'в песочнице';
        this.publishStatus(branch);
      }
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

      // 3. Director settles roles: what each agent asked for, first come first served.
      crew.roles = assignRoles(project.branches.map((branch) => branch.id), requests);
      this.hub.publish(project.id, 'crew.roles', { roles: crew.roles });
      const summary = project.branches
        .map((branch) => `${branch.modelLabel} — ${ROLE_INFO[crew.roles[branch.id]!].word}`)
        .join(', ');
      this.crewSay(project, 'director', 'Директор', '#ffffff', `Договорились: ${summary}. Пишу общий контракт и переношу всех на холст.`);
      for (const branch of project.branches) {
        const role = crew.roles[branch.id]!;
        branch.detail = `роль: ${ROLE_INFO[role].title.toLowerCase()}`;
        this.publishStatus(branch);
        this.record(branch, 'role', `Роль: ${ROLE_INFO[role].title} (${ROLE_INFO[role].file})`, 'info');
      }

      // 4. One shared contract (structure, classes, interactions, photos) for everyone.
      this.crewStage(project, 'contract');
      this.phase(project, 'Директор пишет общий контракт');
      let contract: CrewContract | null = null;
      if (director) {
        try {
          const result = await this.router.complete({
            messages: buildContractMessages(project.brief, crew.chat),
            purpose: 'review',
            task: 'reasoning',
            preferredModelId: director.id,
            signal,
            maxTokens: 2_000,
            temperature: 0.3,
            maxAttempts: 2,
          });
          contract = parseContract(result.text, project.brief, result.model.label);
        } catch (error) {
          if (signal.aborted) throw error;
        }
      }
      contract ??= fallbackContract(project.brief);
      crew.contract = contract;
      crew.baseCss = crewBaseCss(contract);
      if (contract.images.length) {
        this.phase(project, 'Ищем свободные фото в Wikimedia Commons');
        const found = await Promise.all(
          contract.images.map((image) =>
            findCommonsImage(image.key, image.query, image.alt, signal).catch(() => null),
          ),
        );
        crew.images = found.filter((image): image is CrewImage => Boolean(image));
        const names = crew.images.map((image) => `«${image.title}» (${image.license})`).join(', ');
        this.crewSay(
          project,
          'director',
          'Директор',
          '#ffffff',
          crew.images.length ? `Нашёл фото: ${names}.` : 'Подходящих свободных фото не нашлось — обойдёмся без них.',
        );
      }
      this.hub.publish(project.id, 'crew.contract', { contract, images: crew.images, baseCss: crew.baseCss });
      await this.persist(project);

      // 5. Everyone on the canvas: same page, own layer.
      this.crewStage(project, 'canvas');
      project.status = 'generating';
      project.phase = `${project.branches.length} агента собирают один сайт`;
      this.hub.publish(project.id, 'project.status', { status: project.status, phase: project.phase });
      const parts: Partial<Record<CrewRole, string | null>> = {};
      await Promise.all(
        project.branches.map(async (branch) => {
          const role = crew.roles[branch.id]!;
          parts[role] = await this.runRole(project, branch, role, signal);
          project.totalOutputTokens = project.branches.reduce((sum, entry) => sum + entry.usage.outputTokens, 0);
          await this.persist(project);
        }),
      );
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

      // 6. Someone who finished takes over a role that failed (helper first).
      const missing = rolesFor(project.branches.length).filter((role) => role !== 'helper' && !parts[role]);
      const helpers = project.branches
        .filter((branch) => branch.status === 'ready')
        .sort((a, b) => Number(crew.roles[b.id] === 'helper') - Number(crew.roles[a.id] === 'helper'));
      if (missing.length && helpers.length) {
        this.phase(project, 'Помощник подхватывает упавшую роль');
        await Promise.all(
          missing.map(async (role, index) => {
            const helper = helpers[index % helpers.length]!;
            const failed = project.branches.find((branch) => crew.roles[branch.id] === role);
            const branch: Branch = {
              ...this.newBranch({ id: helper.modelId, label: helper.modelLabel, color: helper.modelColor } as ModelPublic, now()),
              projectId: project.id,
            };
            project.branches.push(branch);
            crew.roles[branch.id] = role;
            if (failed) this.record(failed, 'handoff', `Роль «${ROLE_INFO[role].title}» передана ${helper.modelLabel}`, 'warn');
            this.crewSay(project, helper.id, helper.modelLabel, helper.modelColor, `Беру на себя «${ROLE_INFO[role].word}» вместо ${failed?.modelLabel ?? 'коллеги'}.`);
            this.hub.publish(project.id, 'project', { project });
            parts[role] = await this.runRole(project, branch, role, signal);
            await this.persist(project);
          }),
        );
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      }

      // 7. Assemble, validate and review the one site.
      this.crewStage(project, 'merge');
      this.phase(project, 'Собираем слои в один сайт');
      const merged = mergeCrew(contract, parts, crew.images);
      const result: Branch = {
        ...this.newBranch({ id: 'team', label: 'Команда', color: '#c8ff4d' } as ModelPublic, now()),
        projectId: project.id,
        modelId: 'team',
        status: 'validating',
        detail: 'собирает слои',
      };
      project.branches.push(result);
      project.teamResultBranchId = result.id;
      this.hub.publish(project.id, 'project', { project });
      for (const problem of merged.problems) this.record(result, 'merge', problem, 'warn');
      await this.applyBundle(project, result, { name: contract.name, kind: 'static', entry: 'index.html', files: merged.files, notes: '' });
      const validation = await this.validate(project, result, signal);
      for (const problem of merged.problems) validation.warnings.push(problem);
      result.validation = validation;
      result.review = await this.reviewBranch(project, result, director, signal);
      result.score = scoreBranch(result);
      result.status = 'selected';
      result.detail = validation.ok ? 'сайт собран' : 'собран с ошибками';
      this.publishStatus(result);
      this.hub.publish(project.id, 'branch.complete', { branch: result });

      const ok = validation.ok && merged.problems.length === 0;
      this.crewStage(project, 'done');
      project.selectedBranchId = result.id;
      project.status = ok ? 'done' : 'failed';
      project.phase = ok ? 'Команда собрала сайт' : 'Сайт собран с проблемами';
      project.error = ok ? null : [...validation.errors, ...merged.problems].slice(0, 3).join('; ') || null;
      await this.persist(project);
      this.hub.publish(project.id, 'selected', {
        branchId: result.id,
        score: result.score,
        valid: ok,
        reason: ok ? `Сайт собран; ревью ${result.review?.score ?? '—'}/100.` : 'Сайт собран, но есть проблемы — см. диагностику.',
        comparison: [],
      });
      if (!ok && project.error) this.hub.publish(project.id, 'error', { message: project.error });
      this.hub.publish(project.id, 'done', { projectId: project.id });
    } catch (error) {
      const aborted = signal.aborted || isAbortError(error);
      if (!aborted) console.error('[director] crew project failed', error);
      project.status = aborted ? 'cancelled' : 'failed';
      project.phase = aborted ? 'Остановлено пользователем' : 'Ошибка режиссёра';
      project.error = aborted ? null : error instanceof Error ? error.message : 'Неизвестная ошибка режиссёра';
      for (const branch of project.branches) {
        if (!['ready', 'failed', 'selected'].includes(branch.status)) {
          branch.status = 'failed';
          branch.error = aborted ? 'Остановлено пользователем' : project.error;
        }
      }
      await this.persist(project).catch(() => undefined);
      if (aborted) this.hub.publish(project.id, 'cancelled', {});
      else this.hub.publish(project.id, 'error', { message: project.error });
      this.hub.publish(project.id, 'done', { projectId: project.id });
    } finally {
      this.controllers.delete(project.id);
      this.drafts.delete(project.id);
    }
  }

  /** One agent writes its layer of the shared page; one retry if unusable. */
  private async runRole(project: CodeProject, branch: Branch, role: CrewRole, signal: AbortSignal): Promise<string | null> {
    const crew = project.crew!;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          branch.repairRound = attempt;
          this.record(branch, 'repair', 'Ответ без нужного файла — пишу заново', 'warn');
        }
        const raw = await this.streamBranch(
          project,
          branch,
          buildRoleMessages(project.brief, role, crew.contract!, crew.images, crew.chat, branch.modelLabel),
          signal,
          `${ROLE_INFO[role].title.toLowerCase()} · ${ROLE_INFO[role].file}`,
        );
        const content = parseRoleOutput(raw, role);
        if (!content) continue;
        await this.applyBundle(project, branch, {
          name: ROLE_INFO[role].title,
          kind: 'static',
          entry: ROLE_INFO[role].file,
          files: [makeBranchFile(ROLE_INFO[role].file, content)],
          notes: '',
        });
        branch.status = 'ready';
        branch.detail = `${ROLE_INFO[role].title.toLowerCase()} готов`;
        this.record(branch, 'ready', `${ROLE_INFO[role].file} написан`, 'success');
        this.publishStatus(branch);
        this.hub.publish(project.id, 'branch.complete', { branch });
        return content;
      }
      throw new Error(`Модель дважды не вернула ${ROLE_INFO[role].file}`);
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw error;
      branch.status = 'failed';
      branch.detail = 'ошибка';
      branch.error = error instanceof Error ? error.message : 'Неизвестная ошибка';
      this.record(branch, 'error', branch.error.slice(0, 280), 'error');
      this.publishStatus(branch);
      this.hub.publish(project.id, 'branch.complete', { branch });
      return null;
    }
  }

  /**
   * Team mode: agents join one shared workspace, a planner splits the page
   * into sections, every agent streams its own section of the SAME page in
   * parallel, then the parts are merged, validated and reviewed as one site.
   */
  private async runTeam(
    project: CodeProject,
    team: ModelPublic[],
    reviewer: ModelPublic | null,
    controller: AbortController,
  ): Promise<void> {
    const signal = controller.signal;
    try {
      // 1. Agents join the shared zone one by one (paced so each arrival is visible).
      for (const branch of project.branches) {
        if (signal.aborted) break;
        branch.projectId = project.id;
        branch.status = 'queued';
        branch.detail = 'в общей зоне, ждёт план';
        this.publishStatus(branch);
        this.record(branch, 'join', `${branch.modelLabel} подключилась к общей зоне`, 'info');
        this.hub.publish(project.id, 'team.join', { branchId: branch.id });
        await abortableDelay(450, signal);
      }

      // 2. Plan: split the page into one section per agent and fix shared tokens.
      this.phase(project, 'Режиссёр делит сайт на блоки');
      const agentIds = project.branches.map((branch) => branch.id);
      const planner = reviewer ?? team[0] ?? null;
      let plan: TeamPlan | null = null;
      if (planner) {
        try {
          const result = await this.router.complete({
            messages: buildPlanMessages(project.brief, agentIds.length),
            purpose: 'review',
            task: 'reasoning',
            preferredModelId: planner.id,
            signal,
            maxTokens: 1_200,
            temperature: 0.3,
            maxAttempts: 2,
          });
          plan = parsePlan(result.text, project.brief, agentIds, result.model.label);
        } catch (error) {
          if (signal.aborted) throw error;
          console.warn('[director] team plan failed, using fallback', error instanceof Error ? error.message : error);
        }
      }
      plan ??= fallbackPlan(project.brief, agentIds);
      plan.baseCss = baseCss(plan);
      project.team = plan;
      this.hub.publish(project.id, 'team.plan', { plan });
      for (const section of plan.sections) {
        const branch = project.branches.find((entry) => entry.id === section.agentBranchId);
        if (!branch) continue;
        branch.detail = `задача: «${section.title}»`;
        this.publishStatus(branch);
        this.record(branch, 'task', `Взяла блок «${section.title}»: ${section.task}`, 'info');
      }
      await this.persist(project);

      // 3. Everyone builds the same page at once, each in its own section.
      project.status = 'generating';
      project.phase = `${project.branches.length} агента собирают один сайт`;
      this.hub.publish(project.id, 'project.status', { status: project.status, phase: project.phase });
      const parts: Record<string, SectionPart | null> = {};
      await Promise.all(
        plan.sections.map(async (section) => {
          const branch = project.branches.find((entry) => entry.id === section.agentBranchId)!;
          parts[section.id] = await this.runSection(project, plan!, section, branch, signal);
          project.totalOutputTokens = project.branches.reduce((sum, entry) => sum + entry.usage.outputTokens, 0);
          await this.persist(project);
        }),
      );
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

      // 3b. A teammate who finished picks up any section whose agent failed.
      const missing = plan.sections.filter((section) => !parts[section.id]);
      const helpers = project.branches.filter(
        (branch) => branch.status === 'ready' && plan!.sections.some((section) => section.agentBranchId === branch.id),
      );
      if (missing.length > 0 && helpers.length > 0) {
        this.phase(project, `Команда подхватывает ${missing.length === 1 ? 'брошенный блок' : `${missing.length} брошенных блока`}`);
        await Promise.all(
          missing.map(async (section, index) => {
            const helper = helpers[index % helpers.length]!;
            const failed = project.branches.find((branch) => branch.id === section.agentBranchId);
            const branch: Branch = {
              ...this.newBranch({ id: helper.modelId, label: helper.modelLabel, color: helper.modelColor } as ModelPublic, now()),
              projectId: project.id,
            };
            project.branches.push(branch);
            section.agentBranchId = branch.id;
            if (failed) this.record(failed, 'handoff', `Блок «${section.title}» передан ${helper.modelLabel}`, 'warn');
            this.hub.publish(project.id, 'project', { project });
            this.hub.publish(project.id, 'team.plan', { plan });
            this.record(branch, 'task', `Подхватила блок «${section.title}» вместо ${failed?.modelLabel ?? 'агента'}`, 'info');
            parts[section.id] = await this.runSection(project, plan!, section, branch, signal);
            await this.persist(project);
          }),
        );
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      }

      // 4. Merge into one site, then validate and review it as a whole.
      const written = Object.values(parts).filter(Boolean).length;
      if (written === 0) {
        project.status = 'failed';
        project.phase = 'Ни один агент не написал свой блок';
        project.error = 'Все агенты завершились ошибкой. Проверьте лимиты и ключи и попробуйте снова.';
        await this.persist(project);
        this.hub.publish(project.id, 'error', { message: project.error });
        this.hub.publish(project.id, 'done', { projectId: project.id });
        return;
      }
      this.phase(project, 'Склеиваем блоки в один сайт');
      const merged = mergeTeam(plan, parts);
      const result: Branch = {
        ...this.newBranch(
          { id: 'team', label: 'Команда', color: '#c8ff4d' } as ModelPublic,
          now(),
        ),
        projectId: project.id,
        modelId: 'team',
        status: 'validating',
        detail: 'склеивает блоки',
      };
      project.branches.push(result);
      project.teamResultBranchId = result.id;
      this.hub.publish(project.id, 'project', { project });
      for (const problem of merged.problems) this.record(result, 'merge', problem, 'warn');
      this.record(result, 'merge', `Собрано из ${written} блоков: index.html, styles.css, app.js`, 'success');
      await this.applyBundle(project, result, {
        name: plan.name,
        kind: 'static',
        entry: 'index.html',
        files: merged.files,
        notes: '',
      });
      const validation = await this.validate(project, result, signal);
      for (const problem of merged.problems) validation.warnings.push(problem);
      result.validation = validation;
      result.review = await this.reviewBranch(project, result, reviewer, signal);
      result.score = scoreBranch(result);
      result.status = 'selected';
      result.detail = validation.ok ? `готово · ${written} из ${plan.sections.length} блоков` : 'готово с ошибками';
      this.publishStatus(result);
      this.hub.publish(project.id, 'branch.complete', { branch: result });

      const ok = validation.ok && written === plan.sections.length;
      project.selectedBranchId = result.id;
      project.status = ok ? 'done' : 'failed';
      project.phase = ok ? 'Команда собрала сайт' : 'Сайт собран с проблемами';
      project.error = ok ? null : [...validation.errors, ...merged.problems].slice(0, 3).join('; ') || null;
      await this.persist(project);
      this.hub.publish(project.id, 'selected', {
        branchId: result.id,
        score: result.score,
        valid: ok,
        reason: ok
          ? `Все ${written} блока собраны; ревью ${result.review?.score ?? '—'}/100.`
          : 'Сайт собран, но есть проблемы — см. диагностику.',
        comparison: [],
      });
      if (!ok && project.error) this.hub.publish(project.id, 'error', { message: project.error });
      this.hub.publish(project.id, 'done', { projectId: project.id });
    } catch (error) {
      const aborted = signal.aborted || isAbortError(error);
      if (!aborted) console.error('[director] team project failed', error);
      project.status = aborted ? 'cancelled' : 'failed';
      project.phase = aborted ? 'Остановлено пользователем' : 'Ошибка режиссёра';
      project.error = aborted ? null : error instanceof Error ? error.message : 'Неизвестная ошибка режиссёра';
      for (const branch of project.branches) {
        if (!['ready', 'failed', 'selected'].includes(branch.status)) {
          branch.status = 'failed';
          branch.error = aborted ? 'Остановлено пользователем' : project.error;
        }
      }
      await this.persist(project).catch(() => undefined);
      if (aborted) this.hub.publish(project.id, 'cancelled', {});
      else this.hub.publish(project.id, 'error', { message: project.error });
      this.hub.publish(project.id, 'done', { projectId: project.id });
    } finally {
      this.controllers.delete(project.id);
      this.drafts.delete(project.id);
    }
  }

  /** One agent writes its own section; one retry if the answer is unusable. */
  private async runSection(
    project: CodeProject,
    plan: TeamPlan,
    section: TeamSection,
    branch: Branch,
    signal: AbortSignal,
  ): Promise<SectionPart | null> {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          branch.repairRound = attempt;
          this.record(branch, 'repair', 'Ответ без HTML блока — пишу блок заново', 'warn');
        }
        const raw = await this.streamBranch(
          project,
          branch,
          buildSectionMessages(project.brief, plan, section, branch.modelLabel),
          signal,
          `пишет блок «${section.title}»`,
        );
        const part = parseSectionPart(raw);
        if (!part) continue;
        await this.applyBundle(project, branch, {
          name: section.title,
          kind: 'static',
          entry: 'section.html',
          files: [
            makeBranchFile('section.html', part.html),
            makeBranchFile('section.css', part.css),
            makeBranchFile('section.js', part.js),
          ],
          notes: '',
        });
        branch.status = 'ready';
        branch.detail = `блок «${section.title}» готов`;
        this.record(branch, 'ready', `Блок «${section.title}» написан`, 'success');
        this.publishStatus(branch);
        this.hub.publish(project.id, 'branch.complete', { branch });
        return part;
      }
      throw new Error('Модель дважды вернула ответ без HTML блока');
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw error;
      branch.status = 'failed';
      branch.detail = 'ошибка';
      branch.error = error instanceof Error ? error.message : 'Неизвестная ошибка';
      this.record(branch, 'error', branch.error.slice(0, 280), 'error');
      this.publishStatus(branch);
      this.hub.publish(project.id, 'branch.complete', { branch });
      return null;
    }
  }

  private async runBranch(
    project: CodeProject,
    branch: Branch,
    reviewer: ModelPublic | null,
    controller: AbortController,
    instruction?: string,
  ): Promise<void> {
    branch.projectId = project.id;
    branch.status = 'writing';
    branch.detail = 'подключается к модели';
    this.publishStatus(branch);
    try {
      let generated = await this.driveAgent(project, branch, controller.signal, instruction ?? project.brief, 'пишет проект');
      let parsed = bundleFromAgent(generated);
      const parseProblems: string[] = [];
      if (!parsed.ok) {
        parseProblems.push(`невалидный формат бандла: ${parsed.error}`);
        this.record(branch, 'parse', `Формат нарушен: ${parsed.error}`, 'error');
      }

      if (!parsed.ok && branch.repairRound < 1) {
        branch.repairRound = 1;
        branch.status = 'repairing';
        branch.detail = 'исправляет формат ответа';
        this.publishStatus(branch);
        this.record(branch, 'repair', 'Агент пробует ещё раз после ошибки формата', 'warn');
        generated = await this.driveAgent(
          project,
          branch,
          controller.signal,
          `Задача:\n${project.brief}\n\nСейчас в проекте проблемы:\n${parseProblems.map((item) => `- ${item}`).join('\n')}\n\nПочини так, как считаешь нужным.`,
          'исправляет ответ',
        );
        parsed = bundleFromAgent(generated);
      }
      if (!parsed.ok) throw new Error(parsed.error);

      await this.applyBundle(project, branch, parsed.bundle);
      let validation = await this.validate(project, branch, controller.signal);
      branch.validation = validation;
      branch.score = scoreBranch(branch);
      let review = await this.reviewBranch(project, branch, reviewer, controller.signal);
      branch.review = review;

      const needsRepair =
        branch.repairRound < 1 &&
        (!validation.ok || (review.bugs.length > 0 && review.score < 82));
      if (needsRepair) {
        branch.repairRound = 1;
        branch.status = 'repairing';
        branch.detail = 'исправляет баги после ревью';
        this.publishStatus(branch);
        const problems = [
          ...validation.errors,
          ...review.bugs,
          ...(validation.warnings.length ? validation.warnings.slice(0, 2) : []),
        ];
        this.record(
          branch,
          'repair',
          problems.length ? `Доработка: ${problems[0]?.slice(0, 120)}` : 'Доработка после ревью',
          'warn',
        );
        generated = await this.driveAgent(
          project,
          branch,
          controller.signal,
          `Задача:\n${project.brief}\n\nПосле проверки осталось:\n${problems.map((item) => `- ${item}`).join('\n')}\n\nПочини проект так, как считаешь нужным.`,
          'исправляет баги',
        );
        const reparsed = bundleFromAgent(generated);
        if (!reparsed.ok) throw new Error(`Повторная генерация не прошла парсинг: ${reparsed.error}`);
        await this.applyBundle(project, branch, reparsed.bundle);
        validation = await this.validate(project, branch, controller.signal);
        branch.validation = validation;
        review = await this.reviewBranch(project, branch, reviewer, controller.signal);
        branch.review = review;
      }

      branch.score = scoreBranch(branch);
      branch.status = 'ready';
      branch.detail = validation.ok
        ? `готово · score ${branch.score} · ${branch.files.length} файлов`
        : `готово с ошибками · ${validation.errors.length} проблем`;
      this.record(
        branch,
        'ready',
        validation.ok ? `Ветка прошла проверку (score ${branch.score})` : `Остались проблемы: ${validation.errors[0] ?? 'см. диагностику'}`,
        validation.ok ? 'success' : 'warn',
      );
      branch.updatedAt = now();
      this.publishStatus(branch);
      this.hub.publish(project.id, 'branch.complete', { branch });
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        branch.status = 'failed';
        branch.detail = 'остановлено';
        branch.error = 'Остановлено пользователем';
      } else {
        branch.status = 'failed';
        branch.detail = 'ошибка';
        branch.error =
          error instanceof AllModelsFailedError
            ? error.message
            : error instanceof Error
              ? error.message
              : 'Неизвестная ошибка';
        this.record(branch, 'error', branch.error.slice(0, 280), 'error');
      }
      branch.updatedAt = now();
      this.publishStatus(branch);
      this.hub.publish(project.id, 'branch.complete', { branch });
      this.record(branch, 'failed', branch.detail, 'error');
    }
  }

  /**
   * One autonomous pass: the model plans, calls tools and writes files.
   * Text that looks like the old JSON bundle is still tracked for the live preview.
   */
  private async driveAgent(
    project: CodeProject,
    branch: Branch,
    signal: AbortSignal,
    instruction: string,
    label: string,
  ): Promise<{ text: string; files: Map<string, string>; touched: boolean; outputTokens: number; inputTokens: number }> {
    const profile = await this.profiles.findById(project.userId);
    const prefs = normalizeAgent(profile?.agent);
    const files = new Map(branch.files.map((file) => [file.path, file.content]));
    const projectTools = {
      projectId: project.id,
      branchId: branch.id,
      workspace: this.workspace,
      files,
      touched: false,
    };
    const tracker = new BundleStreamTracker();
    let text = '';
    let outputTokens = 0;
    let inputTokens = 0;
    let lastPublish = 0;
    const sent = new Map<string, number>();
    const publishLive = () => {
      const live = tracker.liveFiles();
      branch.liveFiles = live;
      this.setDraft(project.id, branch.id, live);
      for (const file of live) {
        const previous = sent.get(file.path) ?? 0;
        const offset = file.content.length >= previous ? previous : 0;
        this.hub.publish(project.id, 'branch.live', {
          branchId: branch.id,
          path: file.path,
          offset,
          text: file.content.slice(offset),
          complete: file.complete,
          activeFile: branch.activeFile,
          activeLine: branch.activeLine,
        });
        sent.set(file.path, file.content.length);
      }
    };
    branch.status = branch.status === 'repairing' ? 'repairing' : 'writing';
    branch.detail = label;
    this.publishStatus(branch);
    this.record(branch, 'write', `Начала ${label}`, 'info');
    const names = [...files.keys()];
    const userText = names.length ? `${instruction}\n\nУже есть файлы: ${names.join(', ')}.` : instruction;

    for await (const event of runAgentLoop({
      router: this.router,
      messages: [
        { role: 'system', content: CODE_AGENT_SYSTEM },
        { role: 'user', content: userText },
      ],
      tools: toolsFor('code', prefs.tools),
      context: {
        userId: project.userId,
        signal,
        notes: this.notes,
        limiter: this.toolLimiter,
        project: projectTools,
      },
      signal,
      maxSteps: prefs.maxSteps,
      timeBudgetMs: config.agent.codeTimeBudgetMs,
      temperature: 0.4,
      maxTokens: 8_192,
      purpose: 'code',
      preferredModelId: branch.modelId,
      requireTools: true,
    })) {
      if (event.type === 'route') {
        branch.modelId = event.model.id;
        branch.modelLabel = event.model.label;
        branch.modelColor = event.model.color;
        this.record(branch, event.attempt > 0 ? 'fallback' : 'connect', `${event.model.label} ведёт ветку`, event.attempt > 0 ? 'warn' : 'info');
        this.publishStatus(branch);
      } else if (event.type === 'warning') {
        this.record(branch, 'quota', `${event.modelLabel}: ${event.message.slice(0, 160)}`, 'warn');
      } else if (event.type === 'reset') {
        text = '';
        tracker.reset();
        this.hub.publish(project.id, 'branch.live.reset', { branchId: branch.id });
      } else if (event.type === 'delta') {
        text += event.content;
        const snapshot = tracker.append(event.content);
        branch.tokens = snapshot.tokens;
        branch.activeFile = snapshot.file;
        branch.activeLine = snapshot.line;
        branch.detail = snapshot.file ? `пишет ${snapshot.file}` : label;
        if (Date.now() - lastPublish > 280) {
          lastPublish = Date.now();
          this.publishStatus(branch);
          publishLive();
        }
      } else if (event.type === 'tool_start') {
        branch.detail = event.summary;
        this.record(branch, 'tool', event.summary, 'info');
        this.publishStatus(branch);
      } else if (event.type === 'tool_end') {
        this.record(branch, 'tool', event.ok ? event.summary : `${event.summary}: не вышло`, event.ok ? 'success' : 'warn');
        if (event.file) {
          branch.activeFile = event.file.path;
          this.hub.publish(project.id, 'branch.live', {
            branchId: branch.id,
            path: event.file.path,
            offset: 0,
            text: event.file.content,
            complete: true,
            activeFile: event.file.path,
            activeLine: 1,
          });
        }
      } else if (event.type === 'done') {
        text = event.text || text;
        outputTokens += event.usage.outputTokens;
        inputTokens += event.usage.inputTokens;
        publishLive();
      }
    }
    branch.usage.outputTokens += outputTokens;
    branch.usage.inputTokens += inputTokens;
    if (!text.trim() && !projectTools.touched && files.size === 0) throw new Error('Модель вернула пустой ответ');
    return { text, files, touched: projectTools.touched, outputTokens, inputTokens };
  }

  private async streamBranch(
    project: CodeProject,
    branch: Branch,
    messages: ReturnType<typeof buildGenerationMessages>,
    signal: AbortSignal,
    label: string,
  ): Promise<string> {
    let raw = '';
    const tracker = new BundleStreamTracker();
    let lastFile: string | null = null;
    let lastPublish = 0;
    let lastLive = 0;
    // Characters of each file already sent to clients; only the new tail is published.
    const sent = new Map<string, { length: number; complete: boolean }>();
    const publishLive = () => {
      const files = tracker.liveFiles();
      branch.liveFiles = files;
      this.setDraft(project.id, branch.id, files);
      for (const file of files) {
        const previous = sent.get(file.path) ?? { length: 0, complete: false };
        if (file.content.length === previous.length && file.complete === previous.complete) continue;
        const offset = file.content.length >= previous.length ? previous.length : 0;
        this.hub.publish(project.id, 'branch.live', {
          branchId: branch.id,
          path: file.path,
          offset,
          text: file.content.slice(offset),
          complete: file.complete,
          activeFile: branch.activeFile,
          activeLine: branch.activeLine,
        });
        sent.set(file.path, { length: file.content.length, complete: file.complete });
      }
    };
    const resetLive = () => {
      sent.clear();
      branch.liveFiles = [];
      this.setDraft(project.id, branch.id, []);
      this.hub.publish(project.id, 'branch.live.reset', { branchId: branch.id });
    };
    resetLive();
    branch.status = 'writing';
    branch.detail = label;
    this.publishStatus(branch);
    this.record(branch, 'write', `Начала ${label}`, 'info');

    for await (const event of this.router.stream({
      messages,
      purpose: 'code',
      task: 'code',
      preferredModelId: branch.modelId,
      signal,
      maxTokens: 8_192,
      temperature: 0.42,
      maxAttempts: 3,
    })) {
      if (event.type === 'route') {
        branch.modelId = event.model.id;
        branch.modelLabel = event.model.label;
        branch.modelColor = event.model.color;
        if (event.attempt > 0) {
          this.record(branch, 'fallback', `Подключена ${event.model.label} после сбоя предыдущей модели`, 'warn');
        } else {
          this.record(branch, 'connect', `${event.model.label} пишет ветку`, 'info');
        }
        this.publishStatus(branch);
      } else if (event.type === 'warning') {
        this.record(branch, 'quota', `${event.modelLabel}: ${event.message.slice(0, 160)}`, 'warn');
        branch.detail = 'переключается на резервную модель';
        this.publishStatus(branch);
      } else if (event.type === 'reset') {
        raw = '';
        tracker.reset();
        resetLive();
        branch.tokens = 0;
        branch.activeFile = null;
        branch.activeLine = null;
        this.record(branch, 'reset', 'Перегенерация ветки с чистого листа', 'warn');
      } else if (event.type === 'delta' && event.content) {
        raw += event.content;
        const snapshot = tracker.append(event.content);
        branch.tokens = snapshot.tokens;
        branch.activeFile = snapshot.file;
        branch.activeLine = snapshot.line;
        branch.detail = snapshot.file ? `пишет ${snapshot.file} · строка ${snapshot.line}` : 'формирует структуру проекта';
        if (snapshot.file && snapshot.file !== lastFile) {
          lastFile = snapshot.file;
          this.record(branch, 'file', `Начала файл ${snapshot.file}`, 'info');
        }
        const timestamp = Date.now();
        if (timestamp - lastPublish > 280) {
          lastPublish = timestamp;
          this.publishStatus(branch);
        }
        if (timestamp - lastLive > 180) {
          lastLive = timestamp;
          publishLive();
        }
      } else if (event.type === 'usage') {
        branch.usage.outputTokens = Math.max(branch.usage.outputTokens, event.outputTokens ?? 0);
        branch.usage.inputTokens = Math.max(branch.usage.inputTokens, event.inputTokens ?? 0);
      } else if (event.type === 'done') {
        branch.usage = event.usage;
        branch.modelId = event.modelId;
        branch.modelLabel = event.modelLabel;
        branch.modelColor = event.modelColor;
        branch.tokens = Math.max(branch.tokens, event.usage.outputTokens || branch.tokens);
        publishLive();
        branch.detail = 'бандл получен, применяю файлы';
        this.record(branch, 'received', `Ответ завершён · ${event.usage.outputTokens} токенов`, 'success');
        this.publishStatus(branch);
      }
    }
    if (!raw.trim()) throw new Error('Модель вернула пустой ответ');
    return raw;
  }

  private async applyBundle(project: CodeProject, branch: Branch, bundle: GeneratedBundle): Promise<void> {
    branch.files = bundle.files;
    branch.entry = bundle.entry;
    branch.kind = bundle.kind;
    branch.activeFile = null;
    branch.activeLine = null;
    // Final files replace the streamed drafts.
    delete branch.liveFiles;
    this.setDraft(project.id, branch.id, null);
    await this.workspace.writeBundle(project.id, branch.id, bundle.files);
    this.hub.publish(project.id, 'files', {
      branchId: branch.id,
      files: bundle.files.map((file) => ({
        path: file.path,
        additions: file.additions,
        deletions: file.deletions,
      })),
      entry: bundle.entry,
      kind: bundle.kind,
    });
    for (const file of bundle.files) {
      this.record(branch, 'diff', `${file.path} +${file.additions}`, 'neutral');
    }
    branch.detail = `${bundle.files.length} файлов записаны в ветку`;
    this.publishStatus(branch);
  }

  private async validate(
    project: CodeProject,
    branch: Branch,
    signal: AbortSignal,
  ): Promise<ValidationResult> {
    branch.status = 'validating';
    branch.detail = 'проверяет синтаксис и ассеты';
    this.publishStatus(branch);
    const validation = await validateSyntax(
      { kind: branch.kind, entry: branch.entry, files: branch.files },
      this.workspace.branchDir(project.id, branch.id),
    );
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    if (branch.kind === 'node' && !this.sandbox.enabled) {
      // Honest skip: no runtime claim is made and the branch is not penalised.
      this.record(branch, 'runtime', 'Runtime-проверка пропущена: серверная песочница отключена на этом деплое', 'warn');
    } else if (branch.kind === 'node') {
      branch.detail = 'поднимает сервер в изолированной песочнице';
      this.publishStatus(branch);
      const smoke = await this.sandbox.smokeTest(project.id, { ...branch, kind: branch.kind, entry: branch.entry });
      validation.checks.push({ name: 'runtime', ok: smoke.ok, detail: smoke.detail });
      this.record(
        branch,
        'runtime',
        smoke.ok ? `Sandbox: ${smoke.detail}` : `Sandbox не поднялся: ${smoke.detail}`,
        smoke.ok ? 'success' : 'error',
      );
      if (!smoke.ok) {
        validation.ok = false;
        validation.errors.push(`Runtime: ${smoke.detail}`);
      }
    }
    branch.validation = validation;
    this.hub.publish(project.id, 'validation', { branchId: branch.id, validation });
    this.record(
      branch,
      'validation',
      validation.ok
        ? `Проверки пройдены (${validation.checks.length})`
        : `Найдены проблемы: ${validation.errors.slice(0, 2).join('; ')}`,
      validation.ok ? 'success' : 'warn',
    );
    return validation;
  }

  private async reviewBranch(
    project: CodeProject,
    branch: Branch,
    reviewer: ModelPublic | null,
    signal: AbortSignal,
  ): Promise<ReviewResult> {
    branch.status = 'reviewing';
    branch.detail = reviewer ? `ревью: ${reviewer.label}` : 'ревью недоступно';
    this.publishStatus(branch);
    if (!reviewer) {
      return {
        score: 55,
        summary: 'Отдельная модель-ревьюер не была доступна; ветка оценена только статическими проверками.',
        bugs: [],
        suggestions: [],
        reviewerModel: 'n/a',
      };
    }
    try {
      const result = await this.router.complete({
        messages: buildReviewMessages(project.brief, branch),
        purpose: 'review',
        task: 'reasoning',
        preferredModelId: reviewer.id,
        signal,
        maxTokens: 2_000,
        temperature: 0.1,
        maxAttempts: 2,
      });
      const parsed = extractJsonValue(result.text) as
        | { score?: unknown; summary?: unknown; bugs?: unknown; suggestions?: unknown }
        | null;
      if (!parsed) throw new Error('ревьюер вернул не-JSON');
      const bugs = Array.isArray(parsed.bugs)
        ? parsed.bugs.filter((bug): bug is string => typeof bug === 'string').slice(0, 8)
        : [];
      const suggestions = Array.isArray(parsed.suggestions)
        ? parsed.suggestions.filter((item): item is string => typeof item === 'string').slice(0, 8)
        : [];
      const scoreValue = typeof parsed.score === 'number' ? parsed.score : Number(parsed.score);
      const review: ReviewResult = {
        score: Number.isFinite(scoreValue) ? Math.max(0, Math.min(100, Math.round(scoreValue))) : 60,
        summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 600) : 'Ревью получено',
        bugs,
        suggestions,
        reviewerModel: result.model.label,
        raw: result.text.slice(0, 4_000),
      };
      this.hub.publish(project.id, 'review', { branchId: branch.id, review });
      this.record(
        branch,
        'review',
        `Ревью ${review.score}/100 · ${bugs.length ? `${bugs.length} баг(ов)` : 'багов не найдено'}`,
        bugs.length ? 'warn' : 'success',
      );
      return review;
    } catch (error) {
      if (signal.aborted) throw error;
      const review: ReviewResult = {
        score: 55,
        summary: `Ревьюер недоступен: ${error instanceof Error ? error.message.slice(0, 180) : 'ошибка'}`,
        bugs: [],
        suggestions: [],
        reviewerModel: reviewer.label,
      };
      this.record(branch, 'review', review.summary, 'warn');
      this.hub.publish(project.id, 'review', { branchId: branch.id, review });
      return review;
    }
  }
}
