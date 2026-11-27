/**
 * 控制台输出：SDK 签名横幅 + 中文分级日志（接口调用、事件监听 / 派发）。
 *
 * 日志级别（由低到高越详细）：off < error < warn < info < debug < trace
 *   - info  ：生命周期与关键事件（场景加载、就绪、点击实体、错误）——默认
 *   - debug ：所有修改类接口调用（添加覆盖物、相机飞行……）+ 监听注册 + 高频事件以外的全部事件
 *   - trace ：再加上查询类接口（get* / is* / list）与高频事件（相机变化、加载进度、鼠标移入移出）
 * 运行时切换：TwinLog.setLevel('debug')，或在控制台执行 localStorage.setItem('twin:log', 'debug') 后刷新。
 */
import { REVISION as THREE_REVISION } from 'three';

export type TwinLogLevel = 'off' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
const LEVELS: TwinLogLevel[] = ['off', 'error', 'warn', 'info', 'debug', 'trace'];

declare const __WEB_SDK_VERSION__: string;
declare const __WEB_SDK_BUILD_TIME__: string;
export const SDK_VERSION = typeof __WEB_SDK_VERSION__ !== 'undefined' ? __WEB_SDK_VERSION__ : 'dev';
const BUILD_TIME = typeof __WEB_SDK_BUILD_TIME__ !== 'undefined' ? __WEB_SDK_BUILD_TIME__ : '开发构建';
export const SDK_AUTHOR = '幽灵浑浊';

/* ------------------------------------------------------------------ 中文名称 */

const NAMESPACE_LABELS: Record<string, string> = {
  scene: '场景', camera: '相机', motion: '运动', environment: '环境', animations: '动画', selection: '选中',
  outline: '描边', picking: '拾取', tools: '工具', measurements: '测量', clipping: '剖切', coordinates: '坐标',
  hierarchy: '层级', annotations: '批注', authoring: '编辑', viewport: '视口', diagnostics: '诊断',
};
const METHOD_LABELS: Record<string, string> = {
  'scene.load': '加载案例', 'scene.unload': '卸载案例', 'scene.add': '添加覆盖物', 'scene.update': '更新对象', 'scene.updates': '批量更新',
  'scene.delete': '删除对象', 'scene.clear': '清空覆盖物', 'scene.clearByEids': '按 ID 删除', 'scene.clearByEntityName': '按名称删除',
  'scene.clearByCustomId': '按业务编号删除', 'scene.clearByTypes': '按类型删除', 'scene.setVisible': '设置显隐', 'scene.setLocked': '设置锁定',
  'scene.setLocation': '设置位置', 'scene.setLocations': '批量设置位置', 'scene.setRotator': '设置旋转', 'scene.setScale3d': '设置缩放',
  'scene.setEntityHighlight': '设置高亮', 'scene.setEntityOutline': '设置描边', 'scene.getBoundingBox': '获取包围盒',
  'scene.getByEids': '按 ID 查询', 'scene.getByEntityName': '按名称查询', 'scene.getByCustomId': '按业务编号查询', 'scene.getByTypes': '按类型查询',
  'scene.getAll': '查询全部', 'scene.getDocument': '读取案例文档', 'scene.getRevision': '读取版本', 'scene.registerAsset': '注册资产',
  'scene.getRenderedColors': '读取设备颜色', 'scene.getClipNames': '读取动画片段',
  'camera.focus': '聚焦', 'camera.flyTo': '飞行至视角', 'camera.setPose': '设置机位', 'camera.getPose': '读取机位', 'camera.resetPose': '复位视角',
  'camera.move': '平移', 'camera.rotate': '旋转', 'camera.stop': '停止', 'camera.getNodeCameras': '读取模型相机', 'camera.setCameraCuts': '模型运镜', 'camera.getCameraCuts': '读取运镜', 'camera.clearCameraCuts': '结束运镜', 'camera.setMode': '切换模式', 'camera.getMode': '读取模式',
  'camera.follow': '跟随', 'camera.stopFollow': '停止跟随', 'camera.toggleSelfRotate': '环绕自转', 'camera.playTour': '巡览',
  'camera.setLimits': '设置限位', 'camera.setCollision': '设置碰撞', 'camera.setGroundAdaption': '设置地面自适应', 'camera.setSpeed': '设置速度',
  'motion.playLocation': '位移动画', 'motion.playRotation': '旋转动画', 'motion.playScale': '缩放动画', 'motion.playSelfRotation': '自转',
  'motion.moveAlongPath': '沿路径运动', 'motion.update': '更新运动', 'motion.stop': '停止运动', 'motion.stopAll': '停止全部运动',
  'environment.setSkylightTime': '设置时间', 'environment.setSceneWeather': '设置天气', 'environment.setScenePostSettings': '设置后处理',
  'environment.setSceneCustomSettings': '设置自定义环境', 'environment.reset': '复位环境',
  'animations.playClip': '播放动画片段', 'animations.pause': '暂停', 'animations.resume': '继续', 'animations.stop': '停止', 'animations.seek': '跳转', 'animations.setRate': '设置速率',
  'selection.set': '设置选中', 'selection.clear': '清除选中', 'selection.isolate': '隔离显示',
  'clipping.setPlane': '设置剖切面', 'clipping.clear': '清除剖切', 'viewport.capture': '截图',
  'measurements.distance': '测距', 'measurements.start': '开始测量', 'measurements.end': '结束测量',
  'tools.startPickPoint': '开始取点', 'tools.endPickPoint': '结束取点', 'tools.startPickPolyline': '开始画线', 'tools.endPickPolyline': '结束画线',
  'picking.pick': '拾取', 'picking.startBoxSelect': '开始框选',
};
const EVENT_LABELS: Record<string, string> = {
  'viewer.ready': '渲染器就绪', 'viewer.error': '渲染器错误', 'viewer.contextLost': 'WebGL 上下文丢失', 'viewer.contextRestored': 'WebGL 上下文恢复',
  'scene.loading': '开始加载场景', 'scene.progress': '加载进度', 'scene.loaded': '场景加载完成', 'scene.unloaded': '场景已卸载',
  'entity.click': '点击实体', 'entity.dblclick': '双击实体', 'entity.mouseenter': '鼠标移入实体', 'entity.mouseout': '鼠标移出实体',
  'selection.changed': '选中变化', 'entity.transformed': '实体变换', 'camera.changed': '相机变化', 'camera.transitionEnded': '相机过渡结束',
  'camera.modeChanged': '相机模式切换', 'motion.progress': '运动进度', 'motion.ended': '运动结束',
  'app.updating': '检测到新发布版本，正在更新', 'app.updated': '场景已更新到最新发布版本', 'app.updateFailed': '自动更新失败',
};
const NOISY_EVENTS = new Set(['scene.progress', 'camera.changed', 'entity.mouseenter', 'entity.mouseout', 'motion.progress']);
const QUERY = /^(get|is|list|has)/;

