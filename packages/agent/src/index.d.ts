/**
 * @twin/web-sdk/agent — 场景 AI 助手（大模型 function calling 驱动 Twin viewer API）。
 * 大模型由平台网关代理（Key 只在平台），每轮对话自动记录到平台 agent_turns，用户评价通过 feedback() 提交。
 */

export type AgentMode = 'llm' | 'local';
export type AgentOutcome = 'completed' | 'truncated' | 'error' | 'cancelled';
export type AgentRating = 'satisfied' | 'partial' | 'unsatisfied';
export type AgentReason = 'not_executed' | 'wrong_result' | 'misunderstood' | 'incomplete' | 'slow' | 'other';

export interface AgentStep {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: any;
  /** Execution time in milliseconds. */
  ms?: number;
  /** Real SDK public API calls made by the executor during this step, in completion order. */
  sdkCalls?: Array<{ api: string; args: unknown; ok: boolean; ms: number; depth: number; result?: unknown; error?: string }>;
}

export interface AgentAnswer {
  /** Id of this turn on the platform; pass it to feedback(). */
  turnId: string;
  reply: string;
  steps: AgentStep[];
  mode: AgentMode;
  outcome: AgentOutcome;
  /** False when the platform could not be reached; feedback() is then unavailable for this turn. */
  recorded: boolean;
  error?: boolean;
}

export interface AgentFeedback {
  /** null withdraws an earlier rating. */
  rating: AgentRating | null;
  reasons?: AgentReason[];
  comment?: string;
}

export interface AgentTransport {
  startSession(): Promise<{ sessionId: string; llm: { ready: boolean; model: string | null } }>;
  chat(body: { sessionId: string; turnId: string; messages: unknown[]; tools?: unknown[] }, signal?: AbortSignal): Promise<{ message: any; usage?: { promptTokens: number; completionTokens: number } }>;
  recordTurn(body: Record<string, unknown>): Promise<unknown>;
  feedback(turnId: string, body: AgentFeedback): Promise<unknown>;
}

export interface AgentToolContext {
  lastIds: string[];
  highlighted: Set<string>;
  outlined: Set<string>;
  hidden: Set<string>;
  moving: Set<string>;
  pathMotions: Map<string, string>;
  objects: Map<string, { kind: string; label: string; points?: number[][]; closed?: boolean; at: number }>;
  [key: string]: unknown;
}

export declare class SceneAgent {
  constructor(options?: { transport?: AgentTransport | null; maxRounds?: number; persona?: string });
  readonly ctx: AgentToolContext;
  mode: AgentMode | null;
  model: string | null;
  sessionId: string | null;
  detectMode(): Promise<AgentMode>;
  ask(text: string, options?: { onStep?: (step: AgentStep) => void; signal?: AbortSignal }): Promise<AgentAnswer>;
  feedback(turnId: string, feedback: AgentFeedback): Promise<unknown>;
  /** New conversation: clears context/history; the next question opens a new platform session. */
  reset(): void;
  resetMode(): void;
}

export interface SceneAgentHandle extends SceneAgent {
  /** Rebuild the device catalog after business code changed the scene (done automatically on app.updated). */
  invalidateCatalog(): void;
  dispose(): void;
}

export interface CreateSceneAgentOptions {
  /** Result of createTwinApp(); supplies the viewer, the delivery client and scene update events. */
  app?: { viewer: unknown; client: { request(path: string, options?: unknown): Promise<unknown> }; scene?: { revision: string }; customApi?: unknown; events?: { on(name: string, fn: (...args: any[]) => void): () => void } };
  viewer?: unknown;
  client?: { request(path: string, options?: unknown): Promise<unknown> };
  getViewer?: () => unknown;
  /** Case-specific functions (app.customApi) exposed to the agent as `case_*` tools; defaults to app.customApi. Pass a getter to follow revision changes. */
  customApi?: unknown | (() => unknown);
  /** Explicit transport; null = local rules only, nothing recorded. */
  transport?: AgentTransport | null;
  /** Free text stored with the session (e.g. "dengta-bigscreen@1.3"). */
  clientName?: string;
  /** Max LLM rounds per question (default 12). */
  maxRounds?: number;
  /** Assistant name used in the system prompt for self-introduction (e.g. "AI小新"). */
  persona?: string;
}

export declare function createSceneAgent(options?: CreateSceneAgentOptions): SceneAgentHandle;
export declare function createPlatformTransport(client: { request(path: string, options?: unknown): Promise<unknown> }, options?: { sdkVersion?: string; clientName?: string; sceneRevision?: string | (() => string) }): AgentTransport;
export declare function executeTool(name: string, args: Record<string, unknown>, ctx: AgentToolContext): Promise<{ ok: boolean; result: any }>;
export declare function createToolContext(): AgentToolContext;
export declare function describeObjects(ctx: AgentToolContext): Array<{ id: string; kind: string; label: string; points?: number; closed?: boolean; movingEntity?: string }>;
export declare function describeStep(step: AgentStep): string;
export declare function invalidateCatalog(): void;
export declare function getCatalog(): any;
export declare function getSceneSummary(): any;
export declare function uuid(): string;
export declare function runAgentScenarios(agent: SceneAgent, ids?: number[]): Promise<Array<{ id: number; pass: boolean; ms: number; q: string; reply: string; steps: string[]; err: string }>>;
export declare const SCENARIOS: Array<{ id: number; q: string; keep?: boolean }>;
export declare const TOOL_DEFINITIONS: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
export declare const OPENAI_TOOLS: Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }>;
/** Generic tools plus `case_*` tools generated from the bound case's customApi. */
export declare function getOpenAITools(): Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }>;
export declare function customToolDefinitions(): Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
export declare const STEP_LABELS: Record<string, string>;
export declare const RATING_OPTIONS: Array<{ value: AgentRating; label: string }>;
export declare const REASON_OPTIONS: Array<{ value: AgentReason; label: string }>;
export declare const AGENT_TAG: string;
export declare const AGENT_VERSION: string;
