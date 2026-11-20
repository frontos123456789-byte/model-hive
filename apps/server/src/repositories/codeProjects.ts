import { join } from 'node:path';
import { JsonStore } from '../lib/jsonStore.js';
import type { CodeProject } from '../types.js';

interface CodeDocument {
  projects: CodeProject[];
}

export interface ProjectSummary {
  id: string;
  title: string;
  brief: string;
  status: CodeProject['status'];
  phase: string;
  selectedBranchId: string | null;
  models: string[];
  createdAt: string;
  updatedAt: string;
  totalOutputTokens: number;
}

export class CodeProjectRepository {
  private readonly store: JsonStore<CodeDocument>;

  constructor(dataDir: string) {
    this.store = new JsonStore(join(dataDir, 'code-projects.json'), () => ({ projects: [] }));
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async create(project: CodeProject): Promise<CodeProject> {
    await this.store.mutate((document) => {
      document.projects.push(project);
    });
    return project;
  }

  async get(userId: string, projectId: string): Promise<CodeProject | null> {
    const document = await this.store.read();
    const project = document.projects.find((entry) => entry.id === projectId && entry.userId === userId);
    return project ? structuredClone(project) : null;
  }

  async getUnsafe(projectId: string): Promise<CodeProject | null> {
    const document = await this.store.read();
    const project = document.projects.find((entry) => entry.id === projectId);
    return project ? structuredClone(project) : null;
  }

  async list(userId: string): Promise<ProjectSummary[]> {
    const document = await this.store.read();
    return document.projects
      .filter((project) => project.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((project) => ({
        id: project.id,
        title: project.title,
        brief: project.brief.slice(0, 180),
        status: project.status,
        phase: project.phase,
        selectedBranchId: project.selectedBranchId,
        models: project.branches.map((branch) => branch.modelLabel),
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        totalOutputTokens: project.totalOutputTokens,
      }));
  }

  async replace(project: CodeProject): Promise<void> {
    await this.store.mutate((document) => {
      const index = document.projects.findIndex((entry) => entry.id === project.id);
      if (index === -1) document.projects.push(structuredClone(project));
      else document.projects[index] = structuredClone(project);
    });
  }

  async mutateProject(
    userId: string,
    projectId: string,
    mutator: (project: CodeProject) => void,
  ): Promise<CodeProject | null> {
    let result: CodeProject | null = null;
    await this.store.mutate((document) => {
      const project = document.projects.find((entry) => entry.id === projectId && entry.userId === userId);
      if (!project) return;
      mutator(project);
      project.updatedAt = new Date().toISOString();
      result = project;
    });
    return result ? structuredClone(result) : null;
  }

  async delete(userId: string, projectId: string): Promise<boolean> {
    let removed = false;
    await this.store.mutate((document) => {
      const before = document.projects.length;
      document.projects = document.projects.filter((project) => !(project.id === projectId && project.userId === userId));
      removed = document.projects.length < before;
    });
    return removed;
  }
}
