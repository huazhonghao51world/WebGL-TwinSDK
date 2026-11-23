/**
 * 平台网关：所有请求走交付码换取的 Bearer 令牌（DeliveryClient.request），大模型 Key 只保存在平台。
 *   POST /delivery/agent/sessions            开启会话
 *   POST /delivery/agent/chat                代理一次大模型调用（平台记录 token 用量与耗时）
 *   POST /delivery/agent/turns               上报一轮结果
 *   POST /delivery/agent/turns/:id/feedback  用户评价
 */
/** @param {any} client @param {{ sdkVersion?: string, clientName?: string, sceneRevision?: string | (() => string) }} [options] */
export function createPlatformTransport(client, { sdkVersion = "", clientName = "", sceneRevision = undefined } = {}) {
  if (!client || typeof client.request !== "function") throw new Error("createPlatformTransport 需要 TwinApp.client（@twin/web-sdk ≥ 0.2.0）");
  return {
    startSession() {
      const revision = typeof sceneRevision === "function" ? sceneRevision() : sceneRevision;
      return client.request("/delivery/agent/sessions", {
        body: { sdkVersion: String(sdkVersion).slice(0, 40), ...(revision ? { sceneRevision: String(revision).slice(0, 120) } : {}), ...(clientName ? { client: String(clientName).slice(0, 200) } : {}) },
      });
    },
    chat(body, signal) {
      return client.request("/delivery/agent/chat", { body, signal });
    },
    recordTurn(body) {
      return client.request("/delivery/agent/turns", { body });
    },
    feedback(turnId, body) {
      return client.request(`/delivery/agent/turns/${encodeURIComponent(turnId)}/feedback`, { body });
    },
  };
}
