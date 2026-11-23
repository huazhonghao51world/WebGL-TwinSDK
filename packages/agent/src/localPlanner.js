import { normalizeColorFamily, COLOR_FAMILIES } from "./color.js";
import { getCatalog, normalizeRef } from "./catalog.js";
import { getCustomApi } from "./host.js";
import { toolLabel } from "./labels.js";

/**
 * 本地规则规划器：大模型网关不可用时的降级方案，覆盖常见句式
 * （"查看黄色的设备""定位 B区 的水泵""隐藏它们""清除标注""切换到 xx 视角"）。
 * 输出与大模型一致的工具调用序列，由 runtime 统一执行。
 */

const STOP_WORDS = [
  "我要", "我想", "帮我", "请", "给我", "查看", "看看", "看下", "看一下", "显示", "展示", "找出", "找到", "查找", "查询", "搜索",
  "定位", "标注", "标出", "打点", "高亮", "所有", "全部", "一下", "的", "设备", "模型", "颜色", "色", "在哪", "在哪里", "哪些", "有", "吗",
  "聚焦", "看", "在",
];

function extractKeyword(text, family) {
  let rest = text;
  if (family) {
    rest = rest.replace(/(蓝绿|[红橙橘黄金绿青蓝紫粉白灰银黑赤])色?/g, " ");
  }
  STOP_WORDS.forEach((w) => (rest = rest.split(w).join(" ")));
  return rest.replace(/[，。,.!！?？]/g, " ").trim().split(/\s+/).filter(Boolean);
}

/** 关键字拆分为分组关键字和名称关键字：命中分组名的归入 groupKeyword */
function splitKeywords(words) {
  const groupNames = new Set();
  getCatalog().models.forEach((m) => m.groups.forEach((g) => groupNames.add(String(g).toLowerCase())));
  let groupKeyword = "";
  const names = [];
  for (const w of words) {
    const lw = w.toLowerCase();
    if (!groupKeyword && Array.from(groupNames).some((g) => g.includes(lw))) groupKeyword = w;
    else names.push(w);
  }
  return { groupKeyword, nameKeyword: names.join(" ") };
}

/**
 * 文本中提到的设备（编号 / 名称，取最长匹配）
 * @param {string} text
 * @param {(m: any) => boolean} [filter]
 */
function findDevice(text, filter = (m) => true) {
  const norm = normalizeRef(text);
  let best = null;
  let bestLen = 0;
  for (const m of getCatalog().models) {
    if (!filter(m)) continue;
    for (const key of [m.businessId, m.id, m.name]) {
      const k = normalizeRef(key);
      if (k.length >= 2 && norm.includes(k) && k.length > bestLen) {
        best = m;
        bestLen = k.length;
      }
    }
  }
  return best;
}

const deviceId = (m) => (m ? m.businessId || m.id : undefined);

/** 演示用设备四态：数据驱动设备按顺序轮换 运行/运行/待机/停机/故障 */
function demoStates(ctx) {
  const statuses = ["running", "running", "running", "idle", "stopped", "fault"];
  const devices = getCatalog().models.filter((m) => (m.tags || []).includes("data-driven"));
  ctx.demoTick = (ctx.demoTick || 0) + 1;
  return devices.map((m, i) => {
    const status = statuses[(i + ctx.demoTick) % statuses.length];
    return { id: deviceId(m), status, ...(status === "running" ? { speed: 1 + ((i % 3) * 0.5) } : {}) };
  });
}

/**
 * 案例专属函数意图（以灯塔工厂 lighthouse-kit 为代表）：只有当前案例绑定了对应 customApi 时才生效。
 * 返回 { calls, describe } 或 null。
 */