/* ------------------------------------------------------------------ 样式 */

const FONT = 'font-family: "PingFang SC","Microsoft YaHei",sans-serif;';
const badge = (bg: string, fg = '#fff') => `${FONT} background:${bg}; color:${fg}; padding:2px 6px; border-radius:3px; font-weight:600;`;
const S = {
  brand: badge('linear-gradient(90deg,#00c6ff,#7a5cff)'),
  api: badge('#1d6fe0'),
  ok: `${FONT} color:#1d6fe0; font-weight:600;`,
  fail: badge('#e5484d'),
  event: badge('#0f9d76'),
  listen: badge('#8250df'),
  info: badge('#3b4a5c'),
  warn: badge('#d4880f'),
  text: `${FONT} color:inherit;`,
  dim: `${FONT} color:#8a96a3;`,
};
const PREFIX = '%cTwinSDK';

/* ------------------------------------------------------------------ 日志器 */

function initialLevel(): TwinLogLevel {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('twin:log') : null;
    if (stored && (LEVELS as string[]).includes(stored)) return stored as TwinLogLevel;
  } catch { /* 隐私模式等无 localStorage */ }
  return 'info';
}

let level: TwinLogLevel = initialLevel();
const enabled = (wanted: TwinLogLevel) => LEVELS.indexOf(level) >= LEVELS.indexOf(wanted) && level !== 'off';
const time = () => { const d = new Date(); return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}`; };

export const TwinLog = {
  get level(): TwinLogLevel { return level; },
  setLevel(next: TwinLogLevel): void {
    if (!(LEVELS as string[]).includes(next)) throw new Error(`日志级别应为 ${LEVELS.join(' / ')}`);
    level = next;
    if (next !== 'off') console.log(`${PREFIX}%c 日志级别已切换为 %c${next}`, S.brand, S.text, S.ok);
  },
  info(message: string, ...data: unknown[]): void {
    if (enabled('info')) console.log(`${PREFIX}%c 信息 %c ${message} %c${time()}`, S.brand, S.info, S.text, S.dim, ...data);
  },
  warn(message: string, ...data: unknown[]): void {
    if (enabled('warn')) console.warn(`${PREFIX}%c 警告 %c ${message} %c${time()}`, S.brand, S.warn, S.text, S.dim, ...data);
  },
  error(message: string, ...data: unknown[]): void {
    if (enabled('error')) console.error(`${PREFIX}%c 错误 %c ${message} %c${time()}`, S.brand, S.fail, S.text, S.dim, ...data);
  },
  /** 接口调用（成功 / 失败），修改类在 debug 级、查询类在 trace 级输出。 */
  api(api: string, args: unknown[], ms: number, error?: unknown): void {
    const method = api.split('.').pop() || api;
    if (!error && !enabled(QUERY.test(method) ? 'trace' : 'debug')) return;
    if (error && !enabled('error')) return;
    const [ns] = api.split('.');
    const label = `${NAMESPACE_LABELS[ns] || ns} · ${METHOD_LABELS[api] || method}`;
    const params = args.length ? ['\n   入参：', ...args] : [];
    if (error) {
      console.error(`${PREFIX}%c 调用失败 %c ${label} %c${api}  ${ms.toFixed(1)}ms  ${time()}`, S.brand, S.fail, S.text, S.dim, ...params, '\n   原因：', error);
    } else {
      console.log(`${PREFIX}%c 调用 %c ${label} %c${api}  ${ms.toFixed(1)}ms  ${time()}`, S.brand, S.api, S.ok, S.dim, ...params);
    }
  },
  event(name: string, payload: unknown, listeners: number): void {
    if (!enabled(NOISY_EVENTS.has(name) ? 'trace' : name.endsWith('Failed') || name.endsWith('error') ? 'error' : name.startsWith('entity.') || name.startsWith('selection.') || name.startsWith('motion.') ? 'debug' : 'info')) return;
    console.log(`${PREFIX}%c 事件 %c ${EVENT_LABELS[name] || name} %c${name} · ${listeners} 个监听  ${time()}`, S.brand, S.event, S.text, S.dim, payload ?? '');
  },
  listen(name: string, action: '注册' | '注销', total: number): void {
    if (enabled('debug')) console.log(`${PREFIX}%c 监听${action} %c ${EVENT_LABELS[name] || name} %c${name} · 当前 ${total} 个`, S.brand, S.listen, S.text, S.dim);
  },
};

/* ------------------------------------------------------------------ 签名横幅 */

// 每一段都自带背景色，浅色 / 深色控制台主题观感一致
const SANS = '"PingFang SC","Microsoft YaHei","Segoe UI",sans-serif';
const SIGN = {
  word: `font: 900 30px/1.3 "Segoe UI Black","Arial Black",${SANS}; letter-spacing:1px; padding:10px 4px 10px 20px; color:#fff; background:linear-gradient(135deg,#0b1220 0%,#14213d 100%); border-radius:12px 0 0 12px; text-shadow:0 0 12px rgba(56,189,248,.65);`,
  sdk: `font: 900 30px/1.3 "Segoe UI Black","Arial Black",${SANS}; letter-spacing:1px; padding:10px 20px 10px 2px; color:#38bdf8; background:linear-gradient(135deg,#14213d 0%,#2a1b4d 100%); border-radius:0 12px 12px 0; text-shadow:0 0 12px rgba(167,139,250,.8);`,
  gap: 'font-size:12px;',
  ver: `font: 700 13px/1 ${SANS}; padding:6px 10px; color:#0b1220; background:linear-gradient(90deg,#22d3ee,#a78bfa); border-radius:20px;`,
  slogan: `font: 500 12px/2 ${SANS}; padding:3px 12px; color:#e2e8f0; background:#1e293b; border-radius:4px; letter-spacing:2px;`,
  key: `font: 600 12px/1.9 ${SANS}; padding:3px 8px; color:#cbd5e1; background:#334155; border-radius:4px 0 0 4px;`,
  value: (color: string) => `font: 700 12px/1.9 ${SANS}; padding:3px 10px; color:${color}; background:#0f172a; border-radius:0 4px 4px 0;`,
};

