import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { TwinError, parseWith, z } from '@twin/contracts';
import type { DeliveryClaims } from './delivery.js';

/**
 * Scene AI agent backend: OpenAI-compatible LLM gateway for delivery consumers plus the agent_* tables in
 * platform.sqlite (sessions, turns with user feedback / admin review, raw LLM calls, gateway config) for analysis.
 * Tools run in the browser (@twin/web-sdk/agent); the platform only proxies the model and records what happened.
 */

export const AGENT_RATINGS = ['satisfied', 'partial', 'unsatisfied'] as const;
export const AGENT_REASONS = ['not_executed', 'wrong_result', 'misunderstood', 'incomplete', 'slow', 'other'] as const;
export const AGENT_REVIEWS = ['achieved', 'partial', 'failed'] as const;
export const AGENT_OUTCOMES = ['completed', 'truncated', 'error', 'cancelled'] as const;
export const AGENT_MODES = ['llm', 'local'] as const;
/** scene: delivery-side scene assistant; codegen: API debug-console code writing assistant (editor). */
export const AGENT_KINDS = ['scene', 'codegen'] as const;
const CODEGEN_EVENTS = ['accept', 'discard', 'run', 'edit'] as const;

const MAX_TEXT = 8000;
const MAX_STEP_JSON = 4000;
const CHAT_LIMIT_PER_MINUTE = 120;
const DEFAULT_TIMEOUT_MS = 60000;

const UuidSchema = z.string().uuid();
/** auto: send 'none' only with function tools (some models reject tools + reasoning on /chat/completions); omit: never send. */
const REASONING_EFFORTS = ['auto', 'omit', 'none', 'minimal', 'low', 'medium', 'high'] as const;
const ReasoningEffortSchema = z.enum(REASONING_EFFORTS);
function reasoningEffortFor(setting: z.infer<typeof ReasoningEffortSchema>, hasTools: boolean): { reasoning_effort?: string } {
  if (setting === 'omit') return {};
  if (setting === 'auto') return hasTools ? { reasoning_effort: 'none' } : {};
  return { reasoning_effort: setting };
}
const LlmConfigSchema = z.object({
  baseUrl: z.string().max(500).default(''),
  model: z.string().max(200).default(''),
  apiKey: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  temperature: z.number().min(0).max(2).default(0.1),
  reasoningEffort: ReasoningEffortSchema.default('auto'),
}).strict();
type LlmConfig = z.infer<typeof LlmConfigSchema>;