function planCaseIntent(input, ctx) {
  const api = getCustomApi();
  if (!api) return null;
  const has = (name) => {
    try {
      return api.has(name);
    } catch (e) {
      return false;
    }
  };
  const call = (name, args = {}) => ({ name: `case_${name}`, args });
  const plan = (calls, describe) => ({ calls, describe, caseIntent: true });
  const off = /关闭|取消|退出|停止|结束|复原|还原|恢复|收起|合拢|解除|清除/.test(input);
  const device = findDevice(input);

  if (/一键复位|复位场景|重置场景|场景复位|全部复位|还原场景/.test(input)) return { calls: [{ name: "reset_scene", args: {} }], describe: "场景复位" };

  if (/爆炸|拆解|拆开|分解/.test(input) && has("explodeDevice")) {
    const target = device && (device.tags || []).includes("explodable") ? device : findDevice(input, (m) => (m.tags || []).includes("explodable")) || getCatalog().models.find((m) => (m.tags || []).includes("explodable"));
    if (!target) return { calls: [], reply: "当前案例没有可拆解的设备。" };
    if (off && has("collapseDevice")) return plan([call("collapseDevice", { id: deviceId(target) })], `${target.name} 拆解复原`);
    return plan([call("explodeDevice", { id: deviceId(target) })], `${target.name} 爆炸拆解`);
  }
  if (/透视|x光|xray|穿透|隐蔽工程|管网/i.test(input) && has("xray")) {
    if (off) return plan([call("xray", { mode: "off" })], "关闭透视");
    return plan([call("xray", { mode: /地下|地面|室外/.test(input) ? "underground" : "building" })], /地下|地面|室外/.test(input) ? "透视地下管网" : "透视建筑与管网");
  }
  if (/报警|告警|故障|异常/.test(input) && has("raiseAlarm") && !/状态|四态/.test(input)) {
    if (off && has("clearAlarm")) return plan([call("clearAlarm", device ? { id: deviceId(device) } : {})], device ? `解除 ${device.name} 报警` : "解除全部报警");
    if (!device) return { calls: [], reply: "请说明要对哪台设备触发报警，例如：模拟 CNC-01 故障报警。" };
    const warning = /预警|警告|warning/i.test(input);
    return plan(
      [call("raiseAlarm", { id: deviceId(device), level: warning ? "warning" : "critical", message: `${device.name}${warning ? "预警" : "故障报警"}（手动注入）` }), ...(has("focusDevice") ? [call("focusDevice", { id: deviceId(device) })] : [])],
      `${device.name} 报警`
    );
  }
  if (/健康/.test(input) && has("setHealthView")) {
    if (off && has("clearHealthView")) return plan([call("clearHealthView")], "关闭健康视图");
    const devices = getCatalog().models.filter((m) => (m.tags || []).includes("data-driven"));
    const values = Object.fromEntries(devices.map((m, i) => [deviceId(m), Math.round((0.35 + ((i * 37) % 60) / 100) * 100) / 100]));
    return plan([call("setHealthView", { values })], "设备健康视图（演示数据）");
  }
  if (/状态|四态|数据流|实时数据|模拟数据/.test(input) && has("applyDeviceStates")) {
    if (/全部运行|都运行|全部开机/.test(input)) {
      const states = getCatalog().models.filter((m) => (m.tags || []).includes("data-driven")).map((m) => ({ id: deviceId(m), status: "running", speed: 1 }));
      return plan([call("applyDeviceStates", { states })], "全部设备运行");
    }
    if (device && /运行|待机|停机|停止|故障/.test(input)) {
      const status = /故障/.test(input) ? "fault" : /待机/.test(input) ? "idle" : /停机|停止/.test(input) ? "stopped" : "running";
      return plan([call("applyDeviceStates", { states: [{ id: deviceId(device), status }] })], `${device.name} 状态`);
    }
    return plan([call("applyDeviceStates", { states: demoStates(ctx) })], "设备四态（模拟数据）");
  }
  if (/溯源/.test(input) && has("playTraceability")) {
    if (off && has("stopTraceability")) return plan([call("stopTraceability")], "停止溯源");
    return plan([call("playTraceability", {})], "生产溯源");
  }
  if (/跟随|跟踪/.test(input)) {
    if (/产品|工件/.test(input) && has("followProduct")) return plan([off && has("stopFollowProduct") ? call("stopFollowProduct") : call("followProduct", {})], off ? "停止产品跟随" : "跟随产品");
    if (off && has("stopFollowDevice")) return plan([call("stopFollowDevice")], "停止设备跟随");
    const mover = device || findDevice(input, (m) => /agv|stacker/.test(m.kind || "")) || (/agv|小车/i.test(input) ? getCatalog().models.find((m) => /agv/.test(m.kind || "")) : null);
    if (mover && has("followDevice")) return plan([call("followDevice", { id: deviceId(mover) })], `跟随 ${mover.name}`);
  }
  if (/生产|产线|整线|动起来|投产/.test(input) && /启动|开始|运行|动起来|开工|停止|暂停/.test(input) && has("startProduction")) {
    if (/停止|暂停|关闭/.test(input) && has("stopProduction")) return plan([call("stopProduction")], "停止生产仿真");
    return plan([call("startProduction", {})], "启动整线生产");
  }
  if (/出库|取货|发运|发货/.test(input) && has("retrieveStock")) {
    const cell = input.match(/[A-Za-z]{1,4}[-\d][\w-]*/);
    if (!cell) return { calls: [], reply: "请说明要出库的货位或 SKU，例如：把 A-01-02 出库。" };
    return plan([call("retrieveStock", { cell: cell[0] })], `${cell[0]} 出库`);
  }
  if (/库存|仓储|物资|货位|仓库/.test(input) && has("showStock") && !/视角|切换|切到|飞到|跳到|转到/.test(input)) {
    if (off) return plan([call("showStock", { mode: "off" })], "关闭库存显示");
    return plan([call("showStock", { mode: /占用|数量|满/.test(input) ? "occupancy" : "category" })], "库存可视化");
  }
  if (/作业仿真|仿真计算|计算.*(耗时|节拍)|布局.*仿真|仿真.*布局/.test(input) && has("simulateWorkflow")) {
    if (off && has("clearSimulation")) return plan([call("clearSimulation")], "清除仿真");
    return plan([call("simulateWorkflow")], "作业仿真");
  }
  if (/布局|编辑模式|拖拽|摆放/.test(input) && has("startLayoutEdit")) {
    if (/取消方案|放弃/.test(input) && has("stopLayoutEdit")) return plan([call("stopLayoutEdit", { keep: false })], "取消布局方案");
    if (/保存|退出|完成|结束/.test(input) && has("stopLayoutEdit")) return plan([call("stopLayoutEdit", { keep: true })], "保存并退出布局编辑");
    if (/复原|重置|还原/.test(input) && has("resetLayout")) return plan([call("resetLayout")], "复原布局");
    return plan([call("startLayoutEdit", { mode: /旋转/.test(input) ? "rotate" : "translate", ...(device ? { id: deviceId(device) } : {}) })], "布局编辑");
  }
  if (/面积/.test(input) && has("measureArea")) return plan([off && has("clearMeasurements") ? call("clearMeasurements") : call("measureArea")], off ? "清除测量" : "面积测量（在场景中单击加点，双击完成）");
  if (/清除测量|取消测量/.test(input) && has("clearMeasurements")) return plan([call("clearMeasurements")], "清除测量");
  if (/第一人称|步行|行走模式/.test(input) && has("startFirstPerson")) return plan([off && has("stopFirstPerson") ? call("stopFirstPerson") : call("startFirstPerson", {})], off ? "退出第一人称" : "第一人称漫游（WASD 行走）");
  if (/(金属度|粗糙度)/.test(input) && has("setMaterial")) {
    if (!device) return { calls: [], reply: "请说明要调节哪台设备的材质，例如：把 CNC-01 金属度调到 0.8。" };
    const num = (re) => {
      const m = input.match(re);
      return m ? Math.min(1, Math.max(0, Number(m[1]))) : undefined;
    };
    if (off) return plan([call("setMaterial", { id: deviceId(device), reset: true })], `${device.name} 材质复原`);
    const args = { id: deviceId(device), metalness: num(/金属度[^\d]*([\d.]+)/), roughness: num(/粗糙度[^\d]*([\d.]+)/) };
    return plan([call("setMaterial", args)], `${device.name} PBR 调节`);
  }
  const clock = input.match(/(\d{1,2})[:：点](\d{1,2})?/);
  if ((/白天|夜晚|夜间|晚上|黄昏|傍晚|清晨|早上|正午|中午/.test(input) || (clock && /时间|点|:|：/.test(input))) && has("setTimeOfDay")) {
    let time = /夜晚|夜间|晚上/.test(input) ? "21:00" : /黄昏|傍晚/.test(input) ? "18:30" : /清晨|早上/.test(input) ? "06:30" : "12:00";
    if (clock) time = `${String(Math.min(23, Number(clock[1]))).padStart(2, "0")}:${String(Math.min(59, Number(clock[2] || 0))).padStart(2, "0")}`;
    return plan([call("setTimeOfDay", { time })], `时间 ${time}`);
  }
  return null;
}

