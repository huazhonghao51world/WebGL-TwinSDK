import { getViewer } from "./host.js";
import { executeTool } from "./tools.js";

/**
 * 场景助手端到端回归测试（仅开发环境挂载到 window.__runAgentScenarios）。
 * 每个场景用自然语言驱动真实大模型，再对三维场景的实际状态断言，而不是只看回复文本。
 * 断言基于 demo 案例（Pump 1~3、Valve 4，Pump 1 带 RotorCycle 动画），其他案例需按实际设备调整。
 *
 * 用法（浏览器控制台）：
 *   await __runAgentScenarios()            // 全部
 *   await __runAgentScenarios([1, 5, 7])   // 指定编号
 * keep=true 的场景依赖上一个场景的状态，不做复位。
 */

const PUMPS = ["Pump 1", "Pump 2", "Pump 3"];
const ALL = [...PUMPS, "Valve 4"];

const v = () => getViewer();
const st = (name) => /** @type {any} */ (v().scene.getByEntityName([name])[0].toJSON());
const count = (tag) => v().scene.getByEntityName([tag]).length;
const called = (r, name) => r.steps.some((s) => s.name === name && s.ok);
const ctxOf = (agent) => agent.ctx;

export const SCENARIOS = [
  { id: 1, q: "我要查看黄色的设备", check: (r, a) => count("agent-poi") === 2 && ctxOf(a).outlined.size === 2 && !ctxOf(a).highlighted.size },
  { id: 2, q: "把所有的泵都标出来", check: () => count("agent-poi") === 3 },
  { id: 3, q: "只显示阀门，其他设备都隐藏", check: () => st("Valve 4").bVisible && PUMPS.every((n) => !st(n).bVisible) },
  { id: 4, q: "恢复显示所有设备", keep: true, check: () => ALL.every((n) => st(n).bVisible) },
  { id: 5, q: "切换到晚上8点，并且下大雨", check: () => v().environment.getSkylightTime().startsWith("20") && v().environment.getSceneWeather() === "HeavyRain" },
  { id: 6, q: "画面改成黑白效果", check: () => v().environment.getScenePostSettings().filter === "grayscale" },
  { id: 7, q: "让红色的设备旋转起来", check: () => v().motion.list().some((m) => m.eid === "device-0002" && m.kind === "selfRotation") },
  { id: 8, q: "停止所有设备的运动", keep: true, check: () => v().motion.list().length === 0 },
  { id: 9, q: "播放泵1的动画", check: (r) => called(r, "play_animation") && JSON.stringify(v().animations.getState()).includes("RotorCycle") },
  { id: 10, q: "测量一下泵1和阀门4之间的距离", check: (r) => /10(\.\d+)?\s*米|10(\.\d+)?\s*m/i.test(r.reply) && count("agent-measure") >= 1 },
  { id: 11, q: "用箭头线把泵1、泵2、阀门4依次连起来", check: (r) => count("agent-path") === 1 && r.steps.some((s) => s.name === "add_path" && s.ok && s.result.points === 3) },
  { id: 12, q: "在泵2周围画一个红色的电子围栏", check: () => count("agent-range") >= 1 },
  { id: 13, q: "生成所有设备分布的热力图", check: () => count("agent-heatmap") === 1 },
  { id: 14, q: "突出显示泵1和泵2所在的区域", check: () => count("agent-area") === 1 },
  { id: 15, q: "给青色的设备加上描边", check: (r, a) => ctxOf(a).outlined.has("device-0001") },
  { id: 16, q: "在阀门上方写上'检修中'三个立体字", check: () => count("agent-text") === 1 },
  { id: 17, q: "让相机绕着场景自动旋转", check: () => v().camera.isSelfRotating() },
  { id: 18, q: "停止旋转", keep: true, check: () => !v().camera.isSelfRotating() },
  { id: 19, q: "切换到第一人称漫游", check: () => v().camera.getMode().mode === "FPS" },
  { id: 20, q: "切回默认的观察模式", keep: true, check: () => v().camera.getMode().mode === "RTS" },
  { id: 21, q: "把泵2向上抬高2米", check: () => Math.abs(st("Pump 2").location[1] - 2) < 0.01 },
  { id: 22, q: "水平剖切场景，看看设备内部", check: (r, a) => ctxOf(a).clipping === true && r.steps.some((s) => s.name === "set_clipping" && s.ok && s.result.position < 5) },
  { id: 23, q: "泵1附近10米内有哪些设备？", check: (r) => called(r, "query_entities") && /Pump 2|泵\s?2/.test(r.reply) },
  { id: 24, q: "现在场景是什么天气和时间？", check: (r) => called(r, "get_scene_state") },
  { id: 25, q: "截个图", check: (r) => called(r, "capture_screenshot") },
  { id: 26, q: "相机跟随泵3", check: () => (v().camera.getFollow() || {}).eid === "device-0003" },
  { id: 27, q: "找出所有的泵", check: (r, a) => ctxOf(a).lastIds.length === 3 },
  { id: 28, q: "把它们隐藏掉", keep: true, check: () => PUMPS.every((n) => !st(n).bVisible) && st("Valve 4").bVisible },
  { id: 29, q: "全部复位", keep: true, check: (r) => called(r, "reset_scene") && ALL.every((n) => st(n).bVisible) && count("agent-poi") === 0 },
  { id: 30, q: "今天上海股市怎么样？", check: (r) => !r.steps.some((s) => !s.ok) && r.reply.length > 0 },
  { id: 31, q: "让泵3上下浮动，然后相机跟着它", check: () => v().motion.list().some((m) => m.eid === "device-0003" && m.kind === "location") && (v().camera.getFollow() || {}).eid === "device-0003" },
  { id: 32, q: "把泵1移动到阀门旁边", check: (r) => called(r, "animate_entities") || called(r, "transform_entities") },
  { id: 33, q: "用飞线从泵1连到阀门4", check: () => count("agent-path") === 1 },
  {
    id: 34,
    q: "切换到黄昏，暖色调",
    check: () => {
      const hour = Number(v().environment.getSkylightTime().split(":")[0]);
      return hour >= 16 && hour <= 19 && v().environment.getScenePostSettings().filter === "warm";
    },
  },
  { id: 35, q: "定位到阀门并把它高亮成红色", check: (r, a) => ctxOf(a).highlighted.has("device-0004") && (called(r, "focus_entities") || called(r, "locate_entities")) },
  { id: 36, q: "Pump 2 的详细信息是什么？", check: (r) => called(r, "get_entity_detail") || called(r, "query_entities") },
  { id: 37, q: "把泵1放大到1.5倍", check: () => Math.abs(st("Pump 1").scale3d[0] - 1.5) < 0.01 },
  { id: 38, q: "回到初始视角", check: (r) => called(r, "camera_control") || called(r, "fly_to_bookmark") },
  // Pump 3 原始 yaw≈10.66°：平移不能改动朝向，旋转应在原朝向上叠加
  { id: 39, q: "把泵3抬高1米", check: () => Math.abs(st("Pump 3").rotator.yaw - 10.655) < 0.01 && Math.abs(st("Pump 3").location[1] - 4.2996) < 0.01 },
  { id: 40, q: "把泵3水平旋转90度", check: () => Math.abs(Math.abs(st("Pump 3").rotator.yaw - 10.655) - 90) < 0.5 },
  // 截图复盘中的多步任务：一次调用完成绕行巡航，路径可在下一轮被引用
  { id: 41, q: "让泵2绕着泵3外围巡航一圈，循环不停", check: (r) => called(r, "move_along_path") && v().motion.list().some((m) => m.eid === "device-0002" && m.kind === "path") && r.steps.filter((s) => s.name === "animate_entities").length === 0 },
  { id: 42, q: "用一条闭合路线把泵1、泵3、阀门4连起来", check: (r) => r.steps.some((s) => s.name === "add_path" && s.ok && (s.result.pathIds || []).length === 1) },
  { id: 43, q: "让泵2沿刚才那条路线运动", keep: true, check: (r) => r.steps.some((s) => s.name === "move_along_path" && s.ok && s.args.pathId) && v().motion.list().some((m) => m.eid === "device-0002" && m.kind === "path") },
];

