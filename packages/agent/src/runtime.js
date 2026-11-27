import { getModel, getSceneSummary } from "./catalog.js";
import { createToolContext, customToolDefinitions, describeObjects, executeTool, getOpenAITools } from "./tools.js";
import { planLocally, summarizeLocally } from "./localPlanner.js";
import { describeStep } from "./labels.js";

/**
 * Agent 运行时：用户输入 → 大模型（经平台网关）function calling 循环 → 执行 SDK 工具 → 回复，
 * 每轮结果（问题、步骤、回复、结局）上报平台 agent_turns，供管理后台分析；用户可对每轮打分。
 * 网关未配置/不可达时自动降级为本地规则规划器（仍尽量上报记录）。
 *
 * onStep({ name, args, ok, result, ms }) 用于对话框实时展示执行步骤。
 */

const DEFAULT_MAX_ROUNDS = 12;
const HISTORY_LIMIT = 20;
const MEMO_LIMIT = 800;

export function uuid() {
  const c = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function systemPrompt(ctx, persona) {
  const summary = getSceneSummary();
  const selection = ctx.lastIds.slice(0, 20).map((id) => (getModel(id) || {}).name || id);
  const objects = describeObjects(ctx);
  const custom = customToolDefinitions();
  return [
    persona
      ? `你是${persona}，数字孪生大屏的场景助手。用户问你是谁或让你自我介绍时，以“${persona}”自称。你只能通过调用工具操作三维场景，然后用简洁中文回复结果。`
      : "你是数字孪生大屏的场景助手，只能通过调用工具操作三维场景，然后用简洁中文回复结果。",
    "通用规则：",
    "1. 设备参数（entities/entity/from/to 等）可直接填设备 id、业务编号或名称；涉及条件筛选（颜色/类别/范围）时先用 query_entities。省略 entities 时工具作用于上一次查询结果（用户说\"它们/这些/刚才的\"时即如此）。",
    "2. \"查看/找/定位/标注某类设备\"：直接调用 locate_entities 一步完成（清除旧标注、检索、打点、描边、聚焦）。只有用户明确要求\"高亮成某色\"时才用 highlight（会覆盖设备原有颜色）。",
    "3. 颜色条件放 color；设备类别放 nameKeyword（必须用案例实际名称用词，例如中文\"泵\"对应名称里的 Pump，\"阀门\"对应 Valve）；查询为空时根据 hint 换词重试一次。",
    "4. 同一轮中互不依赖的工具可并行调用；有依赖时（先查询再操作）分轮调用。",
    "5. 天气/时间/滤镜 → set_environment；视角/环绕/漫游 → camera_control / set_camera_mode / fly_to_bookmark；原地运动/单次移动 → animate_entities；模型自带动画 → play_animation；剖切 → set_clipping；距离 → measure_distance；只看某些设备 → set_visible(only=true)；复位/还原 → reset_scene。",
    "6. 沿路线运动、巡航、巡逻、绕某建筑/设备一圈 → move_along_path 一次完成（aroundEntity 绕行，或 pathId 引用 add_path 返回的路径，或 points）；不要用多次 move_to 拼接路线。",
    "7. 工具返回 error 时，根据错误修正参数重试一次；仍失败则如实告知用户。不要编造设备、数值或执行结果，也不要声称做不到工具其实支持的事。",
    "8. 回复 1~3 句纯文本（不要使用 Markdown 符号）：说明做了什么、命中哪些设备/数值；若有默认效果（如描边、聚焦）一并说明。",
    "9. 设备可能是模型内部节点（带 kind 字段，如 equipment.cnc）：支持检索、聚焦、描边、高亮、显隐、打点、范围、路径、热力、测距；不支持 transform_entities / animate_entities。",
    "10. 预定路线漫游/巡检/按视角依次参观 → play_tour（到站自动暂停弹信息）；停止漫游 → play_tour(stop=true)。让 POI/标记点/巡检点/巡检车辆沿路线移动 → move_along_path(marker=true, markerLabel, pathId 用已有路径)；节点设备沿路线移动时会自动用同名标记点代替。",
    ...(custom.length
      ? [
          "11. 名称以 case_ 开头的是本案例专属函数，业务需求能用它直接完成时优先调用（如设备四态/运转动画、报警闪烁、健康着色、爆炸拆解、透视建筑与管网、PBR 调参、整线生产仿真、产品跟随与生产溯源、仓储库存与出库、布局编辑与作业仿真、面积测量、昼夜光照、第一人称漫游等）；聚焦、标注、覆盖物、显隐、视角等通用操作用通用工具。",
          "12. case_ 函数的 id 参数填设备编号（如 CNC-01）；需要数据而用户未提供时（如设备状态、健康指标），可依据 case_getCatalog 设备清单生成合理的演示数据并在回复中说明是模拟数据。",
          `本案例专属函数：${custom.map((d) => d.name.slice(5)).join("、")}`,
        ]
      : []),
    selection.length ? `当前选中（上一次查询结果）：${selection.join("、")}${ctx.lastIds.length > 20 ? ` 等 ${ctx.lastIds.length} 个` : ""}` : "当前没有选中设备。",
    objects.length ? `已创建、可通过 id 引用的对象：${JSON.stringify(objects)}` : "",
    "案例概况（JSON）：",
    JSON.stringify(summary),
  ]
    .filter(Boolean)
    .join("\n");
}

function parseArgs(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return { __invalidJson: String(raw).slice(0, 200) };
  }
}

