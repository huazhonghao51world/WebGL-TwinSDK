import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS package with hand-written declarations in src/index.d.ts
import { createSceneAgent, describeStep } from '../packages/agent/src/index.js';

function fakeViewer() {
  const doc = {
    sceneId: 'line-a', sceneRevision: 'r1', bookmarks: [],
    entities: [
      { entityId: 'device-0002', kind: 'model', name: 'Pump 2', material: { color: '#1677ff' }, transform: { position: [0, 0, 0] } },
      { entityId: 'disney', kind: 'model', name: '迪士尼', material: { color: '#888888' }, transform: { position: [20, 0, 0] } },
    ],
  };
  const boxes: Record<string, { eid: string; min: number[]; max: number[]; center: number[]; size: number[] }> = {
    'device-0002': { eid: 'device-0002', min: [-1, 0, -1], max: [1, 2, 1], center: [0, 1, 0], size: [2, 2, 2] },
    disney: { eid: 'disney', min: [10, 0, -10], max: [30, 20, 10], center: [20, 10, 0], size: [20, 20, 20] },
  };
  let seq = 0;
  const added: unknown[] = [];
  return {
    added,
    scene: {
      getRevision: () => 'r1',
      getDocument: () => doc,
      getBoundingBox: (ids: string[]) => ids.map(id => boxes[id]).filter(Boolean),
      getByEids: (ids: string[]) => ids.map(() => ({ toJSON: () => ({ location: [0, 0, 0], rotator: { pitch: 0, yaw: 0, roll: 0 }, scale3d: [1, 1, 1], bVisible: true }) })),
      add: async (items: unknown[]) => { added.push(...items); return items.map(() => ({ eid: `cov-${++seq}` })); },
      clearByEntityName: async () => 0,
      getByEntityName: () => [],
      setEntityHighlight: vi.fn(),
      setEntityOutline: vi.fn(),
    },
    motion: { moveAlongPath: vi.fn(), stop: vi.fn(async () => undefined), stopAll: vi.fn(async () => undefined), list: () => [] },
  };
}

function scriptedTransport(script: Array<Record<string, unknown>>) {
  const turns: Array<Record<string, any>> = [];
  const chats: Array<Record<string, any>> = [];
  const feedbacks: unknown[] = [];
  return {
    turns, chats, feedbacks,
    startSession: vi.fn(async () => ({ sessionId: '11111111-1111-4111-8111-111111111111', llm: { ready: true, model: 'm1' } })),
    chat: async (body: Record<string, any>) => { chats.push(structuredClone(body)); return { message: script.length > 1 ? script.shift() : script[0] }; },
    recordTurn: async (body: Record<string, any>) => { turns.push(body); return { turnId: body.turnId }; },
    feedback: async (turnId: string, body: unknown) => { feedbacks.push({ turnId, body }); return { turnId }; },
  };
}
const call = (name: string, args: unknown, id = name) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

