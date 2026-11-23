import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { PlatformStore } from '../services/platform/src/store.js';
import { createPlatformApp } from '../services/platform/src/app.js';
import { DeliveryService } from '../services/platform/src/delivery.js';
import { AgentService } from '../services/platform/src/agent.js';
import { accountsOf } from './support.js';

const origin = 'http://10.0.0.8:3666';
let directory: string;
let store: PlatformStore;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'twin-agent-test-')); store = new PlatformStore(directory); });
afterEach(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });

function setup(fetchImpl?: (url: string, init: RequestInit) => Promise<Response>) {
  const keys = { admin: randomBytes(24).toString('hex'), editor: randomBytes(24).toString('hex'), viewer: randomBytes(24).toString('hex') };
  const delivery = new DeliveryService([
    { code: 'TWN-TEST-0001', sceneId: 'test-scene', name: '', allowedOrigins: [origin], expiresAt: null, enabled: true },
    { code: 'TWN-TEST-0002', sceneId: 'other-scene', name: '', allowedOrigins: ['*'], expiresAt: null, enabled: true },
  ], 'test-secret');
  const calls: Array<{ url: string; body: unknown; authorization?: string }> = [];
  const agent = new AgentService(store.db, {
    fetch: async (url, init) => {
      calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null, authorization: (init.headers as Record<string, string>).authorization });
      if (fetchImpl) return fetchImpl(url, init);
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '已定位 2 个设备' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 15 },
      }), { status: 200 });
    },
  });
  const app = createPlatformApp(store, accountsOf(keys), { delivery, agent });
  const login = async (key: string) => String((await app.inject({ method: 'POST', url: '/api/session', payload: { username: (Object.keys(keys) as Array<keyof typeof keys>).find(role => keys[role] === key), password: key } })).headers['set-cookie']).split(';')[0];
  const token = async (code = 'TWN-TEST-0001', from = origin) => `Bearer ${delivery.issue(code, from, '127.0.0.1').token}`;
  return { app, keys, calls, login, token };
}