/** 通用（不依赖案例函数）的意图：路线漫游、距离测量、聚焦、围栏 */
function planGenericIntent(input, ctx) {
  if (/(poi|标记点|巡检点|巡检车|小车|点位).*(沿|顺着|按).*(路径|路线)|(沿|顺着).*(路径|路线).*(移动|巡检|运动)/i.test(input)) {
    const paths = Array.from(ctx.objects.entries()).filter(([, o]) => o.kind === "path");
    const label = (input.match(/巡检车辆?|巡检点|标记点/) || ["巡检点"])[0];
    if (!paths.length) return { calls: [], reply: "当前没有可用的路径，请先让我绘制一条路线（例如：从 CNC-01 到 PK-01 画一条路径）。" };
    return { calls: [{ name: "move_along_path", args: { marker: true, markerLabel: label, pathId: paths[paths.length - 1][0] } }], describe: `${label}沿路径移动` };
  }
  if (/漫游|巡检|巡游|参观路线|路线浏览/.test(input) && !/第一人称/.test(input)) {
    if (/停止|结束|退出|取消/.test(input)) return { calls: [{ name: "play_tour", args: { stop: true } }], describe: "停止漫游" };
    return { calls: [{ name: "play_tour", args: {} }], describe: "路线漫游" };
  }
  const dist = input.match(/(?:测量|测一下|计算)?(.+?)(?:到|和|与)(.+?)(?:的)?(?:距离|间距)/);
  if (dist) {
    const a = findDevice(dist[1]);
    const b = findDevice(dist[2]);
    if (a && b) return { calls: [{ name: "measure_distance", args: { from: a.id, to: b.id } }], describe: "距离测量" };
  }
  const device = findDevice(input);
  if (device && /围栏|范围|圈出|电子围栏/.test(input)) {
    return { calls: [{ name: "add_range", args: { entities: [device.id] } }, { name: "focus_entities", args: { entities: [device.id] } }], describe: `${device.name} 范围` };
  }
  if (device && /聚焦|飞到|定位到|看看|查看|放大/.test(input) && !/所有|全部|哪些/.test(input)) {
    const api = getCustomApi();
    const viaCase = api && device.businessId && safeHas(api, "focusDevice");
    return {
      calls: [
        { name: "clear_agent_overlays", args: {} },
        { name: "query_entities", args: { entities: [device.id] } },
        { name: "add_poi", args: {} },
        { name: "outline_entities", args: {} },
        viaCase ? { name: "case_focusDevice", args: { id: device.businessId } } : { name: "focus_entities", args: {} },
      ],
      describe: device.name,
      stopWhenEmpty: true,
    };
  }
  return null;
}

