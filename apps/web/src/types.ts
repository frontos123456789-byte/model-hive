export type ProviderId = 'openrouter' | 'groq' | 'cerebras' | 'google' | 'mock';
export type TaskKind = 'code' | 'chat' | 'reasoning' | 'long_context' | 'translation';
export type Theme = 'dark' | 'light' | 'system';

export interface Persona {
  id: string;
  name: string;
  prompt: string;
  createdAt: string;
}

export type ModelPreference = 'auto' | 'fast' | 'smart' | 'code';

export interface AgentPreferences {
  tools: Record<string, boolean>;
  maxSteps: number;
}

export interface ChatRouting {
  mode: ModelPreference | 'model';
  modelId: string | null;
  temperature: number;
  personaId: string | null;
  agent?: boolean;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  stylePrompt: string;
  theme: Theme;
  agent?: AgentPreferences;
  personas: Persona[];
  mcp: McpBinding[];
  createdAt: string;
}

export interface McpBinding {
  connectorId: string;
  enabled: boolean;
  connectedAt: string;
  config?: Record<string, string>;
}

export interface AuthConfig {
  googleConfigured: boolean;
  devAuth: boolean;
  mockProvider: boolean;
  appName: string;
}

export interface ModelPublic {
  id: string;
  label: string;
  provider: ProviderId;
  upstreamModel: string;
  description: string;
  contextWindow: number;
  maxOutput: number;
  tags: TaskKind[];
  scores: Record<TaskKind, number>;
  speed: number;
  color: string;
  free: boolean;
  tools?: boolean;
  demo?: boolean;
  providerConfigured: boolean;
  quota: {
    minuteUsed: number;
    minuteLimit: number;
    minuteResetsAt: string;
    dayUsed: number;
    dayLimit: number;
    dayResetsAt: string;
  };
  health: 'ready' | 'cooling' | 'limited' | 'unconfigured' | 'disabled';
  cooldownUntil: string | null;
  lastError: string | null;
  lastUsedAt: string | null;
}

export interface AgentStepView {
  id: string;
  name: string;
  summary: string;
  ok?: boolean;
  preview?: string;
  href?: string;
}

export interface AgentSource {
  title: string;
  url: string;
}

export interface MessageRoute {
  task: TaskKind;
  confidence: number;
  modelId: string;
  switches: number;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  modelId?: string;
  modelLabel?: string;
  stopped?: boolean;
  error?: string;
  route?: MessageRoute;
  agent?: { steps: AgentStepView[]; sources: AgentSource[] };
  orchestra?: {
    reason: string;
    steps: PlanStepView[];
    critic?: { ok: boolean; summary: string; modelLabel: string };
    artifacts?: ArtifactView[];
  };
}

export interface ChatSession {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  pinned?: boolean;
  routing?: ChatRouting;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastSnippet: string;
  pinned?: boolean;
}

export type BranchStatus =
  | 'queued'
  | 'writing'
  | 'validating'
  | 'reviewing'
  | 'repairing'
  | 'ready'
  | 'failed'
  | 'selected';

export interface ModelActivity {
  id: string;
  at: string;
  phase: string;
  text: string;
  file?: string;
  line?: number;
  tone?: 'neutral' | 'success' | 'warn' | 'error' | 'info';
}

export interface BranchFile {
  path: string;
  content: string;
  additions: number;
  deletions: number;
}

export interface ReviewResult {
  score: number;
  summary: string;
  bugs: string[];
  suggestions: string[];
  reviewerModel: string;
  raw?: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  checks: { name: string; ok: boolean; detail: string }[];
}

export interface Branch {
  id: string;
  projectId: string;
  modelId: string;
  modelLabel: string;
  modelColor: string;
  status: BranchStatus;
  detail: string;
  files: BranchFile[];
  entry: string;
  kind: 'static' | 'node';
  score: number;
  review: ReviewResult | null;
  validation: ValidationResult | null;
  usage: { outputTokens: number; inputTokens: number };
  tokens: number;
  activeFile: string | null;
  activeLine: number | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
  repairRound: number;
  activity: ModelActivity[];
  previewPath?: string | null;
  /** Files decoded from the model's token stream while it is still writing. */
  liveFiles?: LiveFile[];
}

export interface TeamSection {
  id: string;
  title: string;
  task: string;
  agentBranchId: string;
}

