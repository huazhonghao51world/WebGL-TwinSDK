/** 执行步骤的中文描述（对话框步骤列表、管理后台共用） */

export const STEP_LABELS = {
  locate_entities: "定位设备",
  query_entities: "检索设备",
  get_entity_detail: "读取设备详情",
  get_scene_summary: "读取案例概况",
  get_scene_state: "读取场景状态",
  measure_distance: "测量距离",
  add_poi: "添加 POI 点位",
  add_text_label: "添加 3D 文字",
  add_range: "绘制范围",
  add_path: "绘制路径",
  add_heatmap: "生成热力图",
  add_highlight_area: "突出显示区域",
  clear_agent_overlays: "清除标注",
  highlight_entities: "高亮设备",
  outline_entities: "设备描边",
  set_visible: "设置显隐",
  transform_entities: "变换设备",
  focus_entities: "相机聚焦",
  camera_control: "相机操作",
  set_camera_mode: "切换相机模式",
  fly_to_bookmark: "切换视角",
  follow_entity: "相机跟随",
  set_environment: "设置环境",
  animate_entities: "设备运动",
  move_along_path: "沿路径运动",
  play_animation: "模型动画",
  set_clipping: "剖切",
  capture_screenshot: "截图",
  play_tour: "路线漫游",
  reset_scene: "场景复位",
};

/** 常用案例专属函数（case_ 前缀）中文名；未列出的显示为"案例函数 xxx" */
const CASE_LABELS = {
  getCatalog: "读取设备台账",
  applyDeviceStates: "下发设备状态",
  getDeviceStates: "读取设备状态",
  focusDevice: "聚焦设备",
  raiseAlarm: "触发报警",
  clearAlarm: "解除报警",
  setHealthView: "健康视图着色",
  clearHealthView: "关闭健康视图",
  explodeDevice: "爆炸拆解",
  collapseDevice: "拆解复原",
  getPartInfo: "查询构件",
  xray: "透视建筑",
  setMaterial: "调节 PBR 材质",
  startProduction: "启动生产仿真",
  stopProduction: "停止生产仿真",
  getProductionStats: "读取生产统计",
  followProduct: "跟随产品",
  stopFollowProduct: "停止产品跟随",
  followDevice: "跟随设备",
  stopFollowDevice: "停止设备跟随",
  getStock: "读取库存",
  showStock: "库存可视化",
  retrieveStock: "出库作业",
  playTraceability: "生产溯源",
  getTraceProgress: "溯源进度",
  stopTraceability: "停止溯源",
  startLayoutEdit: "进入布局编辑",
  setLayoutTool: "切换编辑工具",
  stopLayoutEdit: "退出布局编辑",
  getLayout: "读取布局方案",
  applyLayout: "应用布局方案",
  resetLayout: "复原布局",
  simulateWorkflow: "作业仿真",
  clearSimulation: "清除仿真",
  measureArea: "面积测量",
  clearMeasurements: "清除测量",
  setTimeOfDay: "设置时间光照",
  setLighting: "调节光照",
  setAmbientOcclusion: "环境光遮蔽",
  startFirstPerson: "第一人称漫游",
  stopFirstPerson: "退出第一人称",
  resetScene: "复位案例效果",
};

export function toolLabel(name) {
  if (STEP_LABELS[name]) return STEP_LABELS[name];
  if (typeof name === "string" && name.startsWith("case_")) {
    const fn = name.slice(5);
    return CASE_LABELS[fn] || `案例函数 ${fn}`;
  }
  return name;
}

const ACTION_LABELS = { spin: "自转", float: "上下浮动", pulse: "呼吸缩放", move_to: "移动", stop: "停止" };

export function describeStep(step) {
  const name = step && step.name;
  const args = (step && step.args) || {};
  const r = (step && step.result) || {};
  let label = toolLabel(name);
  if ((name === "highlight_entities" || name === "outline_entities") && args.enable === false) label = name === "highlight_entities" ? "取消高亮" : "取消描边";
  if (step && !step.ok) return `${label}：${(r && r.error) || "失败"}`;
  if (name === "query_entities" || name === "locate_entities") {
    const cond = Object.entries(args)
      .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
      .join(", ");
    return `${label}${cond ? `（${cond}）` : ""} → ${r.total} 个`;
  }
  if (name === "move_along_path") {
    const target = r.around ? `绕 ${r.around}` : `${r.points} 点路线`;
    return `${label}：${r.entity} ${target}，全程 ${r.lengthM} m / ${r.lapSeconds} s${r.loop ? "，循环" : ""}`;
  }
  if (name === "add_path" && typeof r.added === "number") return `${label} ${r.added} 条${r.lengthM ? `（${r.lengthM} m）` : ""}`;
  if (name === "animate_entities") return `${label}：${ACTION_LABELS[args.action] || args.action || ""}${typeof r.count === "number" ? ` ${r.count} 个` : ""}`;
  if (typeof r.added === "number") return `${label} ${r.added} 个`;
  if (typeof r.count === "number") return `${label} ${r.count} 个`;
  if (name === "focus_entities") return `${label} ${r.focused} 个`;
  if (name === "measure_distance") return `${label}：${r.from} → ${r.to} = ${r.distance} m`;
  if (name === "set_environment" && r.applied) return `${label}：${Object.entries(r.applied).map(([k, v]) => `${k}=${v}`).join(", ")}`;
  if (name === "camera_control") return `${label}：${args.action || ""}`;
  if (name === "play_tour") return r.stopped ? "停止漫游" : `${label}：${(r.stops || []).join(" → ")}`;
  if (typeof name === "string" && name.startsWith("case_") && args.id) return `${label}：${args.id}`;
  return label;
}

/** 用户反馈选项（消费侧按钮与管理后台筛选共用） */
export const RATING_OPTIONS = [
  { value: "satisfied", label: "满意" },
  { value: "partial", label: "部分满足" },
  { value: "unsatisfied", label: "不符合" },
];
export const REASON_OPTIONS = [
  { value: "not_executed", label: "没有执行" },
  { value: "wrong_result", label: "结果不对" },
  { value: "misunderstood", label: "理解错了" },
  { value: "incomplete", label: "没做完" },
  { value: "slow", label: "太慢" },
  { value: "other", label: "其他" },
];