function safeHas(api, name) {
  try {
    return api.has(name);
  } catch (e) {
    return false;
  }
}

export function planLocally(text, ctx) {
  const input = String(text || "").trim();
  const special = planCaseIntent(input, ctx) || planGenericIntent(input, ctx);
  if (special) return special;
  if (/清除|清空|重置|复位|取消标注|取消高亮/.test(input)) {
    return { calls: [{ name: "clear_agent_overlays", args: {} }] };
  }
  const bookmark = input.match(/(?:切换|切到|飞到|跳到|转到)(?:到)?\s*(.+?)(?:视角|书签|镜头)?$/);
  if (bookmark) return { calls: [{ name: "fly_to_bookmark", args: { bookmark: bookmark[1].trim() } }] };

  const refersLast = /它们|这些|他们|上述|刚才/.test(input) && ctx.lastIds.length;
  if (refersLast && /隐藏/.test(input)) return { calls: [{ name: "set_visible", args: { visible: false } }] };
  if (refersLast && /显示|恢复/.test(input)) return { calls: [{ name: "set_visible", args: { visible: true } }] };
  if (/概况|有哪些设备|有什么/.test(input) && !normalizeColorFamily(input)) {
    return { calls: [{ name: "get_scene_summary", args: {} }] };
  }

  const colorWord = input.match(/(蓝绿|[红橙橘黄金绿青蓝紫粉白灰银黑赤])色?/);
  const family = colorWord ? normalizeColorFamily(colorWord[0]) : null;
  const { groupKeyword, nameKeyword } = splitKeywords(extractKeyword(input, family));
  const filter = {};
  if (family) filter.color = family;
  if (groupKeyword) filter.groupKeyword = groupKeyword;
  if (nameKeyword) filter.nameKeyword = nameKeyword;
  if (!Object.keys(filter).length) {
    return { calls: [], reply: "没理解要查看哪些设备，可以试试：查看黄色的设备 / 定位 B区 的水泵 / 清除标注" };
  }
  const isHide = /隐藏/.test(input);
  return {
    calls: [
      { name: "clear_agent_overlays", args: {} },
      { name: "query_entities", args: filter },
      ...(isHide
        ? [{ name: "set_visible", args: { visible: false } }]
        : [
            { name: "add_poi", args: { labelField: "name" } },
            { name: "outline_entities", args: {} },
            { name: "focus_entities", args: {} },
          ]),
    ],
    // 查询结果为空时后续调用无意义
    stopWhenEmpty: true,
    describe: [family && COLOR_FAMILIES[family], groupKeyword, nameKeyword].filter(Boolean).join(" "),
  };
}

