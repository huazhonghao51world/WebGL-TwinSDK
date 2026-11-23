import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
// @ts-expect-error plain JS package with hand-written declarations in src/index.d.ts
import { createSceneAgent, getOpenAITools } from '../packages/agent/src/index.js';

/** Minimal lighthouse-factory: one container model, business devices as semantic nodes, lighthouse-kit customApi. */
function lighthouse() {
  const node = (id: string, name: string, kind: string, parentId: string | null, tags: string[], nodeKey: string, extra: Record<string, unknown> = {}) =>
    ({ id, name, kind, parentId, tags, ref: { entityId: 'factory', nodeKey }, capabilities: [], ...extra });
  const doc = {
    sceneId: 'lighthouse-factory', sceneRevision: 'r1',
    bookmarks: [
      { id: 'overview', name: '厂区全景', position: [60, 40, 60], target: [0, 0, 0] },
      { id: 'cnc', name: '加工单元', position: [10, 6, 10], target: [2, 1, 0] },
    ],
    entities: [{ entityId: 'factory', kind: 'model', name: 'factory', customData: { dslModel: true }, transform: { position: [0, 0, 0] } }],
    semantics: {
      entities: [
        node('ws', '主厂房（智能加工车间）', 'building', null, ['building'], 'ws'),
        node('line-a', '智能加工产线 A', 'production-line', 'ws', ['line'], 'line-a'),
        node('CNC-01', '立式加工中心 #1', 'equipment.cnc', 'line-a', ['equipment', 'data-driven', 'core', 'explodable'], 'cnc01', { businessId: 'CNC-01' }),
        node('CNC-02', '立式加工中心 #2', 'equipment.cnc', 'line-a', ['equipment', 'data-driven', 'core', 'explodable'], 'cnc02', { businessId: 'CNC-02' }),
        node('AGV-01', '潜伏式 AGV #1', 'logistics.agv', 'ws', ['equipment', 'data-driven'], 'agv01', { businessId: 'AGV-01' }),
        node('ug-water', '地下循环水管', 'system.pipe', 'ws', ['hidden', 'pipe'], 'ug-water'),
      ],
    },
  };
  const objects: Record<string, THREE.Object3D> = {};
  const place = (key: string, x: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    mesh.position.set(x, 1, 0);
    mesh.updateMatrixWorld(true);
    objects[key] = mesh;
  };
  ['ws', 'line-a', 'cnc01', 'cnc02', 'agv01', 'ug-water'].forEach((key, i) => place(key, i * 5));
  const hidden: Array<{ entityId: string; nodeKey: string }> = [];
  const viewer = {
    scene: {
      getRevision: () => 'r1',
      getDocument: () => doc,
      getBoundingBox: () => [],
      getByEids: () => [],
      add: vi.fn(async (items: unknown[]) => items.map((_, i) => ({ eid: `cov-${i}` }))),
      clearByEntityName: vi.fn(async () => 0),
      getByEntityName: () => [],
      setEntityHighlight: vi.fn(),
      setEntityOutline: vi.fn(),
      setVisible: vi.fn(async () => undefined),
    },
    extensions: {
      THREE,
      getObject: (ref: { nodeKey: string }) => objects[ref.nodeKey],
      setNodeColor: vi.fn(),
      clearNodeColors: vi.fn(),
    },
    hierarchy: {
      getHiddenNodes: () => hidden.slice(),
      setNodeVisible: vi.fn((refs: typeof hidden, visible: boolean) => { if (!visible) hidden.push(...refs); }),
      showAllNodes: vi.fn(() => { hidden.length = 0; }),
    },
    outline: { set: vi.fn(), remove: vi.fn() },
    selection: { set: vi.fn() },
    camera: {
      focus: vi.fn(async () => undefined),
      flyTo: vi.fn(async () => undefined),
      getPose: () => ({ id: 'current', name: '', position: [20, 20, 20], target: [0, 0, 0] }),
      getMode: () => ({ mode: 'RTS' }),
      resetPose: vi.fn(async () => undefined),
    },
    motion: { stopAll: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), moveAlongPath: vi.fn(), list: () => [] },
    animations: { stop: vi.fn() },
    clipping: { clear: vi.fn() },
    environment: { reset: vi.fn() },
  };
  const meta = (name: string, params: Array<Record<string, unknown>> = []) => ({ featureId: `lighthouse-kit.${name}`, version: 1, name, title: name, description: '', category: '灯塔', params, returns: '' });
  const functions = [
    meta('explodeDevice', [{ name: 'id', type: 'string', required: true, description: 'CNC-01 / CNC-02' }, { name: 'factor', type: 'number', description: '展开系数', default: 1 }]),
    meta('xray', [{ name: 'mode', type: 'string', required: true, description: 'off | building | underground' }]),
    meta('raiseAlarm', [{ name: 'id', type: 'string', required: true }, { name: 'level', type: 'string', description: 'critical | warning' }, { name: 'message', type: 'string' }]),
    meta('focusDevice', [{ name: 'id', type: 'string', required: true }]),
    meta('applyDeviceStates', [{ name: 'states', type: 'array', required: true, description: '[{ id, status }]' }]),
    meta('resetScene'),
  ];
  const customApi = {
    list: () => functions,
    has: (name: string) => functions.some(f => f.name === name),
    call: vi.fn(async (name: string, params: Record<string, unknown>) => ({ name, ...params })),
  };
  return { viewer, customApi, hidden };
}