let signed = false;
/** 在控制台打印一次 TwinSDK 签名（多个 viewer 只打印一次；日志级别为 off 时不打印）。 */
export function printSignature(): void {
  if (signed || level === 'off' || typeof console === 'undefined') return;
  signed = true;
  console.log('%cTwin%cSDK%c  %cv' + SDK_VERSION, SIGN.word, SIGN.sdk, SIGN.gap, SIGN.ver);
  console.log('%c◆ 数字孪生 · 全栈国产化三维可视化引擎', SIGN.slogan);
  const items: Array<[string, string, string]> = [
    ['作者', SDK_AUTHOR, '#fbbf24'],
    ['版本', `v${SDK_VERSION}`, '#34d399'],
    ['构建', BUILD_TIME, '#e2e8f0'],
    ['内核', `three.js r${THREE_REVISION} · WebGL 2.0`, '#e2e8f0'],
    ['日志', `${level}　TwinLog.setLevel('debug') 查看全部调用`, '#38bdf8'],
  ];
  const format = items.map(() => '%c %s %c %s ').join('%c  ');
  const args: string[] = [];
  items.forEach(([key, value, color], i) => { if (i) args.push(SIGN.gap); args.push(SIGN.key, key, SIGN.value(color), value); });
  console.log(format, ...args);
}