export function summarizeLocally(plan, steps) {
  if (plan.reply) return plan.reply;
  if (plan.caseIntent || ["reset_scene", "play_tour", "measure_distance", "add_range", "move_along_path"].includes(plan.calls[0] && plan.calls[0].name)) {
    const failed = steps.find((s) => !s.ok);
    if (failed) return `${toolLabel(failed.name)}失败：${failed.result.error}`;
    const last = steps[steps.length - 1];
    const r = (last && last.result) || {};
    if (last && last.name === "measure_distance") return `${r.from} 到 ${r.to} 的距离为 ${r.distance} 米（水平 ${r.horizontalDistance} 米）。`;
    if (last && last.name === "play_tour" && !r.stopped) return `开始路线漫游：${(r.stops || []).join(" → ")}，每站停留 ${r.pauseSeconds} 秒并显示站点信息。`;
    const extra = [];
    if (r.applied !== undefined && typeof r.applied !== "object") extra.push(`下发 ${r.applied} 台`);
    if (r.leadTimeSeconds !== undefined) extra.push(`单件周期 ${r.leadTimeSeconds}s、节拍 ${r.taktSeconds}s、产能 ${r.throughputPerHour} 件/时${r.bottleneck ? `、瓶颈 ${typeof r.bottleneck === "object" ? r.bottleneck.name || r.bottleneck.id : r.bottleneck}` : ""}`);
    if (Array.isArray(r.parts)) extra.push(`展开 ${r.parts.length} 个构件`);
    if (Array.isArray(r.matches)) extra.push(`命中 ${r.matches.length} 个货位`);
    if (r.area !== undefined) extra.push(`面积 ${r.area} ㎡`);
    return `已完成：${plan.describe || steps.map((s) => toolLabel(s.name)).join("、")}${extra.length ? `（${extra.join("，")}）` : ""}。`;
  }
  const query = steps.find((s) => s.name === "query_entities");
  const failed = steps.find((s) => !s.ok);
  if (failed) return `执行 ${failed.name} 失败：${failed.result.error}`;
  if (query) {
    const { total, items } = query.result;
    if (!total) return `未找到符合「${plan.describe}」的设备。`;
    const names = items.slice(0, 5).map((i) => i.name).join("、");
    const action = steps.some((s) => s.name === "set_visible") ? "已隐藏" : "已标注并定位";
    return `共找到 ${total} 个「${plan.describe}」设备，${action}。例如：${names}${total > 5 ? " 等" : ""}。`;
  }
  const last = steps[steps.length - 1];
  if (!last) return "完成。";
  if (last.name === "get_scene_summary") {
    const s = last.result;
    return `案例共 ${s.modelCount} 个设备。颜色分布：${s.colorFamilies.join("、")}。主要设备：${s.deviceNames.slice(0, 10).join("、")}。`;
  }
  if (last.name === "clear_agent_overlays") return "已清除标注与高亮。";
  if (last.name === "set_visible") return last.result.visible ? `已显示 ${last.result.count} 个设备。` : `已隐藏 ${last.result.count} 个设备。`;
  if (last.name === "fly_to_bookmark") return `已切换到「${last.result.bookmark}」视角。`;
  return "完成。";
}