describe('scene agent backend', () => {
  it('proxies the model, records turns and feedback, and reports them to the management API', async () => {
    const { app, keys, calls, login, token } = setup();
    try {
      const authorization = await token();
      const headers = { origin, host: '10.0.0.2:5184', authorization };
      const notReady = (await app.inject({ method: 'POST', url: '/api/delivery/agent/sessions', headers, payload: { sdkVersion: '0.2.0' } })).json();
      expect(notReady.llm).toEqual({ ready: false, model: null });
      const unconfigured = await app.inject({ method: 'POST', url: '/api/delivery/agent/chat', headers, payload: { sessionId: notReady.sessionId, turnId: randomUUID(), messages: [{ role: 'user', content: 'hi' }] } });
      expect(unconfigured.statusCode).toBe(422);

      const admin = await login(keys.admin);
      const editor = await login(keys.editor);
      expect((await app.inject({ method: 'PUT', url: '/api/agent/config', headers: { cookie: editor }, payload: { baseUrl: 'https://llm.invalid/v1', model: 'm1' } })).statusCode).toBe(403);
      const saved = await app.inject({ method: 'PUT', url: '/api/agent/config', headers: { cookie: admin }, payload: { baseUrl: 'https://llm.invalid/v1/', model: 'm1', apiKey: 'sk-test-123456' } });
      expect(saved.json()).toMatchObject({ baseUrl: 'https://llm.invalid/v1', model: 'm1', hasKey: true, keyMasked: 'sk-…3456', ready: true });
      expect(JSON.stringify(saved.json())).not.toContain('sk-test-123456');

      const preflight = await app.inject({ method: 'OPTIONS', url: '/api/delivery/agent/chat', headers: { origin, 'access-control-request-method': 'POST' } });
      expect(preflight.statusCode).toBe(204);
      const { sessionId, llm } = (await app.inject({ method: 'POST', url: '/api/delivery/agent/sessions', headers, payload: { sdkVersion: '0.2.0', client: 'vitest' } })).json();
      expect(llm).toEqual({ ready: true, model: 'm1' });
      const turnId = randomUUID();
      const chat = await app.inject({ method: 'POST', url: '/api/delivery/agent/chat', headers, payload: {
        sessionId, turnId, messages: [{ role: 'user', content: '查看蓝色设备' }], tools: [{ type: 'function', function: { name: 'query_entities' } }],
      } });
      expect(chat.statusCode).toBe(200);
      expect(chat.json()).toMatchObject({ message: { role: 'assistant', content: '已定位 2 个设备' }, usage: { promptTokens: 120, completionTokens: 15 } });
      expect(calls[0]).toMatchObject({ url: 'https://llm.invalid/v1/chat/completions', authorization: 'Bearer sk-test-123456', body: { model: 'm1', tool_choice: 'auto', reasoning_effort: 'none' } });

      const recorded = await app.inject({ method: 'POST', url: '/api/delivery/agent/turns', headers, payload: {
        sessionId, turnId, question: '查看蓝色设备', reply: '已定位 2 个设备', mode: 'llm', outcome: 'completed', rounds: 2, durationMs: 1800,
        steps: [
          { name: 'locate_entities', args: { color: '蓝' }, ok: true, result: { total: 2, big: 'x'.repeat(10000) }, sdkCalls: [{ api: 'scene.getBoundingBox', args: [['device-0001']], ok: true, ms: 0.4, depth: 0, result: [{ eid: 'device-0001' }] }] },
          { name: 'focus_entities', ok: false, result: { error: 'boom' }, sdkCalls: [{ api: 'camera.focus', args: [['device-0001'], 1200], ok: false, ms: 3, error: 'boom' }] },
        ],
      } });
      expect(recorded.json()).toEqual({ turnId, seq: 1 });
      const feedback = await app.inject({ method: 'POST', url: `/api/delivery/agent/turns/${turnId}/feedback`, headers, payload: { rating: 'unsatisfied', reasons: ['wrong_result'], comment: '颜色不对' } });
      expect(feedback.json()).toEqual({ turnId, rating: 'unsatisfied' });

      // Another delivery code cannot read or rate this session.
      const foreign = { origin, authorization: await token('TWN-TEST-0002') };
      expect((await app.inject({ method: 'POST', url: `/api/delivery/agent/turns/${turnId}/feedback`, headers: foreign, payload: { rating: 'satisfied' } })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: '/api/delivery/agent/chat', headers: foreign, payload: { sessionId, turnId, messages: [{ role: 'user', content: 'x' }] } })).statusCode).toBe(404);
      // Delivery tokens never unlock the management API.
      expect((await app.inject({ method: 'GET', url: '/api/agent/turns', headers: { authorization } })).statusCode).toBe(401);

      const list = (await app.inject({ method: 'GET', url: '/api/agent/turns?rating=unsatisfied', headers: { cookie: editor } })).json();
      expect(list.total).toBe(1);
      expect(list.items[0]).toMatchObject({
        id: turnId, sceneId: 'test-scene', deliveryCode: 'TWN-TEST-0001', model: 'm1', llmCalls: 1, promptTokens: 120, completionTokens: 15,
        stepCount: 2, failedSteps: 1, tools: ['locate_entities', 'focus_entities'], rating: 'unsatisfied', ratingReasons: ['wrong_result'], ratingComment: '颜色不对',
      });
      expect((await app.inject({ method: 'GET', url: '/api/agent/turns?api=camera.focus', headers: { cookie: editor } })).json().total).toBe(1);
      expect((await app.inject({ method: 'GET', url: '/api/agent/turns?api=scene.add', headers: { cookie: editor } })).json().total).toBe(0);
      const reviewed = (await app.inject({ method: 'POST', url: `/api/agent/turns/${turnId}/review`, headers: { cookie: editor }, payload: { review: 'failed', note: '高亮色误导' } })).json();
      expect(reviewed).toMatchObject({ review: 'failed', reviewNote: '高亮色误导', calls: [{ status: 'ok', promptTokens: 120 }] });
      expect(reviewed.steps[0].result).toMatchObject({ truncated: true });
      expect((await app.inject({ method: 'GET', url: '/api/agent/turns?tool=focus_entities&review=failed', headers: { cookie: editor } })).json().total).toBe(1);
      expect((await app.inject({ method: 'GET', url: '/api/agent/turns?review=none', headers: { cookie: editor } })).json().total).toBe(0);

      const stats = (await app.inject({ method: 'GET', url: '/api/agent/stats', headers: { cookie: editor } })).json();
      expect(stats).toMatchObject({
        turns: 1, sessions: 1, rated: 1, reviewed: 1, satisfactionRate: 0, achievementRate: 0, completionRate: 1,
        reasons: { wrong_result: 1 }, tokens: { prompt: 120, completion: 15, llmCalls: 1 },
      });
      expect(stats.tools).toContainEqual({ name: 'focus_entities', calls: 1, failures: 1 });
      expect(stats.sdkApis).toContainEqual({ api: 'camera.focus', calls: 1, failures: 1, tools: ['focus_entities'] });
      expect(reviewed.steps[1].sdkCalls[0]).toMatchObject({ api: 'camera.focus', ok: false, error: 'boom' });
      const session = (await app.inject({ method: 'GET', url: `/api/agent/sessions/${sessionId}`, headers: { cookie: editor } })).json();
      expect(session).toMatchObject({ client: 'vitest', sdkVersion: '0.2.0', origin, turnCount: 1, turns: [{ id: turnId }] });
      const exported = await app.inject({ method: 'GET', url: '/api/agent/export', headers: { cookie: editor } });
      expect(exported.headers['content-type']).toContain('ndjson');
      expect(JSON.parse(exported.body.trim()).steps).toHaveLength(2);

      // Re-recording the same turn updates it instead of duplicating it.
      await app.inject({ method: 'POST', url: '/api/delivery/agent/turns', headers, payload: { sessionId, turnId, question: '查看蓝色设备', reply: '更新', mode: 'llm', outcome: 'completed' } });
      expect((await app.inject({ method: 'GET', url: '/api/agent/turns', headers: { cookie: editor } })).json()).toMatchObject({ total: 1, items: [{ reply: '更新', seq: 1 }] });
    } finally { await app.close(); }
  });

  it('records upstream failures and survives restarts', async () => {
    const { app, keys, login, token } = setup(async () => new Response('rate limited', { status: 429 }));
    try {
      const admin = await login(keys.admin);
      await app.inject({ method: 'PUT', url: '/api/agent/config', headers: { cookie: admin }, payload: { baseUrl: 'https://llm.invalid/v1', model: 'm1' } });
      const headers = { origin, authorization: await token() };
      const { sessionId } = (await app.inject({ method: 'POST', url: '/api/delivery/agent/sessions', headers, payload: {} })).json();
      const turnId = randomUUID();
      const failed = await app.inject({ method: 'POST', url: '/api/delivery/agent/chat', headers, payload: { sessionId, turnId, messages: [{ role: 'user', content: 'x' }] } });
      expect(failed.statusCode).toBe(502);
      expect(failed.json()).toMatchObject({ code: 'E_UPSTREAM' });
      await app.inject({ method: 'POST', url: '/api/delivery/agent/turns', headers, payload: { sessionId, turnId, question: 'x', reply: '大模型调用失败', mode: 'llm', outcome: 'error', error: 'E_UPSTREAM' } });
    } finally { await app.close(); }
    store.close();
    store = new PlatformStore(directory);
    const reopened = new AgentService(store.db);
    expect(reopened.publicConfig()).toMatchObject({ model: 'm1', ready: true });
    expect(reopened.stats({})).toMatchObject({ turns: 1, outcomes: { error: 1 }, completionRate: 0 });
    expect(reopened.turns({ outcome: 'error' }).items[0].llmCalls).toBe(1);
  });

  it('writes debug-console code, records it as a codegen turn and tracks keep / run / feedback', async () => {
    const { app, keys, calls, login } = setup(async () => new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: '依次聚焦全部业务实体。\n```js\nconst dsl = sdk.createDslSession(viewer);\nreturn dsl.entities().length;\n```' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 900, completion_tokens: 40 },
    }), { status: 200 }));
    try {
      const admin = await login(keys.admin);
      const editor = await login(keys.editor);
      expect((await app.inject({ method: 'POST', url: '/api/agent/codegen', headers: { cookie: editor }, payload: { sceneId: 'factory-dsl', prompt: '聚焦' } })).json()).toMatchObject({ code: 'E_CAPABILITY_UNAVAILABLE' });
      await app.inject({ method: 'PUT', url: '/api/agent/config', headers: { cookie: admin }, payload: { baseUrl: 'https://llm.invalid/v1', model: 'm1' } });
      const generated = await app.inject({ method: 'POST', url: '/api/agent/codegen', headers: { cookie: editor }, payload: {
        sceneId: 'factory-dsl', prompt: '依次聚焦所有业务实体', code: 'return 1;', modify: true, context: '案例 ID：factory-dsl', reference: '- viewer.camera.focus(target)',
      } });
      expect(generated.statusCode).toBe(200);
      const body = generated.json();
      expect(body).toMatchObject({ code: 'const dsl = sdk.createDslSession(viewer);\nreturn dsl.entities().length;', explanation: '依次聚焦全部业务实体。', model: 'm1' });
      const sent = calls.at(-1)!.body as { messages: Array<{ role: string; content: string }> };
      expect(sent.messages[0].content).toContain('API 参考');
      expect(sent.messages[0].content).toContain('viewer.camera.focus(target)');
      expect(sent.messages[1].content).toContain('return 1;');
      for (const action of [{ action: 'edit' }, { action: 'run', ok: false, error: 'E_ENTITY_NOT_FOUND' }, { action: 'run', ok: true, durationMs: 120 }]) {
        expect((await app.inject({ method: 'POST', url: `/api/agent/codegen/${body.turnId}/events`, headers: { cookie: editor }, payload: action })).statusCode).toBe(200);
      }
      await app.inject({ method: 'POST', url: `/api/agent/codegen/${body.turnId}/feedback`, headers: { cookie: editor }, payload: { rating: 'satisfied' } });
      // Another account cannot touch this record.
      expect((await app.inject({ method: 'POST', url: `/api/agent/codegen/${body.turnId}/feedback`, headers: { cookie: admin }, payload: { rating: null } })).statusCode).toBe(404);
      const detail = (await app.inject({ method: 'GET', url: `/api/agent/turns/${body.turnId}`, headers: { cookie: editor } })).json();
      expect(detail).toMatchObject({ kind: 'codegen', rating: 'satisfied', outcome: 'completed', promptTokens: 900, stepCount: 4, failedSteps: 1 });
      expect(detail.steps.map((step: { name: string }) => step.name)).toEqual(['generate_code', 'code_edit', 'code_run', 'code_run']);
      const stats = (await app.inject({ method: 'GET', url: '/api/agent/stats', headers: { cookie: editor } })).json();
      expect(stats.kinds).toEqual({ scene: 0, codegen: 1 });
      expect((await app.inject({ method: 'GET', url: '/api/agent/turns?kind=scene', headers: { cookie: editor } })).json().total).toBe(0);
      expect((await app.inject({ method: 'GET', url: '/api/agent/sessions?kind=codegen', headers: { cookie: editor } })).json()).toMatchObject({ total: 1, items: [{ client: 'editor-codegen', sceneId: 'factory-dsl' }] });
    } finally { await app.close(); }
  });
});
