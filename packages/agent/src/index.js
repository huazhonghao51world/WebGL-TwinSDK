import { bindCustomApi, bindViewer } from "./host.js";
import { invalidateCatalog } from "./catalog.js";
import { SceneAgent, uuid } from "./runtime.js";
import { createPlatformTransport } from "./transport.js";

export { SceneAgent, uuid } from "./runtime.js";
export { createPlatformTransport } from "./transport.js";
export { executeTool, createToolContext, TOOL_DEFINITIONS, OPENAI_TOOLS, AGENT_TAG, describeObjects, getOpenAITools, customToolDefinitions } from "./tools.js";
export { invalidateCatalog, getCatalog, getSceneSummary } from "./catalog.js";
export { describeStep, STEP_LABELS, RATING_OPTIONS, REASON_OPTIONS } from "./labels.js";
export { SCENARIOS, runAgentScenarios } from "./selfTest.js";

// __WEB_SDK_VERSION__ is replaced by esbuild when building @twin/web-sdk (see src/globals.d.ts)
export const AGENT_VERSION = typeof __WEB_SDK_VERSION__ !== "undefined" ? __WEB_SDK_VERSION__ : "dev";

/**
 * 创建场景 AI 助手。
 *   const agent = createSceneAgent({ app });               // app = await createTwinApp(...)
 *   const { turnId, reply, steps } = await agent.ask("我要查看蓝色设备", { onStep });
 *   await agent.feedback(turnId, { rating: "unsatisfied", reasons: ["wrong_result"], comment: "…" });
 *
 * 不传 app 时可用 { viewer, client } 或 { getViewer, transport }；transport: null 表示仅本地规则、不上报。
 */
export function createSceneAgent(options = {}) {
  const { app, viewer, client, getViewer, customApi, clientName = "", maxRounds, persona } = options;
  const resolve = getViewer || (() => (app ? app.viewer : viewer));
  bindViewer(resolve);
  bindCustomApi(typeof customApi === "function" ? customApi : () => customApi || (app && app.customApi) || null);
  invalidateCatalog();
  const deliveryClient = client || (app && app.client);
  const transport =
    options.transport !== undefined
      ? options.transport
      : deliveryClient
        ? createPlatformTransport(deliveryClient, { sdkVersion: AGENT_VERSION, clientName, sceneRevision: () => (app && app.scene ? app.scene.revision : "") })
        : null;
  const agent = /** @type {any} */ (new SceneAgent({ transport, maxRounds, persona }));
  const offs = [];
  if (app && app.events && typeof app.events.on === "function") offs.push(app.events.on("app.updated", () => invalidateCatalog()));
  agent.invalidateCatalog = invalidateCatalog;
  agent.dispose = () => {
    offs.splice(0).forEach((off) => typeof off === "function" && off());
    bindViewer(null);
    bindCustomApi(null);
  };
  agent.newTurnId = uuid;
  return agent;
}