/* ------------------------------------------------------------------ 接口 / 事件埋点 */

interface Instrumentable {
  events: { on: (name: never, listener: never) => () => void; emit: (name: never, event: never) => void; count?: () => number };
  [key: string]: unknown;
}

/** 为 viewer 的各命名空间接口与事件总线加上中文日志（原地包装，不改变行为与返回值）。 */
export function instrumentViewer(viewer: object): void {
  const target = viewer as Instrumentable;
  for (const ns of Object.keys(NAMESPACE_LABELS)) {
    const api = target[ns] as Record<string, unknown> | undefined;
    if (!api || typeof api !== 'object') continue;
    for (const method of Object.keys(api)) {
      const original = api[method];
      if (typeof original !== 'function') continue;
      api[method] = function logged(this: unknown, ...args: unknown[]) {
        const started = performance.now();
        try {
          const result = (original as (...a: unknown[]) => unknown).apply(this, args);
          if (result && typeof (result as Promise<unknown>).then === 'function') {
            return (result as Promise<unknown>).then(
              value => { TwinLog.api(`${ns}.${method}`, args, performance.now() - started); return value; },
              error => { TwinLog.api(`${ns}.${method}`, args, performance.now() - started, error); throw error; },
            );
          }
          TwinLog.api(`${ns}.${method}`, args, performance.now() - started);
          return result;
        } catch (error) {
          TwinLog.api(`${ns}.${method}`, args, performance.now() - started, error);
          throw error;
        }
      };
    }
  }
  instrumentEvents(target.events as unknown as InstrumentableBus);
}

interface InstrumentableBus { on: (...a: unknown[]) => () => void; emit: (...a: unknown[]) => void; count?: () => number; listenerCount?: (name: string) => number }

/** 事件总线：注册 / 注销监听与事件派发打印中文日志。 */
export function instrumentEvents(bus: InstrumentableBus): void {
  const counts = new Map<string, number>();
  const on = bus.on.bind(bus);
  const emit = bus.emit.bind(bus);
  bus.on = (name: unknown, listener: unknown) => {
    const key = String(name);
    counts.set(key, (counts.get(key) || 0) + 1);
    TwinLog.listen(key, '注册', counts.get(key)!);
    const off = on(name, listener);
    let done = false;
    return () => {
      if (!done) { done = true; counts.set(key, Math.max(0, (counts.get(key) || 1) - 1)); TwinLog.listen(key, '注销', counts.get(key)!); }
      off();
    };
  };
  bus.emit = (name: unknown, event: unknown) => {
    TwinLog.event(String(name), event, counts.get(String(name)) || 0);
    emit(name, event);
  };
}

if (typeof window !== 'undefined') (window as unknown as { TwinLog?: typeof TwinLog }).TwinLog ??= TwinLog;