describe('scene agent runtime (@twin/web-sdk/agent)', () => {
  it('circles a building in one call, records the turn and lets the next turn reuse the path id', async () => {
    const viewer = fakeViewer();
    const transport = scriptedTransport([
      call('move_along_path', { entity: 'Pump 2', aroundEntity: '迪士尼', margin: 2 }),
      { role: 'assistant', content: '已让 Pump 2 绕迪士尼循环巡航。' },
    ]);
    const agent = createSceneAgent({ viewer, transport });
    const steps: unknown[] = [];
    const answer = await agent.ask('让泵2绕迪士尼巡航一圈', { onStep: step => steps.push(step) });
    expect(answer).toMatchObject({ mode: 'llm', outcome: 'completed', recorded: true, reply: '已让 Pump 2 绕迪士尼循环巡航。' });
    expect(steps).toHaveLength(1);
    const motion = viewer.motion.moveAlongPath.mock.calls[0][0];
    expect(motion).toMatchObject({ entity: 'device-0002', path: 'cov-1', bLoop: true, turnAlong: true });
    const path = (viewer.added[0] as { polyline: { coordinates: number[][] } }).polyline.coordinates;
    expect(path).toHaveLength(5);
    expect(path[0]).toEqual(path[4]);
    // Ring = disney box expanded by margin 2 + half the pump footprint (1) → x from 7 to 33.
    expect(Math.min(...path.map(p => p[0]))).toBe(7);
    expect(Math.max(...path.map(p => p[0]))).toBe(33);
    expect(describeStep(answer.steps[0])).toContain('绕 迪士尼');

    const [turn] = transport.turns;
    expect(turn).toMatchObject({ turnId: answer.turnId, outcome: 'completed', mode: 'llm', question: '让泵2绕迪士尼巡航一圈' });
    expect(turn.steps[0]).toMatchObject({ name: 'move_along_path', ok: true, result: { pathId: 'cov-1', loop: true } });
    // The real SDK calls made by the executor are recorded with their arguments.
    const sdkCalls = turn.steps[0].sdkCalls as Array<{ api: string; args: unknown[]; ok: boolean }>;
    expect(sdkCalls.map(call => call.api)).toEqual(expect.arrayContaining(['scene.getByEids', 'scene.getBoundingBox', 'scene.add', 'motion.moveAlongPath']));
    expect(sdkCalls.find(call => call.api === 'motion.moveAlongPath')).toMatchObject({ ok: true, args: [{ entity: 'device-0002', path: 'cov-1', bLoop: true, turnAlong: true }] });
    expect(sdkCalls.every(call => typeof (call as { ms?: number }).ms === 'number')).toBe(true);
    expect(transport.chats.every(chat => chat.turnId === answer.turnId)).toBe(true);

    await agent.feedback(answer.turnId, { rating: 'partial', reasons: ['incomplete'], comment: '速度太快' });
    expect(transport.feedbacks).toEqual([{ turnId: answer.turnId, body: { rating: 'partial', reasons: ['incomplete'], comment: '速度太快' } }]);

    // Next turn: system prompt lists the registered path and the history carries the executed-step memo.
    transport.chats.length = 0;
    const follow = scriptedTransport([{ role: 'assistant', content: '好的' }]);
    agent.transport = follow;
    await agent.ask('刚才那条路线多长？');
    const messages = follow.chats[0].messages;
    expect(messages[0].content).toContain('"id":"cov-1"');
    expect(messages[0].content).toContain('"movingEntity":"Pump 2"');
    expect(messages.find((m: { role: string; content: string }) => m.role === 'assistant').content).toContain('"pathId":"cov-1"');
    agent.dispose();
  });

  it('reports what was done when the round limit is hit, and labels highlight removal correctly', async () => {
    const viewer = fakeViewer();
    const transport = scriptedTransport([call('highlight_entities', { entities: ['Pump 2'], enable: false })]);
    const agent = createSceneAgent({ viewer, transport, maxRounds: 3 });
    const answer = await agent.ask('一直取消高亮');
    expect(answer.outcome).toBe('truncated');
    expect(answer.reply).toContain('已完成：取消高亮 1 个');
    expect(transport.turns[0]).toMatchObject({ outcome: 'truncated', rounds: 3 });
    expect(transport.turns[0].steps).toHaveLength(3);
    agent.dispose();
  });

  it('falls back to local rules without recording when the platform is unreachable', async () => {
    const viewer = fakeViewer();
    const transport = { ...scriptedTransport([]), startSession: vi.fn(async () => { throw new Error('offline'); }) };
    const agent = createSceneAgent({ viewer, transport });
    const answer = await agent.ask('案例里有哪些设备');
    expect(answer).toMatchObject({ mode: 'local', recorded: false });
    expect(answer.reply).toContain('2 个设备');
    agent.dispose();
  });
});