const call = (name: string, args: unknown, id = name) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
function transport(script: Array<Record<string, unknown>>) {
  const chats: Array<Record<string, any>> = [];
  const turns: Array<Record<string, any>> = [];
  return {
    chats, turns,
    startSession: async () => ({ sessionId: '11111111-1111-4111-8111-111111111111', llm: { ready: true, model: 'm1' } }),
    chat: async (body: Record<string, any>) => { chats.push(structuredClone(body)); return { message: script.length > 1 ? script.shift() : script[0] }; },
    recordTurn: async (body: Record<string, any>) => { turns.push(body); return { turnId: body.turnId }; },
    feedback: async () => ({}),
  };
}

describe('scene agent on the lighthouse factory (semantic nodes + customApi)', () => {
  it('exposes case functions as tools and maps device names to case device codes', async () => {
    const { viewer, customApi } = lighthouse();
    const t = transport([call('case_explodeDevice', { id: '立式加工中心 #2', factor: '1.5' }), { role: 'assistant', content: '已拆解。' }]);
    const agent = createSceneAgent({ viewer, customApi, transport: t });
    const names = getOpenAITools().map((tool: { function: { name: string } }) => tool.function.name);
    expect(names).toEqual(expect.arrayContaining(['locate_entities', 'play_tour', 'case_explodeDevice', 'case_xray', 'case_resetScene']));
    const answer = await agent.ask('把2号加工中心爆炸拆解');
    expect(answer.outcome).toBe('completed');
    expect(customApi.call).toHaveBeenCalledWith('explodeDevice', { id: 'CNC-02', factor: 1.5 });
    const chat = t.chats[0];
    expect(chat.tools.some((tool: { function: { name: string; parameters: any } }) => tool.function.name === 'case_xray' && tool.function.parameters.properties.mode.enum.includes('underground'))).toBe(true);
    expect(chat.messages[0].content).toContain('case_ 开头');
    expect(chat.messages[0].content).toContain('立式加工中心 #1');
    expect(t.turns[0].steps[0].sdkCalls.map((c: { api: string }) => c.api)).toContain('customApi.explodeDevice');
    agent.dispose();
  });

  it('locates, outlines, highlights, hides and focuses node-level devices', async () => {
    const { viewer, customApi, hidden } = lighthouse();
    const t = transport([
      call('locate_entities', { nameKeyword: '加工中心', highlight: true, highlightColor: '红' }),
      call('set_visible', { entities: ['AGV-01'], visible: false }),
      call('focus_entities', { entities: ['CNC-01'] }),
      { role: 'assistant', content: 'ok' },
    ]);
    const agent = createSceneAgent({ viewer, customApi, transport: t });
    const answer = await agent.ask('标出加工中心并染红，隐藏 AGV，再看 1 号机');
    expect(answer.steps.every((s: { ok: boolean }) => s.ok)).toBe(true);
    expect(answer.steps[0].result.total).toBe(2);
    expect(viewer.outline.set).toHaveBeenCalledWith('agent-outline', [{ entityId: 'factory', nodeKey: 'cnc01' }, { entityId: 'factory', nodeKey: 'cnc02' }], expect.objectContaining({ color: '#ffb020' }));
    expect(viewer.extensions.setNodeColor).toHaveBeenCalledWith({ entityId: 'factory', nodeKey: 'cnc01' }, '#ff3b30', expect.objectContaining({ id: 'agent-highlight' }));
    expect(viewer.scene.add).toHaveBeenCalled();
    expect(hidden).toEqual([{ entityId: 'factory', nodeKey: 'agv01' }]);
    // 案例提供 focusDevice 时，节点设备的聚焦交给案例（室内设备不会隔墙取景）
    expect(customApi.call).toHaveBeenLastCalledWith('focusDevice', { id: 'CNC-01', durationMs: 1200 });
    expect(viewer.camera.focus).not.toHaveBeenCalled();
    agent.dispose();
  });

  it('moves a POI marker along an AI-drawn path, and proxies node devices with a marker', async () => {
    const { viewer, customApi } = lighthouse();
    const t = transport([
      call('add_path', { entities: ['CNC-01', 'CNC-02', 'AGV-01'] }),
      call('move_along_path', { marker: true, markerLabel: '巡检车辆', pathId: 'cov-0' }),
      call('move_along_path', { entity: 'AGV-01', aroundEntity: 'CNC-01' }),
      { role: 'assistant', content: 'ok' },
    ]);
    const agent = createSceneAgent({ viewer, customApi, transport: t });
    const answer = await agent.ask('画一条巡检路线，生成巡检车辆沿路径移动，再让 AGV 绕 1 号机巡航');
    expect(answer.steps.map((s: { ok: boolean }) => s.ok)).toEqual([true, true, true]);
    const poi = viewer.scene.add.mock.calls[1][0][0] as { type: string; entityName: string; poiStyle: { labelContent: string[] } };
    expect(poi).toMatchObject({ type: 'Poi', entityName: 'agent-poi', poiStyle: { labelContent: ['巡检车辆', 'ffffff', '14'] } });
    expect(viewer.motion.moveAlongPath.mock.calls[0][0]).toMatchObject({ entity: 'cov-0', path: 'cov-0', bLoop: true, offset: [0, 1.2, 0] });
    expect(answer.steps[1].result).toMatchObject({ entity: '巡检车辆', markerId: 'cov-0', pathId: 'cov-0' });
    expect(answer.steps[2].result).toMatchObject({ entity: '潜伏式 AGV #1', proxyFor: '潜伏式 AGV #1', around: '立式加工中心 #1' });
    agent.dispose();
  });

  it('plans dengta requirements locally when no LLM is available', async () => {
    const { viewer, customApi } = lighthouse();
    const agent = createSceneAgent({ viewer, customApi, transport: null });
    const ask = async (text: string) => (await agent.ask(text)).steps.map((s: { name: string; args: unknown }) => [s.name, s.args]);
    expect(await ask('透视地下管网')).toEqual([['case_xray', { mode: 'underground' }]]);
    expect(await ask('模拟 CNC-02 故障报警')).toEqual([
      ['case_raiseAlarm', { id: 'CNC-02', level: 'critical', message: '立式加工中心 #2故障报警（手动注入）' }],
      ['case_focusDevice', { id: 'CNC-02' }],
    ]);
    expect((await ask('拆解1号加工中心'))[0]).toEqual(['case_explodeDevice', { id: 'CNC-01' }]);
    const states = await ask('用模拟数据流驱动设备状态');
    expect(states[0][0]).toBe('case_applyDeviceStates');
    expect((states[0][1] as { states: unknown[] }).states).toHaveLength(3);
    const tour = await agent.ask('按预设路线漫游巡检');
    expect(tour.steps[0]).toMatchObject({ name: 'play_tour', ok: true, result: { stops: ['厂区全景', '加工单元'] } });
    expect(tour.reply).toContain('厂区全景 → 加工单元');
    const reset = await agent.ask('一键复位');
    expect(reset.steps[0]).toMatchObject({ name: 'reset_scene', ok: true });
    expect(customApi.call).toHaveBeenCalledWith('resetScene', {});
    const focus = await agent.ask('聚焦潜伏式 AGV #1');
    expect(focus.steps.map((s: { name: string }) => s.name)).toEqual(['clear_agent_overlays', 'query_entities', 'add_poi', 'outline_entities', 'case_focusDevice']);
    agent.dispose();
  });
});