const SessionInputSchema = z.object({
  sdkVersion: z.string().max(40).optional(),
  sceneRevision: z.string().max(120).optional(),
  client: z.string().max(200).optional(),
}).strict();
const ChatInputSchema = z.object({
  sessionId: UuidSchema,
  turnId: UuidSchema,
  messages: z.array(z.record(z.unknown())).min(1).max(200),
  tools: z.array(z.record(z.unknown())).max(100).optional(),
}).strict();
const SdkCallSchema = z.object({
  api: z.string().max(120),
  args: z.unknown().optional(),
  ok: z.boolean(),
  ms: z.number().nonnegative().optional(),
  depth: z.number().int().min(0).max(50).optional(),
  result: z.unknown().optional(),
  error: z.string().max(1000).optional(),
}).strict();
const StepSchema = z.object({
  name: z.string().max(80),
  args: z.unknown().optional(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  ms: z.number().nonnegative().optional(),
  sdkCalls: z.array(SdkCallSchema).max(200).optional(),
}).passthrough();
const TurnInputSchema = z.object({
  sessionId: UuidSchema,
  turnId: UuidSchema,
  question: z.string().min(1).max(MAX_TEXT),
  reply: z.string().max(MAX_TEXT),
  mode: z.enum(AGENT_MODES),
  outcome: z.enum(AGENT_OUTCOMES),
  rounds: z.number().int().min(0).max(1000).default(0),
  steps: z.array(StepSchema).max(200).default([]),
  durationMs: z.number().int().min(0).max(3600000).default(0),
  error: z.string().max(2000).optional(),
}).strict();
const FeedbackSchema = z.object({
  rating: z.enum(AGENT_RATINGS).nullable(),
  reasons: z.array(z.enum(AGENT_REASONS)).max(AGENT_REASONS.length).default([]),
  comment: z.string().max(1000).default(''),
}).strict();
const ReviewSchema = z.object({
  review: z.enum(AGENT_REVIEWS).nullable(),
  note: z.string().max(2000).default(''),
}).strict();
const ConfigInputSchema = z.object({
  baseUrl: z.string().trim().max(500),
  model: z.string().trim().max(200),
  apiKey: z.string().max(500).optional(),
  clearKey: z.boolean().optional(),
  enabled: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
}).strict();
const ModelsInputSchema = z.object({ baseUrl: z.string().trim().max(500).optional(), apiKey: z.string().max(500).optional() }).strict();
const CodegenInputSchema = z.object({
  sceneId: z.string().min(1).max(96),
  sessionId: UuidSchema.optional(),
  prompt: z.string().trim().min(1).max(2000),
  code: z.string().max(20000).default(''),
  /** Modify the current code instead of writing from scratch. */
  modify: z.boolean().default(false),
  context: z.string().max(20000).default(''),
  reference: z.string().max(80000).default(''),
}).strict();
const CodegenEventSchema = z.object({
  action: z.enum(CODEGEN_EVENTS),
  ok: z.boolean().optional(),
  error: z.string().max(1000).optional(),
  durationMs: z.number().nonnegative().max(3600000).optional(),
}).strict();
const CODEGEN_RULES = `你是「Twin SDK API 联调台」的代码编写助手。用户在三维数字孪生案例中联调 SDK，你根据需求写出可直接运行的 JavaScript 脚本。

运行环境：脚本是 async 函数体（可直接 await，不要包 function / IIFE），可用变量只有：
- viewer：TwinViewer（当前案例已加载的三维视图）
- platform：平台客户端（listScenes / release / listAssets / registerAsset 等）
- sdk：@twin/sdk 全部导出（如 sdk.createDslSession、new sdk.Poi(...)）
- log(...values) / log.warn / log.error：输出到回调日志
- sleep(ms)、signal（AbortSignal）、overlay（覆盖在画布上的 HTMLElement）、ctx（{ caseId, sceneId }）
- setTimeout / setInterval / clearTimeout / clearInterval（运行结束或重置时自动清理）

编码规范：
1. 只能使用「API 参考」中列出的接口与参数，严禁编造方法、参数或事件名；不确定时用 log 打印并说明。
2. 所有异步接口必须 await；用中文 log 输出关键中间结果；最后 return 一个便于核对的结果对象。
3. 实体、视点、业务 ID 必须来自「当前案例」上下文，不要虚构 ID；需要时先查询（如 viewer.scene.getDocument()、dsl.entities()）。
4. 案例含 DSL semantics 时，业务实体操作优先用 const dsl = sdk.createDslSession(viewer, { interactions: false }) 与 await dsl.execute({ commandId, type, payload })，并检查 result.status。
5. 禁止 import / require / fetch 外部地址 / eval / new Function / 修改 window.location / 读取 document.cookie / localStorage。
6. 有持续效果（动画、轮询、监听）时控制在 30 秒内或给出退出代码；脚本重新运行时联调台会自动清理定时器与监听。
7. 代码简洁可读，单行不超过 100 字符，必要处加中文注释。

输出格式：先用一到两句中文说明脚本做什么，然后给出唯一一个 \`\`\`js 代码块，代码块外不要再有其他代码。`;

const numeric = z.coerce.number().int();
const ListQuerySchema = z.object({
  sceneId: z.string().max(96).optional(),
  code: z.string().max(64).optional(),
  sessionId: UuidSchema.optional(),
  rating: z.enum([...AGENT_RATINGS, 'none', 'any']).optional(),
  review: z.enum([...AGENT_REVIEWS, 'none', 'any']).optional(),
  outcome: z.enum(AGENT_OUTCOMES).optional(),
  mode: z.enum(AGENT_MODES).optional(),
  kind: z.enum(AGENT_KINDS).optional(),
  tool: z.string().max(80).optional(),
  api: z.string().max(120).optional(),
  q: z.string().max(200).optional(),
  from: numeric.min(0).optional(),
  to: numeric.min(0).optional(),
  limit: numeric.min(1).max(500).default(50),
  offset: numeric.min(0).default(0),
}).strict();
export type AgentListQuery = z.input<typeof ListQuerySchema>;

const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, '');
const mask = (key: string) => (key ? `${key.slice(0, 3)}…${key.slice(-4)}` : '');
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
function compactJSON(value: unknown, max = MAX_STEP_JSON): unknown {
  if (value === undefined) return undefined;
  let text: string;
  try { text = JSON.stringify(value); } catch { return '[unserializable]'; }
  if (text === undefined) return undefined;
  return text.length <= max ? value : { truncated: true, preview: text.slice(0, max) };
}
function parseJSON<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string' || !text) return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}
const dayKey = (at: number) => new Date(at + 8 * 3600000).toISOString().slice(0, 10);

type Row = Record<string, SQLInputValue>;
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface AgentServiceOptions {
  /** Injected for tests; defaults to global fetch. */
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Initial gateway config when none is stored yet (e.g. from TWIN_AGENT_LLM_* environment variables). */
  bootstrap?: Partial<LlmConfig>;
}