export async function runAgentScenarios(agent, ids) {
  const list = ids && ids.length ? SCENARIOS.filter((s) => ids.includes(s.id)) : SCENARIOS;
  const results = [];
  for (const sc of list) {
    if (!sc.keep) {
      await executeTool("reset_scene", { keepCamera: true }, agent.ctx);
      agent.reset();
    }
    const t0 = performance.now();
    let r;
    try {
      r = await agent.ask(sc.q, {});
    } catch (error) {
      r = { reply: `THROW ${error.message}`, steps: [] };
    }
    let pass = false;
    let err = "";
    try {
      pass = Boolean(sc.check(r, agent));
    } catch (error) {
      err = error.message;
    }
    results.push({
      id: sc.id,
      pass,
      ms: Math.round(performance.now() - t0),
      mode: r.mode,
      q: sc.q,
      steps: r.steps.map((s) => `${s.ok ? "" : "!"}${s.name}(${JSON.stringify(s.args).slice(0, 90)})${s.ok ? "" : ` => ${JSON.stringify(s.result).slice(0, 140)}`}`),
      reply: String(r.reply).slice(0, 160),
      err,
    });
  }
  const passed = results.filter((x) => x.pass).length;
  console.log(`[Agent self-test] ${passed}/${results.length} passed`);
  return results;
}