/** 写进对话历史的执行摘要：保留后续轮次需要引用的 id / 数量 / 错误 */
function memo(steps) {
  if (!steps.length) return "";
  const parts = steps.map((s) => {
    const r = s.result || {};
    if (!s.ok) return `${s.name}✗${r.error ? `(${String(r.error).slice(0, 60)})` : ""}`;
    const keep = {};
    ["total", "added", "count", "pathId", "pathIds", "markerId", "entity", "around", "lengthM", "lapSeconds", "distance", "stopped"].forEach((k) => {
      if (r[k] !== undefined) keep[k] = r[k];
    });
    return `${s.name}${Object.keys(keep).length ? JSON.stringify(keep) : ""}`;
  });
  const text = `[已执行] ${parts.join("; ")}`;
  return text.length > MEMO_LIMIT ? `${text.slice(0, MEMO_LIMIT)}…` : text;
}

function isAbort(error) {
  return Boolean(error && (error.name === "AbortError" || error.code === "E_OPERATION_CANCELLED"));
}

function errorText(error) {
  if (!error) return "未知错误";
  return error.code ? `${error.code}: ${error.message}` : error.message || String(error);
}

export class SceneAgent {
  /**
   * @param {object} options
   * @param {object|null} [options.transport] 平台网关（createPlatformTransport）；null 时只用本地规则且不上报
   * @param {number} [options.maxRounds]
   * @param {string} [options.persona] 助手名称（如“AI小新”），写入 system prompt 用于自称与自我介绍
   */
  constructor({ transport = null, maxRounds = DEFAULT_MAX_ROUNDS, persona = "" } = {}) {
    this.transport = transport;
    this.maxRounds = maxRounds;
    this.persona = String(persona || "").trim();
    this.ctx = createToolContext();
    this.history = [];
    this.mode = null; // "llm" | "local"
    this.model = null;
    this.sessionId = null;
    this.sessionPromise = null;
  }

  /** 确保平台会话存在；平台不可达时返回 null（本地模式且不记录） */
  async ensureSession() {
    if (!this.transport) return null;
    if (this.sessionId) return this.sessionId;
    if (!this.sessionPromise) {
      this.sessionPromise = this.transport
        .startSession()
        .then((session) => {
          this.sessionId = session.sessionId;
          this.llmReady = Boolean(session.llm && session.llm.ready);
          this.model = (session.llm && session.llm.model) || null;
          return this.sessionId;
        })
        .catch((error) => {
          console.warn("[Agent] 无法建立平台会话，使用本地规则且不记录：", errorText(error));
          this.llmReady = false;
          return null;
        })
        .finally(() => {
          this.sessionPromise = null;
        });
    }
    return this.sessionPromise;
  }

  async detectMode() {
    if (this.mode) return this.mode;
    await this.ensureSession();
    this.mode = this.sessionId && this.llmReady ? "llm" : "local";
    return this.mode;
  }

  /** 新对话：清空上下文与历史，下一次提问开启新的会话记录 */
  reset() {
    this.history = [];
    this.ctx = createToolContext();
    this.sessionId = null;
  }

  /** 网关配置变更后重新探测模式 */
  resetMode() {
    this.mode = null;
    this.sessionId = null;
  }

  /**
   * @returns {Promise<{ turnId: string, reply: string, steps: object[], mode: string, outcome: string, recorded: boolean, error?: boolean }>}
   */
  /**
   * @param {string} text
   * @param {{ onStep?: (step: any) => void, signal?: AbortSignal }} [options]
   */
  async ask(text, { onStep = (step) => {}, signal = undefined } = {}) {
    const question = String(text || "").trim();
    const turnId = uuid();
    const started = Date.now();
    const mode = await this.detectMode();
    const steps = [];
    const track = (step) => {
      steps.push(step);
      try {
        onStep(step);
      } catch (e) {
        console.error("[Agent] onStep 回调异常", e);
      }
    };
    let result;
    if (mode === "llm") {
      try {
        result = await this.askLLM(question, turnId, track, signal);
      } catch (error) {
        if (isAbort(error)) {
          await this.record({ turnId, question, reply: "（用户取消）", mode, outcome: "cancelled", rounds: 0, steps, started });
          throw error;
        }
        if (steps.length) {
          // 已执行过工具时不再降级，避免重复操作场景
          result = { reply: `大模型调用中断：${error.message}。已完成 ${steps.length} 步操作。`, mode: "llm", outcome: "error", rounds: 0, error: errorText(error) };
        } else {
          console.warn("[Agent] LLM 调用失败，降级为本地规划：", error);
          const local = await this.askLocal(question, track);
          result = { ...local, reply: `${local.reply}\n（大模型不可用：${error.message}，已使用本地规则）`, error: errorText(error) };
        }
      }
    } else {
      result = await this.askLocal(question, track);
    }
    this.remember(question, result.reply, steps);
    const recorded = await this.record({ turnId, question, steps, started, ...result });
    return { turnId, reply: result.reply, steps, mode: result.mode, outcome: result.outcome, recorded, ...(result.outcome === "error" ? { error: true } : {}) };
  }