export class AgentService {
  private readonly fetch: FetchLike;
  private readonly timeoutMs: number;
  private readonly chatRate = new Map<string, { count: number; reset: number }>();
  constructor(private readonly db: DatabaseSync, options: AgentServiceOptions = {}) {
    this.fetch = options.fetch || ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_sessions (
        id TEXT PRIMARY KEY, scene_id TEXT NOT NULL, delivery_code TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT '', client_ip TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '',
        sdk_version TEXT NOT NULL DEFAULT '', scene_revision TEXT NOT NULL DEFAULT '', client TEXT NOT NULL DEFAULT '',
        started_at INTEGER NOT NULL, last_at INTEGER NOT NULL, turn_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS agent_sessions_started ON agent_sessions(started_at);
      CREATE TABLE IF NOT EXISTS agent_turns (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, at INTEGER NOT NULL, question TEXT NOT NULL, reply TEXT NOT NULL,
        mode TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL,
        rounds INTEGER NOT NULL DEFAULT 0, step_count INTEGER NOT NULL DEFAULT 0, failed_steps INTEGER NOT NULL DEFAULT 0,
        tools TEXT NOT NULL DEFAULT '', steps TEXT NOT NULL DEFAULT '[]', duration_ms INTEGER NOT NULL DEFAULT 0,
        llm_calls INTEGER NOT NULL DEFAULT 0, llm_ms INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, error TEXT,
        rating TEXT, rating_reasons TEXT NOT NULL DEFAULT '[]', rating_comment TEXT NOT NULL DEFAULT '', rated_at INTEGER,
        review TEXT, review_note TEXT NOT NULL DEFAULT '', reviewed_by TEXT, reviewed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS agent_turns_session ON agent_turns(session_id, seq);
      CREATE INDEX IF NOT EXISTS agent_turns_at ON agent_turns(at);
      CREATE INDEX IF NOT EXISTS agent_turns_rating ON agent_turns(rating);
      CREATE INDEX IF NOT EXISTS agent_turns_review ON agent_turns(review);
      CREATE TABLE IF NOT EXISTS agent_llm_calls (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE, turn_id TEXT NOT NULL,
        at INTEGER NOT NULL, model TEXT NOT NULL, latency_ms INTEGER NOT NULL, status TEXT NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
        finish_reason TEXT NOT NULL DEFAULT '', tool_calls INTEGER NOT NULL DEFAULT 0, error TEXT
      );
      CREATE INDEX IF NOT EXISTS agent_llm_calls_turn ON agent_llm_calls(turn_id);
      CREATE TABLE IF NOT EXISTS agent_config (
        key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL
      );
    `);
    const bootstrap = options.bootstrap;
    const columns = (db.prepare('PRAGMA table_info(agent_turns)').all() as Row[]).map(row => String(row.name));
    if (!columns.includes('kind')) {
      db.exec("ALTER TABLE agent_turns ADD COLUMN kind TEXT NOT NULL DEFAULT 'scene'");
    }
    db.exec('CREATE INDEX IF NOT EXISTS agent_turns_kind ON agent_turns(kind)');
    if (bootstrap && (bootstrap.baseUrl || bootstrap.model) && !db.prepare("SELECT 1 FROM agent_config WHERE key='llm'").get()) {
      this.writeConfig(parseWith(LlmConfigSchema, { ...bootstrap, baseUrl: normalizeUrl(bootstrap.baseUrl || '') }), 'environment');
    }
  }

  /* ------------------------------------------------------------------ gateway config */

  private config(): LlmConfig {
    const row = this.db.prepare("SELECT value FROM agent_config WHERE key='llm'").get();
    return parseWith(LlmConfigSchema, parseJSON(row?.value, {}));
  }
  private writeConfig(config: LlmConfig, actor: string): void {
    this.db.prepare(`INSERT INTO agent_config (key, value, updated_at, updated_by) VALUES ('llm', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
      .run(JSON.stringify(config), Date.now(), actor);
  }
  private ready(config = this.config()): boolean { return Boolean(config.enabled && config.baseUrl && config.model); }
  publicConfig() {
    const config = this.config();
    const row = this.db.prepare("SELECT updated_at, updated_by FROM agent_config WHERE key='llm'").get();
    return {
      baseUrl: config.baseUrl, model: config.model,       enabled: config.enabled, temperature: config.temperature, reasoningEffort: config.reasoningEffort,
      hasKey: Boolean(config.apiKey), keyMasked: mask(config.apiKey), ready: this.ready(config),
      updatedAt: row ? Number(row.updated_at) : null, updatedBy: row ? String(row.updated_by) : null,
    };
  }
  saveConfig(input: unknown, actor: string) {
    const body = parseWith(ConfigInputSchema, input);
    const baseUrl = normalizeUrl(body.baseUrl);
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new TwinError('E_INVALID_ARGUMENT', 'API 地址需以 http:// 或 https:// 开头');
    const current = this.config();
    const apiKey = body.clearKey ? '' : body.apiKey?.trim() ? body.apiKey.trim() : current.apiKey;
    this.writeConfig({
      baseUrl, model: body.model, apiKey,
      enabled: body.enabled ?? current.enabled, temperature: body.temperature ?? current.temperature,
            reasoningEffort: body.reasoningEffort ?? current.reasoningEffort,
          }, actor);
    return this.publicConfig();
  }
  async listModels(input: unknown) {
    const body = parseWith(ModelsInputSchema, input || {});
    const current = this.config();
    const baseUrl = normalizeUrl(body.baseUrl || current.baseUrl);
    if (!/^https?:\/\//i.test(baseUrl)) throw new TwinError('E_INVALID_ARGUMENT', 'API 地址需以 http:// 或 https:// 开头');
    const apiKey = body.apiKey?.trim() || (baseUrl === current.baseUrl ? current.apiKey : '');
    const data = await this.upstream(`${baseUrl}/models`, apiKey, { method: 'GET' }, 15000) as { data?: unknown[]; models?: unknown[] };
    const list = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    const models = list.map(item => (typeof item === 'string' ? item : (item as { id?: string; name?: string })?.id || (item as { name?: string })?.name)).filter((v): v is string => Boolean(v));
    return { models: [...new Set(models)].sort() };
  }
  private async upstream(url: string, apiKey: string, init: RequestInit, timeoutMs = this.timeoutMs): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await this.fetch(url, {
        ...init, signal: controller.signal,
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new TwinError('E_UPSTREAM', '大模型接口请求超时');
      const cause = error instanceof Error ? (error.cause as { message?: string; code?: string } | undefined) : undefined;
      throw new TwinError('E_UPSTREAM', `无法连接大模型接口：${cause?.message || cause?.code || (error instanceof Error ? error.message : String(error))}`);
    } finally { clearTimeout(timer); }
    const text = await response.text();
    if (!response.ok) throw new TwinError('E_UPSTREAM', `大模型接口返回 ${response.status}：${text.slice(0, 300)}`);
    try { return JSON.parse(text); }
    catch { throw new TwinError('E_UPSTREAM', `大模型接口返回非 JSON：${text.slice(0, 200)}`); }
  }

  /* ------------------------------------------------------------------ consumer side (delivery token) */

  private ownSession(claims: DeliveryClaims, sessionId: string): Row {
    const row = this.db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(parseWith(UuidSchema, sessionId)) as Row | undefined;
    if (!row || row.delivery_code !== claims.code || row.scene_id !== claims.sceneId) throw new TwinError('E_NOT_FOUND', 'Agent session does not exist');
    return row;
  }
  startSession(claims: DeliveryClaims, input: unknown, meta: { origin?: string; ip: string; userAgent?: string }) {
    const body = parseWith(SessionInputSchema, input || {});
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`INSERT INTO agent_sessions (id, scene_id, delivery_code, origin, client_ip, user_agent, sdk_version, scene_revision, client, started_at, last_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, claims.sceneId, claims.code, clip(meta.origin || '', 200), clip(meta.ip, 80), clip(meta.userAgent || '', 300),
      body.sdkVersion || '', body.sceneRevision || '', body.client || '', now, now,
    );
    const config = this.config();
    return { sessionId: id, llm: { ready: this.ready(config), model: this.ready(config) ? config.model : null } };
  }
  async chat(claims: DeliveryClaims, input: unknown, address: string) {
    const body = parseWith(ChatInputSchema, input);
    this.ownSession(claims, body.sessionId);
    const now = Date.now();
    const previous = this.chatRate.get(address);
    const bucket = previous && previous.reset > now ? previous : { count: 0, reset: now + 60000 };
    this.chatRate.set(address, bucket);
    if (++bucket.count > CHAT_LIMIT_PER_MINUTE) throw new TwinError('E_QUEUE_LIMIT', 'Too many agent requests; wait one minute');
    const config = this.config();
    if (!this.ready(config)) throw new TwinError('E_CAPABILITY_UNAVAILABLE', '大模型网关未配置，请在「Agent 管理 → 模型配置」中设置');
    const hasTools = Boolean(body.tools?.length);
    const started = Date.now();
    const record = (status: string, extra: { prompt?: number; completion?: number; finish?: string; toolCalls?: number; error?: string } = {}) => {
      this.db.prepare(`INSERT INTO agent_llm_calls (id, session_id, turn_id, at, model, latency_ms, status, prompt_tokens, completion_tokens, finish_reason, tool_calls, error)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), body.sessionId, body.turnId, started, config.model, Date.now() - started, status,
        extra.prompt || 0, extra.completion || 0, extra.finish || '', extra.toolCalls || 0, extra.error ? clip(extra.error, 1000) : null);
    };
    let data: { choices?: Array<{ message?: Record<string, unknown>; finish_reason?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    try {
      data = await this.upstream(`${config.baseUrl}/chat/completions`, config.apiKey, {
        method: 'POST',
        body: JSON.stringify({
          model: config.model, messages: body.messages, temperature: config.temperature,
          ...(hasTools ? { tools: body.tools, tool_choice: 'auto' } : {}),
          ...reasoningEffortFor(config.reasoningEffort, hasTools),
        }),
      }) as typeof data;
    } catch (error) {
      record('error', { error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    const choice = data.choices?.[0];
    const message = choice?.message;
    if (!message) {
      record('error', { error: 'missing choices[0].message' });
      throw new TwinError('E_UPSTREAM', '大模型接口返回缺少 choices[0].message');
    }
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : undefined;
    const usage = { promptTokens: Number(data.usage?.prompt_tokens) || 0, completionTokens: Number(data.usage?.completion_tokens) || 0 };
    record('ok', { prompt: usage.promptTokens, completion: usage.completionTokens, finish: String(choice?.finish_reason || ''), toolCalls: toolCalls?.length || 0 });
    return {
      message: { role: 'assistant', content: typeof message.content === 'string' ? message.content : '', ...(toolCalls ? { tool_calls: toolCalls } : {}) },
      usage, model: config.model,
    };
  }
  recordTurn(claims: DeliveryClaims, input: unknown) {
    const body = parseWith(TurnInputSchema, input);
    const session = this.ownSession(claims, body.sessionId);
    const existing = this.db.prepare('SELECT session_id FROM agent_turns WHERE id=?').get(body.turnId);
    if (existing && existing.session_id !== body.sessionId) throw new TwinError('E_INVALID_ARGUMENT', 'Turn id belongs to another session');
    const steps = body.steps.map(step => ({
      ...step, args: compactJSON(step.args), result: compactJSON(step.result),
      ...(step.sdkCalls ? { sdkCalls: step.sdkCalls.slice(0, 100).map(call => ({ ...call, args: compactJSON(call.args, 1500), result: compactJSON(call.result, 1500) })) } : {}),
    }));
    const tools = [...new Set(steps.map(step => step.name))].join(',');
    const calls = this.db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(latency_ms),0) AS ms, COALESCE(SUM(prompt_tokens),0) AS p,
      COALESCE(SUM(completion_tokens),0) AS c, MAX(model) AS model FROM agent_llm_calls WHERE turn_id=? AND session_id=?`).get(body.turnId, body.sessionId) as Row;
    const now = Date.now();
    const seq = existing ? null : Number(session.turn_count) + 1;
    const values = [
      clip(body.question, MAX_TEXT), clip(body.reply, MAX_TEXT), body.mode, String(calls.model || ''), body.outcome, body.rounds,
      steps.length, steps.filter(step => !step.ok).length, tools, JSON.stringify(steps), body.durationMs,
      Number(calls.n), Number(calls.ms), Number(calls.p), Number(calls.c), body.error || null,
    ];
    if (existing) {
      this.db.prepare(`UPDATE agent_turns SET question=?, reply=?, mode=?, model=?, outcome=?, rounds=?, step_count=?, failed_steps=?, tools=?, steps=?,
        duration_ms=?, llm_calls=?, llm_ms=?, prompt_tokens=?, completion_tokens=?, error=? WHERE id=?`).run(...values, body.turnId);
    } else {
      this.db.prepare(`INSERT INTO agent_turns (question, reply, mode, model, outcome, rounds, step_count, failed_steps, tools, steps,
        duration_ms, llm_calls, llm_ms, prompt_tokens, completion_tokens, error, id, session_id, seq, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(...values, body.turnId, body.sessionId, seq, now);
      this.db.prepare('UPDATE agent_sessions SET turn_count=turn_count+1, last_at=? WHERE id=?').run(now, body.sessionId);
    }
    return { turnId: body.turnId, seq: existing ? Number((this.db.prepare('SELECT seq FROM agent_turns WHERE id=?').get(body.turnId) as Row).seq) : seq };
  }
  rate(claims: DeliveryClaims, turnId: string, input: unknown) {
    const body = parseWith(FeedbackSchema, input);
    const row = this.db.prepare(`SELECT t.id FROM agent_turns t JOIN agent_sessions s ON s.id=t.session_id
      WHERE t.id=? AND s.delivery_code=? AND s.scene_id=?`).get(parseWith(UuidSchema, turnId), claims.code, claims.sceneId);
    if (!row) throw new TwinError('E_NOT_FOUND', 'Agent turn does not exist');
    this.db.prepare('UPDATE agent_turns SET rating=?, rating_reasons=?, rating_comment=?, rated_at=? WHERE id=?')
      .run(body.rating, JSON.stringify(body.rating === 'satisfied' ? [] : body.reasons), body.comment.trim(), body.rating ? Date.now() : null, turnId);
    return { turnId, rating: body.rating };
  }

  /* ------------------------------------------------------------------ API debug console code assistant (cookie session) */

  private codegenSession(sceneId: string, actor: string, sessionId?: string): string {
    const code = `editor:${actor}`;
    if (sessionId) {
      const row = this.db.prepare('SELECT delivery_code, scene_id FROM agent_sessions WHERE id=?').get(sessionId) as Row | undefined;
      if (row && row.delivery_code === code && row.scene_id === sceneId) return sessionId;
    }
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`INSERT INTO agent_sessions (id, scene_id, delivery_code, client, started_at, last_at) VALUES (?,?,?,?,?,?)`)
      .run(id, sceneId, code, 'editor-codegen', now, now);
    return id;
  }
  private codegenTurn(id: string, actor: string): Row {
    const row = this.db.prepare(`SELECT t.* FROM agent_turns t JOIN agent_sessions s ON s.id=t.session_id
      WHERE t.id=? AND t.kind='codegen' AND s.delivery_code=?`).get(parseWith(UuidSchema, id), `editor:${actor}`) as Row | undefined;
    if (!row) throw new TwinError('E_NOT_FOUND', 'Code generation record does not exist');
    return row;
  }
  /** Writes debug-console code from a natural language request; recorded as an agent turn of kind `codegen`. */
  async codegen(input: unknown, actor: string, address: string) {
    const body = parseWith(CodegenInputSchema, input);
    const now = Date.now();
    const previous = this.chatRate.get(address);
    const bucket = previous && previous.reset > now ? previous : { count: 0, reset: now + 60000 };
    this.chatRate.set(address, bucket);
    if (++bucket.count > CHAT_LIMIT_PER_MINUTE) throw new TwinError('E_QUEUE_LIMIT', 'Too many agent requests; wait one minute');
    const config = this.config();
    if (!this.ready(config)) throw new TwinError('E_CAPABILITY_UNAVAILABLE', '大模型网关未配置，请在「Agent 管理 → 模型配置」中设置');
    const sessionId = this.codegenSession(body.sceneId, actor, body.sessionId);
    const turnId = randomUUID();
    const user = [
      `## 需求\n${body.prompt}`,
      body.modify && body.code.trim() ? `## 在以下现有代码基础上修改（保留可用部分，输出完整新代码）\n\`\`\`js\n${body.code}\n\`\`\`` : '',
      body.context ? `## 当前案例\n${body.context}` : '',
    ].filter(Boolean).join('\n\n');
    const messages = [
      { role: 'system', content: `${CODEGEN_RULES}\n\n## API 参考\n${body.reference || '（未提供，只能使用 viewer.scene / viewer.camera 的常用接口）'}` },
      { role: 'user', content: user },
    ];
    const started = Date.now();
    let data: { choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    let error: string | null = null;
    try {
      data = await this.upstream(`${config.baseUrl}/chat/completions`, config.apiKey, {
        method: 'POST', body: JSON.stringify({ model: config.model, messages, temperature: Math.min(config.temperature, 0.3), ...reasoningEffortFor(config.reasoningEffort, false) }),
      }) as typeof data;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      data = {};
    }
    const content = typeof data.choices?.[0]?.message?.content === 'string' ? String(data.choices[0].message!.content) : '';
    const fence = /```(?:js|javascript|ts|typescript)?\s*\n([\s\S]*?)```/i.exec(content);
    const code = (fence ? fence[1] : content).trim();
    const explanation = (fence ? content.replace(fence[0], '') : '').replace(/\n{3,}/g, '\n\n').trim();
    if (!error && !code) error = '大模型未返回代码';
    const latency = Date.now() - started;
    const usage = { promptTokens: Number(data.usage?.prompt_tokens) || 0, completionTokens: Number(data.usage?.completion_tokens) || 0 };
    this.db.prepare(`INSERT INTO agent_llm_calls (id, session_id, turn_id, at, model, latency_ms, status, prompt_tokens, completion_tokens, finish_reason, tool_calls, error)
      VALUES (?,?,?,?,?,?,?,?,?,?,0,?)`).run(randomUUID(), sessionId, turnId, started, config.model, latency, error ? 'error' : 'ok',
      usage.promptTokens, usage.completionTokens, String(data.choices?.[0]?.finish_reason || ''), error ? clip(error, 1000) : null);
    const steps = [{ name: 'generate_code', ok: !error, ms: latency, args: { modify: body.modify, baseLines: body.code ? body.code.split('\n').length : 0 }, result: error ? error : { lines: code.split('\n').length } }];
    const session = this.db.prepare('SELECT turn_count FROM agent_sessions WHERE id=?').get(sessionId) as Row;
    this.db.prepare(`INSERT INTO agent_turns (id, session_id, seq, at, question, reply, mode, model, outcome, rounds, step_count, failed_steps, tools, steps,
      duration_ms, llm_calls, llm_ms, prompt_tokens, completion_tokens, error, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'codegen')`).run(
      turnId, sessionId, Number(session.turn_count) + 1, started, clip(body.prompt, MAX_TEXT), clip(error ? '' : `${explanation}\n\n${code}`.trim(), MAX_TEXT),
      'llm', config.model, error ? 'error' : 'completed', 1, 1, error ? 1 : 0, 'generate_code', JSON.stringify(steps), latency,
      1, latency, usage.promptTokens, usage.completionTokens, error ? clip(error, 2000) : null);
    this.db.prepare('UPDATE agent_sessions SET turn_count=turn_count+1, last_at=? WHERE id=?').run(Date.now(), sessionId);
    if (error) throw new TwinError('E_UPSTREAM', error, { sessionId, turnId });
    return { sessionId, turnId, code, explanation, model: config.model, usage, durationMs: latency };
  }
  /** Records what happened to generated code (kept, discarded, edited, run result) for later analysis. */
  codegenEvent(id: string, input: unknown, actor: string) {
    const body = parseWith(CodegenEventSchema, input);
    const row = this.codegenTurn(id, actor);
    const steps = parseJSON<Array<Record<string, unknown>>>(row.steps, []);
    if (steps.length >= 60) return { turnId: id, recorded: false };
    const ok = body.action === 'run' ? Boolean(body.ok) : body.action !== 'discard';
    steps.push({ name: `code_${body.action}`, ok, ...(body.durationMs !== undefined ? { ms: body.durationMs } : {}), ...(body.error ? { result: clip(body.error, 1000) } : {}) });
    const tools = [...new Set(steps.map(step => String(step.name)))].join(',');
    this.db.prepare('UPDATE agent_turns SET steps=?, step_count=?, failed_steps=?, tools=? WHERE id=?')
      .run(JSON.stringify(steps), steps.length, steps.filter(step => !step.ok).length, tools, id);
    return { turnId: id, recorded: true };
  }
  codegenFeedback(id: string, input: unknown, actor: string) {
    const body = parseWith(FeedbackSchema, input);
    this.codegenTurn(id, actor);
    this.db.prepare('UPDATE agent_turns SET rating=?, rating_reasons=?, rating_comment=?, rated_at=? WHERE id=?')
      .run(body.rating, JSON.stringify(body.rating === 'satisfied' ? [] : body.reasons), body.comment.trim(), body.rating ? Date.now() : null, id);
    return { turnId: id, rating: body.rating };
  }

  /* ------------------------------------------------------------------ admin side */

  private where(query: z.infer<typeof ListQuerySchema>): { sql: string; params: SQLInputValue[] } {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    const add = (sql: string, ...values: SQLInputValue[]) => { clauses.push(sql); params.push(...values); };
    if (query.sceneId) add('s.scene_id=?', query.sceneId);
    if (query.code) add('s.delivery_code=?', query.code);
    if (query.sessionId) add('t.session_id=?', query.sessionId);
    if (query.rating === 'none') add('t.rating IS NULL');
    else if (query.rating === 'any') add('t.rating IS NOT NULL');
    else if (query.rating) add('t.rating=?', query.rating);
    if (query.review === 'none') add('t.review IS NULL');
    else if (query.review === 'any') add('t.review IS NOT NULL');
    else if (query.review) add('t.review=?', query.review);
    if (query.outcome) add('t.outcome=?', query.outcome);
    if (query.mode) add('t.mode=?', query.mode);
    if (query.kind) add('t.kind=?', query.kind);
    if (query.tool) add("(',' || t.tools || ',') LIKE ?", `%,${query.tool},%`);
    if (query.api) add('t.steps LIKE ?', `%"api":${JSON.stringify(query.api)}%`);
    if (query.q) add('(t.question LIKE ? OR t.reply LIKE ? OR t.rating_comment LIKE ? OR t.review_note LIKE ?)', ...Array(4).fill(`%${query.q}%`));
    if (query.from !== undefined) add('t.at>=?', query.from);
    if (query.to !== undefined) add('t.at<?', query.to);
    return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }
  private turnSummary(row: Row) {
    return {
      id: String(row.id), sessionId: String(row.session_id), seq: Number(row.seq), at: Number(row.at),
      sceneId: String(row.scene_id), deliveryCode: String(row.delivery_code), origin: String(row.origin || ''),
      question: String(row.question), reply: String(row.reply), mode: String(row.mode), kind: String(row.kind || 'scene'), model: String(row.model),
      outcome: String(row.outcome), rounds: Number(row.rounds), stepCount: Number(row.step_count), failedSteps: Number(row.failed_steps),
      tools: String(row.tools || '').split(',').filter(Boolean), durationMs: Number(row.duration_ms),
      llmCalls: Number(row.llm_calls), llmMs: Number(row.llm_ms), promptTokens: Number(row.prompt_tokens), completionTokens: Number(row.completion_tokens),
      error: row.error ? String(row.error) : null,
      rating: row.rating ? String(row.rating) : null, ratingReasons: parseJSON<string[]>(row.rating_reasons, []),
      ratingComment: String(row.rating_comment || ''), ratedAt: row.rated_at ? Number(row.rated_at) : null,
      review: row.review ? String(row.review) : null, reviewNote: String(row.review_note || ''),
      reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null, reviewedAt: row.reviewed_at ? Number(row.reviewed_at) : null,
    };
  }
  turns(input: unknown) {
    const query = parseWith(ListQuerySchema, input || {});
    const { sql, params } = this.where(query);
    const from = 'FROM agent_turns t JOIN agent_sessions s ON s.id=t.session_id';
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n ${from} ${sql}`).get(...params) as Row).n);
    const rows = this.db.prepare(`SELECT t.*, s.scene_id, s.delivery_code, s.origin ${from} ${sql} ORDER BY t.at DESC LIMIT ? OFFSET ?`)
      .all(...params, query.limit, query.offset) as Row[];
    return { total, items: rows.map(row => this.turnSummary(row)) };
  }
  turn(id: string) {
    const row = this.db.prepare(`SELECT t.*, s.scene_id, s.delivery_code, s.origin FROM agent_turns t JOIN agent_sessions s ON s.id=t.session_id WHERE t.id=?`)
      .get(parseWith(UuidSchema, id)) as Row | undefined;
    if (!row) throw new TwinError('E_NOT_FOUND', 'Agent turn does not exist');
    const calls = (this.db.prepare('SELECT * FROM agent_llm_calls WHERE turn_id=? ORDER BY at').all(id) as Row[]).map(call => ({
      at: Number(call.at), model: String(call.model), latencyMs: Number(call.latency_ms), status: String(call.status),
      promptTokens: Number(call.prompt_tokens), completionTokens: Number(call.completion_tokens),
      finishReason: String(call.finish_reason), toolCalls: Number(call.tool_calls), error: call.error ? String(call.error) : null,
    }));
    return { ...this.turnSummary(row), steps: parseJSON<unknown[]>(row.steps, []), calls };
  }
  review(id: string, input: unknown, actor: string) {
    const body = parseWith(ReviewSchema, input);
    const result = this.db.prepare('UPDATE agent_turns SET review=?, review_note=?, reviewed_by=?, reviewed_at=? WHERE id=?')
      .run(body.review, body.note.trim(), body.review ? actor : null, body.review ? Date.now() : null, parseWith(UuidSchema, id));
    if (!result.changes) throw new TwinError('E_NOT_FOUND', 'Agent turn does not exist');
    return this.turn(id);
  }
  sessions(input: unknown) {
    const query = parseWith(ListQuerySchema.pick({ sceneId: true, code: true, from: true, to: true, limit: true, offset: true, kind: true }), input || {});
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (query.kind) clauses.push(query.kind === 'codegen' ? "s.client='editor-codegen'" : "s.client<>'editor-codegen'");
    if (query.sceneId) { clauses.push('s.scene_id=?'); params.push(query.sceneId); }
    if (query.code) { clauses.push('s.delivery_code=?'); params.push(query.code); }
    if (query.from !== undefined) { clauses.push('s.last_at>=?'); params.push(query.from); }
    if (query.to !== undefined) { clauses.push('s.started_at<?'); params.push(query.to); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM agent_sessions s ${where}`).get(...params) as Row).n);
    const rows = this.db.prepare(`SELECT s.*,
        (SELECT COUNT(*) FROM agent_turns t WHERE t.session_id=s.id AND t.rating='satisfied') AS satisfied,
        (SELECT COUNT(*) FROM agent_turns t WHERE t.session_id=s.id AND t.rating IN ('partial','unsatisfied')) AS unsatisfied,
        (SELECT COUNT(*) FROM agent_turns t WHERE t.session_id=s.id AND t.outcome<>'completed') AS failed,
        (SELECT question FROM agent_turns t WHERE t.session_id=s.id ORDER BY seq LIMIT 1) AS first_question
      FROM agent_sessions s ${where} ORDER BY s.last_at DESC LIMIT ? OFFSET ?`).all(...params, query.limit, query.offset) as Row[];
    return {
      total,
      items: rows.map(row => ({
        id: String(row.id), sceneId: String(row.scene_id), deliveryCode: String(row.delivery_code), origin: String(row.origin),
        clientIp: String(row.client_ip), userAgent: String(row.user_agent), sdkVersion: String(row.sdk_version), client: String(row.client),
        startedAt: Number(row.started_at), lastAt: Number(row.last_at), turnCount: Number(row.turn_count),
        satisfied: Number(row.satisfied), unsatisfied: Number(row.unsatisfied), failed: Number(row.failed),
        firstQuestion: row.first_question ? String(row.first_question) : '',
      })),
    };
  }
  session(id: string) {
    const row = this.db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(parseWith(UuidSchema, id)) as Row | undefined;
    if (!row) throw new TwinError('E_NOT_FOUND', 'Agent session does not exist');
    const turns = this.turns({ sessionId: id, limit: 500 }).items.sort((a, b) => a.seq - b.seq);
    return {
      id: String(row.id), sceneId: String(row.scene_id), deliveryCode: String(row.delivery_code), origin: String(row.origin),
      clientIp: String(row.client_ip), userAgent: String(row.user_agent), sdkVersion: String(row.sdk_version), sceneRevision: String(row.scene_revision),
      client: String(row.client), startedAt: Number(row.started_at), lastAt: Number(row.last_at), turnCount: Number(row.turn_count), turns,
    };
  }
  stats(input: unknown) {
    const query = parseWith(ListQuerySchema.pick({ sceneId: true, code: true, from: true, to: true, kind: true }), input || {});
    const { sql, params } = this.where({ ...query, limit: 1, offset: 0 });
    const rows = this.db.prepare(`SELECT t.at, t.outcome, t.mode, t.kind, t.rating, t.rating_reasons, t.review, t.duration_ms, t.prompt_tokens, t.completion_tokens,
      t.llm_calls, t.steps, t.session_id FROM agent_turns t JOIN agent_sessions s ON s.id=t.session_id ${sql} ORDER BY t.at DESC LIMIT 20000`).all(...params) as Row[];
    const count = <K extends string>(keys: readonly K[], pick: (row: Row) => unknown) =>
      Object.fromEntries(keys.map(key => [key, rows.filter(row => pick(row) === key).length])) as Record<K, number>;
    const kinds = count(AGENT_KINDS, row => row.kind || 'scene');
    const ratings = count(AGENT_RATINGS, row => row.rating);
    const reviews = count(AGENT_REVIEWS, row => row.review);
    const outcomes = count(AGENT_OUTCOMES, row => row.outcome);
    const modes = count(AGENT_MODES, row => row.mode);
    const reasons = Object.fromEntries(AGENT_REASONS.map(reason => [reason, 0])) as Record<string, number>;
    const tools = new Map<string, { calls: number; failures: number }>();
    const sdkApis = new Map<string, { calls: number; failures: number; tools: Set<string> }>();
    const days = new Map<string, { turns: number; satisfied: number; unsatisfied: number; failed: number }>();
    const durations: number[] = [];
    let promptTokens = 0, completionTokens = 0, llmCalls = 0;
    for (const row of rows) {
      for (const reason of parseJSON<string[]>(row.rating_reasons, [])) if (reason in reasons) reasons[reason]++;
      for (const step of parseJSON<Array<{ name: string; ok: boolean; sdkCalls?: Array<{ api: string; ok: boolean }> }>>(row.steps, [])) {
        const entry = tools.get(step.name) || { calls: 0, failures: 0 };
        entry.calls++;
        if (!step.ok) entry.failures++;
        tools.set(step.name, entry);
        for (const call of step.sdkCalls || []) {
          const api = sdkApis.get(call.api) || { calls: 0, failures: 0, tools: new Set<string>() };
          api.calls++;
          if (!call.ok) api.failures++;
          api.tools.add(step.name);
          sdkApis.set(call.api, api);
        }
      }
      const day = days.get(dayKey(Number(row.at))) || { turns: 0, satisfied: 0, unsatisfied: 0, failed: 0 };
      day.turns++;
      if (row.rating === 'satisfied') day.satisfied++;
      if (row.rating === 'partial' || row.rating === 'unsatisfied') day.unsatisfied++;
      if (row.outcome !== 'completed') day.failed++;
      days.set(dayKey(Number(row.at)), day);
      durations.push(Number(row.duration_ms));
      promptTokens += Number(row.prompt_tokens);
      completionTokens += Number(row.completion_tokens);
      llmCalls += Number(row.llm_calls);
    }
    durations.sort((a, b) => a - b);
    const rated = ratings.satisfied + ratings.partial + ratings.unsatisfied;
    const reviewed = reviews.achieved + reviews.partial + reviews.failed;
    const ratio = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 1000 : null);
    return {
      turns: rows.length,
      sessions: new Set(rows.map(row => row.session_id)).size,
      rated, reviewed, ratings, reviews, outcomes, modes, kinds, reasons,
      satisfactionRate: ratio(ratings.satisfied, rated),
      achievementRate: ratio(reviews.achieved, reviewed),
      completionRate: ratio(outcomes.completed, rows.length),
      durationMs: { avg: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0, p90: durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.9))] : 0 },
      tokens: { prompt: promptTokens, completion: completionTokens, llmCalls },
      tools: [...tools.entries()].map(([name, value]) => ({ name, ...value })).sort((a, b) => b.calls - a.calls),
      sdkApis: [...sdkApis.entries()].map(([api, value]) => ({ api, calls: value.calls, failures: value.failures, tools: [...value.tools].sort() })).sort((a, b) => b.calls - a.calls),
      daily: [...days.entries()].map(([day, value]) => ({ day, ...value })).sort((a, b) => a.day.localeCompare(b.day)),
    };
  }
  /** JSON Lines export of full turns (including steps) for offline analysis / evaluation sets. */
  exportTurns(input: unknown): string {
    const query = parseWith(ListQuerySchema, { ...(input as object || {}), limit: 500, offset: 0 });
    const { sql, params } = this.where(query);
    const rows = this.db.prepare(`SELECT t.*, s.scene_id, s.delivery_code, s.origin FROM agent_turns t JOIN agent_sessions s ON s.id=t.session_id ${sql}
      ORDER BY t.at DESC LIMIT 20000`).all(...params) as Row[];
    return rows.map(row => JSON.stringify({ ...this.turnSummary(row), steps: parseJSON<unknown[]>(row.steps, []) })).join('\n') + (rows.length ? '\n' : '');
  }
}