export interface TeamPlan {
  name: string;
  lang: 'ru' | 'en';
  font: 'sans' | 'serif' | 'mono';
  palette: Record<string, string>;
  sections: TeamSection[];
  planner: string;
  baseCss?: string;
}

export type CrewRole = 'copy' | 'design' | 'code' | 'helper';

export interface CrewMessage {
  id: string;
  from: string;
  author: string;
  color: string;
  text: string;
  at: string;
}

export interface CrewContract {
  name: string;
  lang: 'ru' | 'en';
  sections: { id: string; title: string; content: string }[];
  classes: { name: string; purpose: string }[];
  interactions: { id: string; behavior: string }[];
  planner: string;
}

export interface CrewImage {
  key: string;
  alt: string;
  dataUri: string;
  title: string;
  author: string;
  license: string;
  source: string;
}

export interface CrewState {
  stage: 'lobby' | 'contract' | 'canvas' | 'merge' | 'done';
  chat: CrewMessage[];
  roles: Record<string, CrewRole>;
  contract: CrewContract | null;
  images: CrewImage[];
  baseCss: string;
}

export interface LiveFile {
  path: string;
  content: string;
  complete: boolean;
}

export interface SandboxState {
  status: 'idle' | 'running' | 'failed';
  mode?: 'docker' | 'process';
  url?: string;
  port?: number;
  logs?: string[];
  error?: string;
}

export interface CodeProject {
  id: string;
  title: string;
  brief: string;
  /** "crew": roles on one page (default); "team": sections; "arena": older competing branches. */
  mode?: 'crew' | 'team' | 'arena';
  crew?: CrewState | null;
  team?: TeamPlan | null;
  teamResultBranchId?: string | null;
  status: 'planning' | 'generating' | 'validating' | 'reviewing' | 'repairing' | 'done' | 'failed' | 'cancelled';
  phase: string;
  task: TaskKind;
  classificationConfidence: number;
  selectedBranchId: string | null;
  branches: Branch[];
  createdAt: string;
  updatedAt: string;
  totalOutputTokens: number;
  error: string | null;
  sandbox: SandboxState;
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

export interface CompareEntry {
  branchId: string;
  model: string;
  score: number;
  valid: boolean;
  review: number | null;
  files: number;
  tokens: number;
}

export interface SandboxCapabilities {
  mode: 'docker' | 'process' | null;
  docker: boolean;
  process: boolean;
  note: string;
}

export interface ModelsResponse {
  models: ModelPublic[];
  configuredCount: number;
  mockProvider: boolean;
  providers: Record<ProviderId, string>;
  taskLabels: Record<string, string>;
  sandbox: SandboxCapabilities;
  demoNote: string | null;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface Connector {
  id: string;
  name: string;
  description: string;
  category: 'local' | 'web' | 'service';
  transport: 'builtin' | 'streamable-http' | 'stdio';
  status: 'available' | 'planned';
  tools: McpTool[];
  note?: string;
  connected: boolean;
  connectedAt: string | null;
}

export interface ConnectorsResponse {
  connectors: Connector[];
  note: string;
}

export interface StreamRouteModel {
  id: string;
  label: string;
  provider: ProviderId;
  color: string;
  demo?: boolean;
  contextWindow: number;
}

export interface PlanStepView {
  id: string;
  title: string;
  kind: string;
  status: string;
  modelLabel?: string;
  modelColor?: string;
}

export interface WorkerView {
  stepId: string;
  title: string;
  modelLabel: string;
  modelColor: string;
  preview: string;
  status: 'active' | 'done' | 'failed';
  tools: AgentStepView[];
}

export interface ArtifactView {
  id: string;
  title: string;
  language: string;
  content: string;
}

export interface OrchestraViewData {
  reason: string;
  steps: PlanStepView[];
  workers: WorkerView[];
  critic?: { ok: boolean; summary: string; modelLabel: string };
  artifacts: ArtifactView[];
}

export interface ChatStreamState {
  role: 'assistant';
  content: string;
  model: StreamRouteModel | null;
  task: TaskKind | null;
  confidence: number | null;
  warnings: { modelLabel: string; message: string; status: number }[];
  steps: AgentStepView[];
  sources: AgentSource[];
  plan: PlanStepView[];
  planReason: string;
  workers: WorkerView[];
  artifacts: ArtifactView[];
  critic?: { ok: boolean; summary: string; modelLabel: string };
  usage?: { inputTokens?: number; outputTokens?: number };
  error?: string;
  stopped?: boolean;
  done?: boolean;
}