  async runTool(name, args, track) {
    const t0 = Date.now();
    const { ok, result, sdkCalls = [] } = args && args.__invalidJson ? { ok: false, result: { error: "参数不是合法 JSON，请重新生成" }, sdkCalls: [] } : await executeTool(name, args, this.ctx);
    const step = { name, args, ok, result, ms: Date.now() - t0, sdkCalls };
    track(step);
    return step;
  }

  async askLocal(text, track) {
    const plan = planLocally(text, this.ctx);
    const steps = [];
    for (const call of plan.calls) {
      const step = await this.runTool(call.name, call.args, track);
      steps.push(step);
      if (!step.ok) break;
      if (plan.stopWhenEmpty && call.name === "query_entities" && !step.result.total) break;
    }
    const failed = steps.some((s) => !s.ok);
    return { reply: summarizeLocally(plan, steps), mode: "local", outcome: failed ? "error" : "completed", rounds: 0 };
  }

  async askLLM(text, turnId, track, signal) {
    const messages = [{ role: "system", content: systemPrompt(this.ctx, this.persona) }, ...this.history, { role: "user", content: text }];
    const steps = [];
    const tools = getOpenAITools();
    for (let round = 0; round < this.maxRounds; round++) {
      const { message } = await this.transport.chat({ sessionId: this.sessionId, turnId, messages, tools }, signal);
      // 部分兼容接口在有 tool_calls 时返回 content: null，回传时需保持为字符串
      messages.push({ ...message, content: message.content || "" });
      const calls = message.tool_calls || [];
      if (!calls.length) {
        return { reply: message.content || "完成。", mode: "llm", outcome: "completed", rounds: round + 1 };
      }
      for (const call of calls) {
        if (signal && signal.aborted) throw Object.assign(new Error("已取消"), { name: "AbortError" });
        const name = call.function && call.function.name;
        const step = await this.runTool(name, parseArgs(call.function && call.function.arguments), track);
        steps.push(step);
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(step.result) });
      }
    }
    const done = steps.filter((s) => s.ok).map(describeStep);
    const failed = steps.filter((s) => !s.ok).length;
    const unique = Array.from(new Set(done));
    const reply =
      `操作步骤过多（${this.maxRounds} 轮、${steps.length} 步），已停止。` +
      (unique.length ? `已完成：${unique.slice(0, 6).join("；")}${unique.length > 6 ? " 等" : ""}。` : "") +
      (failed ? `其中 ${failed} 步失败。` : "") +
      "可以把需求拆成更小的步骤，或换一种说法再试。";
    return { reply, mode: "llm", outcome: "truncated", rounds: this.maxRounds };
  }

  // 历史保留用户/助手文本 + 关键执行摘要（id、数量、错误），以便多轮引用；完整工具结果不进历史，控制上下文体积
  remember(user, assistant, steps) {
    const note = memo(steps);
    this.history.push({ role: "user", content: user }, { role: "assistant", content: note ? `${assistant}\n${note}` : assistant });
    if (this.history.length > HISTORY_LIMIT) this.history.splice(0, this.history.length - HISTORY_LIMIT);
  }

  /** @param {any} entry */
  async record({ turnId, question, reply, mode, outcome, rounds, steps, started, error }) {
    if (!this.transport || !this.sessionId) return false;
    try {
      await this.transport.recordTurn({
        sessionId: this.sessionId,
        turnId,
        question: question.slice(0, 8000),
        reply: String(reply || "").slice(0, 8000),
        mode,
        outcome,
        rounds: rounds || 0,
        durationMs: Math.max(0, Date.now() - started),
        steps: steps.slice(0, 200).map((s) => ({ name: String(s.name || "unknown").slice(0, 80), args: s.args, ok: s.ok, result: s.result, ms: s.ms, sdkCalls: (s.sdkCalls || []).slice(0, 100) })),
        ...(error ? { error: String(error).slice(0, 2000) } : {}),
      });
      return true;
    } catch (e) {
      console.warn("[Agent] 对话记录上报失败：", errorText(e));
      return false;
    }
  }

  /**
   * 用户对某一轮结果的评价。rating: "satisfied" | "partial" | "unsatisfied" | null（撤销）
   * reasons: ["not_executed","wrong_result","misunderstood","incomplete","slow","other"] 的子集
   */
  /** @param {string} turnId @param {{ rating?: string | null, reasons?: string[], comment?: string }} [feedback] */
  async feedback(turnId, { rating = null, reasons = [], comment = "" } = {}) {
    if (!this.transport) throw new Error("未连接平台，无法提交评价");
    return this.transport.feedback(turnId, { rating: rating || null, reasons, comment: String(comment || "").slice(0, 1000) });
  }
}
