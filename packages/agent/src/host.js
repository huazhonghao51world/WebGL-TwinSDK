/**
 * Where the agent finds the 3D viewer. createSceneAgent() binds it; a page hosts one agent at a time.
 * Every SDK call made by tool executors goes through getViewer(): it is typed as the real TwinViewer (so
 * `npm run typecheck` fails when an executor uses an API that no longer exists) and, while a tool step runs,
 * returns a tracing proxy that records each public SDK call (API, arguments, result, duration) for the platform.
 */

/** @typedef {import('@twin/runtime').TwinViewer} TwinViewer */
/** @typedef {{ api: string, args: unknown[], ok: boolean, ms: number, result?: unknown, error?: string, depth: number }} SdkCall */

let resolveViewer = null;
let resolveCustomApi = null;
/** @type {SdkCall[] | null} */
let trace = null;
let depth = 0;
const proxies = new WeakMap();

export function bindViewer(getter) {
  resolveViewer = typeof getter === "function" ? getter : null;
}

/** 案例专属函数集合（app.customApi，随案例版本替换），未绑定时为 null */
export function bindCustomApi(getter) {
  resolveCustomApi = typeof getter === "function" ? getter : null;
}

/** @returns {{ list: () => any[], has: (name: string) => boolean, call: (name: string, params?: object) => Promise<any> } | null} */
export function getCustomApi() {
  try {
    const api = resolveCustomApi && resolveCustomApi();
    return api && typeof api.call === "function" && typeof api.list === "function" ? api : null;
  } catch (e) {
    return null;
  }
}

/** 记录一次非 viewer 的调用（customApi）到当前追踪 */
export function recordExternalCall(api, args, started, outcome) {
  record(api, args, started, outcome);
}

/** @returns {TwinViewer} */
export function getViewer() {
  const viewer = resolveViewer && resolveViewer();
  if (!viewer) throw new Error("3D 场景尚未就绪");
  return trace ? tracedViewer(viewer) : viewer;
}

/* ------------------------------------------------------------------ SDK 调用追踪 */

const MAX_CALLS = 200;
const MAX_JSON = 1500;

/** 把参数 / 返回值压缩为可序列化的摘要：实体 → eid、长数组截断、深层对象省略 */
export function summarize(value, level = 0) {
  if (value === null || value === undefined) return value;
  const type = typeof value;
  if (type === "number") return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : String(value);
  if (type === "string") return value.length > 200 ? `${value.slice(0, 200)}…` : value;
  if (type === "boolean") return value;
  if (type === "function") return "[function]";
  if (type !== "object") return String(value);
  if (typeof Blob !== "undefined" && value instanceof Blob) return `[Blob ${value.type} ${value.size}B]`;
  if (value instanceof Map) return `[Map ${value.size}]`;
  if (value instanceof Set) return `[Set ${value.size}]`;
  const ctor = value.constructor && value.constructor.name;
  if (ctor && ctor !== "Object" && ctor !== "Array" && "eid" in value) return `[${ctor} ${value.eid}]`;
  if (level >= 3) return Array.isArray(value) ? `[Array ${value.length}]` : "[Object]";
  if (Array.isArray(value)) {
    const head = value.slice(0, 12).map((item) => summarize(item, level + 1));
    return value.length > 12 ? [...head, `…共 ${value.length} 项`] : head;
  }
  if (ctor && ctor !== "Object") return `[${ctor}]`;
  const out = {};
  const keys = Object.keys(value);
  for (const key of keys.slice(0, 20)) out[key] = summarize(value[key], level + 1);
  if (keys.length > 20) out["…"] = `共 ${keys.length} 个字段`;
  return out;
}

function capped(value) {
  const summary = summarize(value);
  let text;
  try {
    text = JSON.stringify(summary);
  } catch (e) {
    return "[unserializable]";
  }
  return text && text.length > MAX_JSON ? { truncated: true, preview: text.slice(0, MAX_JSON) } : summary;
}

function record(api, args, started, outcome) {
  if (!trace || trace.length >= MAX_CALLS) return;
  trace.push({ api, args: capped(args), depth, ms: Math.round((performance.now() - started) * 10) / 10, ...outcome });
}

function tracedNamespace(name, target) {
  return new Proxy(target, {
    get(obj, key) {
      const value = obj[key];
      if (typeof value !== "function" || typeof key !== "string") return value;
      const api = `${name}.${key}`;
      return function traced(...args) {
        if (!trace) return value.apply(obj, args);
        const started = performance.now();
        depth++;
        let result;
        try {
          result = value.apply(obj, args);
        } catch (error) {
          depth--;
          record(api, args, started, { ok: false, error: String((error && error.message) || error).slice(0, 300) });
          throw error;
        }
        if (result && typeof result.then === "function") {
          const callDepth = depth;
          depth--;
          return result.then(
            (resolved) => {
              const saved = depth;
              depth = callDepth - 1;
              record(api, args, started, { ok: true, result: capped(resolved) });
              depth = saved;
              return resolved;
            },
            (error) => {
              const saved = depth;
              depth = callDepth - 1;
              record(api, args, started, { ok: false, error: String((error && error.message) || error).slice(0, 300) });
              depth = saved;
              throw error;
            }
          );
        }
        depth--;
        record(api, args, started, { ok: true, result: capped(result) });
        return result;
      };
    },
  });
}

function tracedViewer(viewer) {
  let proxy = proxies.get(viewer);
  if (proxy) return proxy;
  const namespaces = new Map();
  proxy = new Proxy(viewer, {
    get(obj, key) {
      const value = obj[key];
      if (typeof key !== "string") return value;
      if (typeof value === "function") {
        return (...args) => tracedNamespace("(viewer)", { [key]: value.bind(obj) })[key](...args);
      }
      if (value && typeof value === "object" && key !== "events") {
        if (!namespaces.has(key)) namespaces.set(key, tracedNamespace(key, value));
        return namespaces.get(key);
      }
      return value;
    },
  });
  proxies.set(viewer, proxy);
  return proxy;
}

/**
 * 在追踪上下文中执行 fn，返回 { value, calls }。calls 为 fn 期间经 getViewer() 发生的全部 SDK 公开接口调用（按完成顺序）。
 * 同一时刻只追踪一个工具步骤（工具按顺序执行）。
 */
export async function traceSdkCalls(fn, sink = []) {
  const previous = trace;
  const calls = sink;
  trace = calls;
  depth = 0;
  try {
    const value = await fn();
    return { value, calls };
  } finally {
    trace = previous;
  }
}
