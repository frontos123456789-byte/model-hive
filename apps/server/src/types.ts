export type ProviderId = 'openrouter' | 'groq' | 'cerebras' | 'google' | 'mock';
export type TaskKind = 'code' | 'chat' | 'reasoning' | 'long_context' | 'translation';

export interface ModelLimits {
  /** Requests per rolling one-minute window. */
  rpm: number;
  /** Requests per UTC day. */
  rpd: number;
}

export interface ModelDefinition {
  id: string;
  label: string;
  provider: ProviderId;
  upstreamModel: string;
  description: string;
  contextWindow: number;
  maxOutput: number;
  tags: TaskKind[];
  /** 0..100 quality estimate per task, used by the router. */
  scores: Record<TaskKind, number>;
  speed: number;
  limits: ModelLimits;
  color: string;
  free: boolean;
  /** The provider accepts OpenAI-style function calls for this model. */
  tools: boolean;
  demo?: boolean;
}

export interface ModelPublic extends ModelDefinition {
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
  stats?: { successes: number; failures: number; latencyEmaMs: number | null };
}

export interface AgentSource {
  title: string;
  url: string;
}

export interface AgentStepRecord {
  id: string;
  name: string;
  summary: string;
  ok: boolean;
  preview?: string;
  href?: string;
}

export interface AgentTrace {
  steps: AgentStepRecord[];
  sources: AgentSource[];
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
  agent?: AgentTrace;
  orchestra?: {
    reason: string;
    steps: Array<{ id: string; title: string; kind: string; status: string; modelLabel?: string; modelColor?: string }>;
    critic?: { ok: boolean; summary: string; modelLabel: string };
    artifacts?: Array<{ id: string; title: string; language: string; content: string }>;
  };
}

export interface MessageRoute {
  task: TaskKind;
  confidence: number;
  modelId: string;
  switches: number;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export type ThemePreference = 'dark' | 'light' | 'system';

export interface Persona {
  id: string;
  name: string;
  prompt: string;
  createdAt: string;
}

/** How a chat picks a model. "model" uses modelId; the others bias the router. */
export type ModelPreference = 'auto' | 'fast' | 'smart' | 'code';

export interface AgentPreferences {
  /** Missing or true means the tool is on. */
  tools: Record<string, boolean>;
  maxSteps: number;
}

export interface ChatRouting {
  mode: ModelPreference | 'model';
  modelId: string | null;
  temperature: number;
  personaId: string | null;
  /** When true, the reply is an agent loop instead of a single completion. */
  agent?: boolean;
}

export interface ChatSession {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  pinned?: boolean;
  /** Soft-deleted chats stay restorable until this timestamp ages out. */
  deletedAt?: string | null;
  routing?: ChatRouting;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastSnippet: string;
  pinned: boolean;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  stylePrompt: string;
  theme: ThemePreference;
  agent: AgentPreferences;
  personas: Persona[];
  mcp: McpBinding[];
  /** Server-side record of signed-in devices; a cookie whose id is not here is rejected. */
  sessions?: UserSession[];
  createdAt: string;
  updatedAt: string;
}

export interface UserSession {
  id: string;
  expiresAt: number;
}

export interface McpBinding {
  connectorId: string;
  enabled: boolean;
  connectedAt: string;
  config?: Record<string, string>;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export interface BranchFile {
  path: string;
  content: string;
  additions: number;
  deletions: number;
}

export type BranchStatus = 'queued' | 'writing' | 'validating' | 'reviewing' | 'repairing' | 'ready' | 'failed' | 'selected';

export interface ModelActivity {
  id: string;
  at: string;
  phase: string;
  text: string;
  file?: string;
  line?: number;
  tone?: 'neutral' | 'success' | 'warn' | 'error' | 'info';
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
  /** Files decoded from the token stream while the model is still writing. */
  liveFiles?: { path: string; content: string; complete: boolean }[];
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

export interface TeamSection {
  id: string;
  title: string;
  task: string;
  /** Branch (agent) that owns this section. */
  agentBranchId: string;
}

export interface TeamPlan {
  name: string;
  lang: 'ru' | 'en';
  font: 'sans' | 'serif' | 'mono';
  palette: { bg: string; surface: string; text: string; muted: string; accent: string; accentText: string };
  sections: TeamSection[];
  /** Model that produced the plan, or "fallback". */
  planner: string;
  /** Shared stylesheet every section builds on (sent to clients for the live view). */
  baseCss?: string;
}

export type CrewRole = 'copy' | 'design' | 'code' | 'helper';

export interface CrewMessage {
  id: string;
  /** Agent branch id, or "director". */
  from: string;
  author: string;
  color: string;
  text: string;
  at: string;
}

export interface CrewContract {
  name: string;
  lang: 'ru' | 'en';
  font: 'sans' | 'serif' | 'mono';
  palette: { bg: string; surface: string; text: string; muted: string; accent: string; accentText: string };
  sections: { id: string; title: string; content: string }[];
  classes: { name: string; purpose: string }[];
  interactions: { id: string; behavior: string }[];
  images: { key: string; query: string; alt: string }[];
  planner: string;
}

export interface CrewImage {
  key: string;
  alt: string;
  query: string;
  dataUri: string;
  title: string;
  author: string;
  license: string;
  source: string;
}

export interface CrewState {
  stage: 'lobby' | 'contract' | 'canvas' | 'merge' | 'done';
  chat: CrewMessage[];
  /** Agent branch id -> role. */
  roles: Record<string, CrewRole>;
  contract: CrewContract | null;
  images: CrewImage[];
  baseCss: string;
}

export interface CodeProject {
  id: string;
  userId: string;
  title: string;
  brief: string;
  /** "crew": roles on one page (default); "team": sections; "arena": competing branches. */
  mode?: 'crew' | 'team' | 'arena';
  crew?: CrewState | null;
  team?: TeamPlan | null;
  /** Branch holding the merged team result. */
  teamResultBranchId?: string | null;
  status: 'planning' | 'generating' | 'validating' | 'reviewing' | 'repairing' | 'done' | 'failed' | 'cancelled';
  phase: string;
  task: TaskKind;
  classificationConfidence: number;
  selectedBranchId: string | null;
  branches: Branch[];
  events: StoredEvent[];
  createdAt: string;
  updatedAt: string;
  totalOutputTokens: number;
  error: string | null;
  sandbox: {
    status: 'idle' | 'running' | 'failed';
    url?: string;
    port?: number;
    error?: string;
    logs?: string[];
  };
}

export interface StoredEvent {
  id: number;
  type: string;
  data: unknown;
  at: string;
}

export interface RoutePlan {
  task: TaskKind;
  confidence: number;
  modelId: string;
  reason: string;
}

export interface ProviderStreamEvent {
  type: 'delta' | 'usage' | 'finish' | 'tool_delta';
  content?: string;
  reasoning?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  finishReason?: string;
  /** extra: provider data to echo back with the call (Gemini 3 thought signatures). */
  tool?: { index: number; id?: string; name?: string; arguments?: string; extra?: Record<string, unknown> };
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: string;
  /** Sent back unchanged as extra_content (Gemini 3 requires its thought_signature). */
  extra?: Record<string, unknown>;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: LlmToolCall[];
  toolCallId?: string;
}
