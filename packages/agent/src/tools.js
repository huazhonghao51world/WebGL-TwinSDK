import { getCustomApi, getViewer, recordExternalCall, traceSdkCalls } from "./host.js";
import {
  briefModel,
  getBookmark,
  getCatalog,
  getModel,
  getSceneSummary,
  nodeBox,
  queryModels,
  resolveEntityRefs,
} from "./catalog.js";
import { normalizeColorFamily } from "./color.js";

/**
 * Agent 工具集：OpenAI function-calling 格式的定义 + 前端执行器（SDK 白名单）。
 * - 大模型只负责编排；实体筛选、坐标/包围盒计算全部在本地基于案例数据完成
 * - 实体参数可以是 id、业务编号或设备名称；省略时默认作用于上一次 query_entities 的结果（多轮指代）
 * - Agent 创建/修改的一切（覆盖物、高亮、显隐、变换、运动、剖切、环境）都记录在 ctx 中，reset_scene 可一键恢复
 */

export const AGENT_TAG = "agent-";
const TAGS = {
  poi: "agent-poi",
  text: "agent-text",
  range: "agent-range",
  path: "agent-path",
  heatmap: "agent-heatmap",
  area: "agent-area",
  measure: "agent-measure",
};
const ALL_TAGS = Object.values(TAGS);
const MAX_RETURN = 30;
const MAX_BATCH = 200;
const TOOL_TIMEOUT_MS = 20000;

const WEATHERS = ["Sunny", "Cloudy", "PartlyCloudy", "Overcast", "LightRain", "ModerateRain", "HeavyRain", "LightSnow", "ModerateSnow", "HeavySnow", "Foggy", "Sand", "Haze", "auto"];
const FILTERS = ["none", "grayscale", "sepia", "cold", "warm"];
const RANGE_TYPES = ["wave", "loop_line", "grid", "stripe", "bias", "box_wave_line", "box_wave", "box_solid_line", "box_solid", "technology_01", "technology_02", "classic_01", "classic_02", "minimalist_01", "minimalist_02", "industrial_01"];
const PATH_TYPES = ["fit_solid", "adaptive_solid", "solid", "arrow", "arrow_dot", "dashed_dot", "arrow_dashed", "flash", "scan_line", "brimless_arrow", "railway", "round_pipe", "square_pipe", "dashed_line", "pipe1", "pipe2"];
const FAMILY_HEX = {
  red: "ff3b30",
  orange: "ff9500",
  yellow: "ffd400",
  green: "34c759",
  cyan: "32d6e6",
  blue: "1677ff",
  purple: "af52de",
  pink: "ff6fb5",
  white: "ffffff",
  gray: "8e8e93",
  black: "222222",
};

/* ------------------------------------------------------------------ schema 片段 */

const entitiesParam = {
  type: "array",
  items: { type: "string" },
  description: "设备 id / 业务编号 / 名称列表。省略则使用上一次 query_entities 的结果。",
};
const colorParam = (def) => ({ type: "string", description: `颜色：HEX（如 ff3b30）或颜色词（红/黄/蓝…），默认 ${def}` });
const obj = (properties, required) => ({ type: "object", properties, ...(required ? { required } : {}) });

export const TOOL_DEFINITIONS = [
  // ---------------- 查询
  {
    name: "locate_entities",
    description:
      "【查看/查找/定位/标注设备的首选，一次完成】按条件检索设备，并一次性完成：清除旧标注 → 打 POI → 描边 → 相机聚焦。可用参数关闭不需要的效果。",
    parameters: obj({
      color: { type: "string", description: "颜色/色系，如 黄色、red" },
      nameKeyword: { type: "string", description: "名称/业务编号/自定义属性关键字（AND），须用案例实际名称用词" },
      groupKeyword: { type: "string", description: "所属分组名称关键字" },
      entities: { type: "array", items: { type: "string" }, description: "直接指定设备 id / 业务编号 / 名称" },
      nearEntity: { type: "string", description: "以该设备为中心做空间检索，配合 radius" },
      radius: { type: "number", description: "空间检索半径（米），默认 10" },
      poi: { type: "boolean", description: "打 POI，默认 true" },
      outline: { type: "boolean", description: "描边（不改变设备本身颜色），默认 true" },
      highlight: { type: "boolean", description: "整体染色高亮，会覆盖设备原有颜色，默认 false；用户明确要求\"高亮成某色\"时才开启" },
      highlightColor: colorParam("ffd400"),
      focus: { type: "boolean", description: "相机聚焦，默认 true" },
      clearPrevious: { type: "boolean", description: "先清除之前的标注，默认 true" },
    }),
  },
  {
    name: "query_entities",
    description:
      "在案例全部设备中按条件检索（条件 AND）。返回命中总数与前若干条（id、名称、业务编号、分组、颜色、坐标、可播放动画）。对设备做可视化操作前通常先调用本工具。不传任何条件则返回全部设备。",
    parameters: obj({
      color: { type: "string", description: "颜色/色系，如 黄色、red、蓝。按实际渲染材质色归类匹配" },
      nameKeyword: { type: "string", description: "名称/业务编号/自定义属性中的关键字，多个空格分隔（AND）。须使用案例中的实际名称用词（可能是英文）" },
      groupKeyword: { type: "string", description: "所属分组（父节点）名称关键字" },
      entities: { type: "array", items: { type: "string" }, description: "按 id / 业务编号 / 名称精确指定" },
      nearEntity: { type: "string", description: "以该设备（id/名称）为中心做空间范围检索，配合 radius" },
      nearPoint: { type: "array", items: { type: "number" }, description: "以坐标 [x,y,z] 为中心检索，配合 radius" },
      radius: { type: "number", description: "空间检索半径（米），默认 10" },
      visible: { type: "boolean", description: "只查当前可见(true)/隐藏(false)的设备" },
      hasAnimation: { type: "boolean", description: "只查带动画片段的设备" },
    }),
  },
  {
    name: "get_entity_detail",
    description: "获取设备完整信息：坐标、包围盒尺寸、材质、动画片段、自定义属性 customData、当前可见性。",
    parameters: obj({ entities: entitiesParam }),
  },
  {
    name: "get_scene_summary",
    description: "获取案例概况：设备数、类别词表、颜色分布、分组、书签、带动画设备。",
    parameters: obj({}),
  },
  {
    name: "get_scene_state",
    description: "获取当前场景运行状态：相机模式与位姿、时间/天气/滤镜、当前视野内设备、Agent 添加的覆盖物数量、运行中的运动、剖切状态。",
    parameters: obj({}),
  },
  {
    name: "measure_distance",
    description: "计算两个设备（包围盒中心）之间的距离，可在场景中画出测量线和距离标注。",
    parameters: obj(
      {
        from: { type: "string", description: "起点设备 id/名称" },
        to: { type: "string", description: "终点设备 id/名称" },
        draw: { type: "boolean", description: "是否在场景中绘制测量线，默认 true" },
      },
      ["from", "to"]
    ),
  },

  // ---------------- 标注 / 覆盖物
  {
    name: "add_poi",
    description: "在设备顶部打 POI 点位标注（带文字标签）。",
    parameters: obj({
      entities: entitiesParam,
      labelField: { type: "string", enum: ["name", "businessId", "none"], description: "标签内容，默认 name" },
      labelText: { type: "string", description: "自定义标签文本（对所有点位生效，优先于 labelField）" },
    }),
  },
  {
    name: "add_text_label",
    description: "在设备上方添加 3D 立体文字（或在指定坐标添加）。",
    parameters: obj(
      {
        text: { type: "string", description: "文字内容，可用 {name} 代入设备名" },
        entities: entitiesParam,
        location: { type: "array", items: { type: "number" }, description: "不针对设备时的坐标 [x,y,z]" },
        color: colorParam("1b60ff"),
        style: { type: "string", enum: ["plain", "reflection", "metal", "technology", "classic", "minimalist", "industrial"] },
      },
      ["text"]
    ),
  },
  {
    name: "add_range",
    description: "在设备周围绘制圆形范围/电子围栏（每个设备一个，或 merge=true 时圈住全部设备的一个大范围），也可按中心坐标+半径绘制。",
    parameters: obj({
      entities: entitiesParam,
      merge: { type: "boolean", description: "所有设备合并为一个范围，默认 false" },
      center: { type: "array", items: { type: "number" }, description: "不针对设备时的中心 [x,y,z]" },
      radius: { type: "number", description: "半径（米），默认按设备尺寸自动计算" },
      color: colorParam("2f8cff"),
      style: { type: "string", enum: RANGE_TYPES, description: "围栏样式，默认 wave" },
      height: { type: "number", description: "围墙高度（米），默认 2" },
    }),
  },
  {
    name: "add_path",
    description: "按顺序连接多个设备绘制路径/管线/流向（至少 2 个），或按坐标点绘制。arc=true 时绘制抛物线（飞线）。返回 pathIds，可直接传给 move_along_path 让设备沿该路径运动。",
    parameters: obj({
      entities: { type: "array", items: { type: "string" }, description: "按连接顺序排列的设备 id/名称（≥2）。省略则按上一次查询结果顺序" },
      points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "不针对设备时的坐标点 [[x,y,z],...]" },
      closed: { type: "boolean", description: "首尾相连形成闭合环线，默认 false" },
      arc: { type: "boolean", description: "抛物线飞线（两两相连），默认 false" },
      color: colorParam("ff8a2a"),
      style: { type: "string", enum: PATH_TYPES, description: "路径样式，默认 arrow" },
      width: { type: "number", description: "线宽（米），默认 0.3" },
    }),
  },
  {
    name: "add_heatmap",
    description: "以设备位置生成热力图。数值取自 customData 的某个字段（valueField），否则每个设备值为 1。",
    parameters: obj({
      entities: entitiesParam,
      valueField: { type: "string", description: "customData 中的数值字段名" },
      radius: { type: "number", description: "热力笔刷直径（米），默认按设备尺寸" },
    }),
  },
  {
    name: "add_highlight_area",
    description: "突出显示设备所在区域：区域内正常显示，区域外压暗。",
    parameters: obj({
      entities: entitiesParam,
      padding: { type: "number", description: "区域外扩（米），默认 2" },
      color: colorParam("ffd23f"),
    }),
  },
  {
    name: "clear_agent_overlays",
    description: "清除 Agent 添加的覆盖物（POI、文字、范围、路径、热力图、高亮区域、测量线）以及设备高亮/描边。开始新的查看任务前应先调用。",
    parameters: obj({
      types: {
        type: "array",
        items: { type: "string", enum: Object.keys(TAGS).concat(["highlight", "outline"]) },
        description: "只清除指定类型；省略则全部清除",
      },
    }),
  },

  // ---------------- 设备外观 / 显隐 / 变换
  {
    name: "highlight_entities",
    description: "高亮设备（模型着色），enable=false 取消。",
    parameters: obj({ entities: entitiesParam, enable: { type: "boolean", description: "默认 true" }, color: colorParam("ffd400") }),
  },
  {
    name: "outline_entities",
    description: "给设备加描边轮廓，enable=false 取消。",
    parameters: obj({ entities: entitiesParam, enable: { type: "boolean", description: "默认 true" }, color: colorParam("ffb020") }),
  },
  {
    name: "set_visible",
    description: "显示/隐藏设备。only=true 表示只显示这些设备、隐藏其余全部；restoreAll=true 恢复显示全部设备。",
    parameters: obj({
      entities: entitiesParam,
      visible: { type: "boolean", description: "显示 true / 隐藏 false，默认 true" },
      only: { type: "boolean", description: "仅显示这些设备（隐藏其他所有设备）" },
      restoreAll: { type: "boolean", description: "恢复显示全部设备，忽略其他参数" },
    }),
  },
  {
    name: "transform_entities",
    description: "移动/旋转/缩放设备。offset 为相对位移（米，Y 向上）；location 为绝对坐标；rotation 为在当前朝向上追加的旋转角度（度，yaw 为水平转向）；scale 为相对原始尺寸的缩放倍数。只传需要的字段。reset=true 恢复原始位姿。",
    parameters: obj({
      entities: entitiesParam,
      offset: { type: "array", items: { type: "number" }, description: "相对位移 [dx,dy,dz]" },
      location: { type: "array", items: { type: "number" }, description: "绝对坐标 [x,y,z]（仅单个设备）" },
      rotation: { ...obj({ pitch: { type: "number" }, yaw: { type: "number" }, roll: { type: "number" } }), description: "相对旋转角度（度）" },
      scale: { type: "number", description: "等比缩放倍数（相对原始尺寸）" },
      reset: { type: "boolean", description: "恢复原始位姿" },
    }),
  },

  // ---------------- 相机
  {
    name: "focus_entities",
    description: "相机飞行聚焦到设备（多个时聚焦到整体范围）。",
    parameters: obj({ entities: entitiesParam, durationMs: { type: "number", description: "默认 1200" } }),
  },
  {
    name: "camera_control",
    description: "相机操作：reset 回到初始视角；move 平移；rotate 绕目标旋转；auto_rotate 开始环绕自转；stop_rotate 停止自转；stop 停止飞行。",
    parameters: obj(
      {
        action: { type: "string", enum: ["reset", "move", "rotate", "auto_rotate", "stop_rotate", "stop"] },
        direction: { type: "string", enum: ["forward", "backward", "left", "right", "up", "down"], description: "move/rotate 方向（rotate 仅 left/right/up/down）" },
        distance: { type: "number", description: "move 距离（米），默认 5" },
        angle: { type: "number", description: "rotate 角度（度），默认 45" },
        speed: { type: "number", description: "auto_rotate 速度，默认 1" },
        clockwise: { type: "boolean", description: "auto_rotate 方向，默认 true" },
      },
      ["action"]
    ),
  },
  {
    name: "set_camera_mode",
    description: "切换相机模式：RTS 轨道观察（默认）、FPS 第一人称漫游、TPS 第三人称。",
    parameters: obj({ mode: { type: "string", enum: ["RTS", "FPS", "TPS"] } }, ["mode"]),
  },
  {
    name: "fly_to_bookmark",
    description: "切换到案例预设视角（书签），按 id 或名称。",
    parameters: obj({ bookmark: { type: "string" } }, ["bookmark"]),
  },
  {
    name: "follow_entity",
    description: "相机跟随设备（通常配合设备运动），stop=true 停止跟随。",
    parameters: obj({ entity: { type: "string", description: "设备 id/名称" }, stop: { type: "boolean" } }),
  },

  // ---------------- 环境
  {
    name: "set_environment",
    description:
      "设置场景环境：时间（HH:mm，如 夜晚 20:00、黄昏 18:30、正午 12:00）、天气、画面滤镜与后处理。reset=true 恢复案例默认环境。只传需要修改的字段。",
    parameters: obj({
      time: { type: "string", description: "HH:mm" },
      weather: { type: "string", enum: WEATHERS, description: "晴 Sunny / 多云 Cloudy / 阴 Overcast / 小雨 LightRain / 中雨 ModerateRain / 大雨 HeavyRain / 小雪 LightSnow / 中雪 ModerateSnow / 大雪 HeavySnow / 雾 Foggy / 沙尘 Sand / 霾 Haze" },
      filter: { type: "string", enum: FILTERS, description: "滤镜：黑白 grayscale / 怀旧 sepia / 冷色 cold / 暖色 warm / 无 none" },
      exposure: { type: "number", description: "曝光，默认 1" },
      saturation: { type: "number", description: "饱和度，默认 1" },
      contrast: { type: "number", description: "对比度，默认 1" },
      bloomIntensity: { type: "number", description: "泛光强度，默认 0" },
      durationSeconds: { type: "number", description: "过渡时长（秒），默认 1" },
      reset: { type: "boolean", description: "恢复默认环境" },
    }),
  },

  // ---------------- 运动 / 动画
  {
    name: "animate_entities",
    description:
      "让设备运动：spin 原地自转；float 上下浮动；pulse 呼吸缩放；move_to 移动到坐标/另一设备旁；stop 停止运动并复原。",
    parameters: obj(
      {
        action: { type: "string", enum: ["spin", "float", "pulse", "move_to", "stop"] },
        entities: entitiesParam,
        axis: { type: "string", enum: ["X", "Y", "Z"], description: "spin 轴，默认 Y" },
        speed: { type: "number", description: "spin 角速度（度/秒），默认 60" },
        clockwise: { type: "boolean", description: "spin 方向，默认 true" },
        amplitude: { type: "number", description: "float 幅度（米）默认 0.5；pulse 放大比例默认 0.2" },
        target: { type: "array", items: { type: "number" }, description: "move_to 目标坐标 [x,y,z]" },
        waypoints: { type: "array", items: { type: "array", items: { type: "number" } }, description: "move_to 依次经过的多个坐标 [[x,y,z],...]（单次连续运动，朝向随路线）" },
        targetEntity: { type: "string", description: "move_to 目标设备 id/名称（移动到其旁边）" },
        durationSeconds: { type: "number", description: "单次动作时长（秒），默认 2" },
        loop: { type: "boolean", description: "float/pulse 是否循环，默认 true" },
      },
      ["action"]
    ),
  },
  {
    name: "move_along_path",
    description:
      "让设备或 POI 标记点沿路径持续运动（巡航/巡逻/巡检/绕行一圈），一次调用完成，无需多次 move_to。路线三选一：pathId（add_path 或之前 move_along_path 返回的 id）、aroundEntity（绕某个模型/建筑外围一圈）、points（坐标点）。" +
      "运动体：entity 为设备；marker=true 时新建一个 POI 标记点（如\"巡检车辆/巡检点\"）沿路线移动；entity 也可填之前返回的 markerId。模型内部节点设备（如 AGV）无法直接移动，会自动生成同名标记点代替。",
    parameters: obj(
      {
        entity: { type: "string", description: "运动的设备 id/名称或 markerId；省略则用上一次查询结果中的唯一设备" },
        marker: { type: "boolean", description: "新建 POI 标记点作为运动体，默认 false" },
        markerLabel: { type: "string", description: "标记点文字，默认\"巡检点\"或设备名" },
        pathId: { type: "string", description: "已绘制路径的 id（add_path 返回的 pathIds[0]）" },
        aroundEntity: { type: "string", description: "绕行目标（模型/建筑/设备）的 id 或名称" },
        margin: { type: "number", description: "绕行时与目标包围盒的距离（米），默认 3" },
        points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "路径坐标点 [[x,y,z],...]（≥2）" },
        closed: { type: "boolean", description: "points 是否首尾闭合，默认 false；aroundEntity 始终闭合" },
        speed: { type: "number", description: "速度（米/秒）；与 lapSeconds 二选一" },
        lapSeconds: { type: "number", description: "走完一圈/全程的时长（秒），默认按长度自动计算" },
        loop: { type: "boolean", description: "循环往复不停，默认 true；false 只走一遍" },
        showPath: { type: "boolean", description: "显示路线，默认 true" },
        color: colorParam("32d6e6"),
      },
      []
    ),
  },
  {
    name: "play_animation",
    description: "播放/暂停/继续/停止设备模型自带的动画片段（clip，如风机旋转）。可用片段见 query_entities 返回的 clips。",
    parameters: obj(
      {
        action: { type: "string", enum: ["play", "pause", "resume", "stop"] },
        entity: { type: "string", description: "设备 id/名称（play 时必填）" },
        clip: { type: "string", description: "片段名，默认该设备第一个片段" },
        loop: { type: "boolean", description: "默认 true" },
        rate: { type: "number", description: "播放倍速，默认 1" },
      },
      ["action"]
    ),
  },

  // ---------------- 分析 / 工具
  {
    name: "set_clipping",
    description: "剖切场景（如查看内部结构/楼层）：按轴和位置切开，keep 指定保留哪一侧；action=clear 取消剖切。",
    parameters: obj(
      {
        action: { type: "string", enum: ["set", "clear"] },
        axis: { type: "string", enum: ["x", "y", "z"], description: "y 为竖直方向（水平切开）" },
        position: { type: "number", description: "切面位置（米）。省略则取目标设备中部" },
        entities: { type: "array", items: { type: "string" }, description: "以这些设备的中部作为切面位置（可选）" },
        keep: { type: "string", enum: ["below", "above"], description: "保留切面下方/负方向(below)或上方/正方向(above)，默认 below" },
      },
      ["action"]
    ),
  },
  {
    name: "capture_screenshot",
    description: "截取当前三维画面并下载为 PNG 图片。",
    parameters: obj({ fileName: { type: "string" } }),
  },
  {
    name: "play_tour",
    description:
      "按预设视角（书签）顺序进行路线漫游/巡检：依次飞到每个视角，到站自动暂停并弹出该站信息牌（站名 + 附近关键设备），停留后继续。后台播放、立即返回行程表；stop=true 停止漫游。",
    parameters: obj({
      bookmarks: { type: "array", items: { type: "string" }, description: "视角 id/名称，按顺序；省略则使用全部视角" },
      pauseSeconds: { type: "number", description: "每站停留秒数，默认 3" },
      showInfo: { type: "boolean", description: "到站弹信息牌，默认 true" },
      loop: { type: "boolean", description: "循环漫游，默认 false" },
      stop: { type: "boolean", description: "停止当前漫游" },
    }),
  },
  {
    name: "reset_scene",
    description: "一键复位：清除所有覆盖物/高亮/描边，恢复设备显隐与位姿，停止运动和动画，取消剖切，恢复环境，相机回初始视角。",
    parameters: obj({ keepCamera: { type: "boolean", description: "保持当前相机，默认 false" } }),
  },
];

export const OPENAI_TOOLS = TOOL_DEFINITIONS.map((def) => ({ type: "function", function: def }));

/* ------------------------------------------------------------------ 案例专属函数（customApi） */

export const CUSTOM_PREFIX = "case_";
const CUSTOM_TIMEOUT_MS = 90000;
const CUSTOM_RESULT_LIMIT = 6000;
let customCache = { key: "", defs: [] };

function customParamSchema(p) {
  const description = [p.description, p.default !== undefined && p.default !== "" ? `默认 ${JSON.stringify(p.default)}` : ""].filter(Boolean).join("，");
  const enumMatch = String(p.description || "").match(/^([a-z][\w-]*(?:\s*\|\s*[a-z][\w-]*)+)/i);
  switch (p.type) {
    case "number":
      return { type: "number", description };
    case "boolean":
      return { type: "boolean", description };
    case "array":
      return { type: "array", items: /\{/.test(description) ? { type: "object" } : { type: "string" }, description };
    case "object":
    case "nodeRef":
      return { type: "object", description };
    default:
      return { type: "string", description, ...(enumMatch ? { enum: enumMatch[1].split("|").map((s) => s.trim()) } : {}) };
  }
}

/** 当前案例绑定的 customApi → function-calling 定义（名称加 case_ 前缀），随案例版本缓存 */
export function customToolDefinitions() {
  const api = getCustomApi();
  if (!api) return [];
  let list;
  try {
    list = api.list();
  } catch (e) {
    return [];
  }
  const key = list.map((f) => `${f.name}@${f.version}`).join(",");
  if (customCache.key === key) return customCache.defs;
  const defs = list
    .filter((f) => /^[A-Za-z][\w]*$/.test(f.name))
    .map((f) => {
      const params = f.params || [];
      const properties = {};
      params.forEach((p) => (properties[p.name] = customParamSchema(p)));
      const required = params.filter((p) => p.required).map((p) => p.name);
      const summary = [f.title, f.description].filter(Boolean).join("：") || f.name;
      return {
        name: `${CUSTOM_PREFIX}${f.name}`,
        description: `【案例专属·${f.category || "通用"}】${summary}${f.returns ? ` 返回：${String(f.returns).slice(0, 160)}` : ""}`.slice(0, 1000),
        parameters: obj(properties, required.length ? required : undefined),
      };
    });
  customCache = { key, defs };
  return defs;
}

/** 通用工具 + 当前案例专属函数（每轮对话重新获取，案例版本切换后自动更新） */
export function getOpenAITools() {
  return OPENAI_TOOLS.concat(customToolDefinitions().map((def) => ({ type: "function", function: def })));
}

function customMeta(name) {
  const api = getCustomApi();
  if (!api) return null;
  return api.list().find((f) => f.name === name) || null;
}

async function callCustom(name, params) {
  const api = getCustomApi();
  if (!api) throw new Error("当前案例没有可用的案例专属函数");
  const started = performance.now();
  try {
    const result = await api.call(name, params);
    recordExternalCall(`customApi.${name}`, [params], started, { ok: true, result });
    return result;
  } catch (error) {
    recordExternalCall(`customApi.${name}`, [params], started, { ok: false, error: String((error && error.message) || error).slice(0, 300) });
    throw error;
  }
}

/** 设备引用参数（id / cell 以外的设备编号）接受名称 / 业务编号，统一换算为案例函数使用的设备编号 */
function deviceCode(ref) {
  const { ids } = resolveEntityRefs([ref]);
  if (!ids.length) return ref;
  const m = getModel(ids[0]);
  return (m && (m.businessId || m.id)) || ref;
}

async function runCustomTool(fullName, args, ctx) {
  const name = fullName.slice(CUSTOM_PREFIX.length);
  const meta = customMeta(name);
  if (!meta) throw new Error(`当前案例没有专属函数 ${name}`);
  const params = { ...args };
  const declared = new Set((meta.params || []).map((p) => p.name));
  for (const key of Object.keys(params)) if (!declared.has(key)) delete params[key];
  const idParam = (meta.params || []).find((p) => p.name === "id");
  if (idParam) {
    if (params.id !== undefined) params.id = deviceCode(String(params.id));
    else if (idParam.required && ctx.lastIds.length === 1) params.id = deviceCode(ctx.lastIds[0]);
  }
  if (Array.isArray(params.states)) params.states = params.states.map((s) => (s && typeof s === "object" && s.id ? { ...s, id: deviceCode(String(s.id)) } : s));
  if (params.values && typeof params.values === "object" && !Array.isArray(params.values)) {
    params.values = Object.fromEntries(Object.entries(params.values).map(([k, v]) => [deviceCode(k), Number(v)]));
  }
  for (const p of meta.params || []) if (p.type === "number" && typeof params[p.name] === "string" && params[p.name] !== "") params[p.name] = Number(params[p.name]);
  const result = await callCustom(name, params);
  if (params.id) {
    const { ids } = resolveEntityRefs([params.id]);
    if (ids.length) ctx.lastIds = ids;
  }
  let text;
  try {
    text = JSON.stringify(result === undefined ? null : result);
  } catch (e) {
    return { done: true };
  }
  if (text && text.length > CUSTOM_RESULT_LIMIT) return { truncated: true, preview: text.slice(0, CUSTOM_RESULT_LIMIT) };
  return result === undefined || result === null ? { done: true } : typeof result === "object" ? result : { value: result };
}

/* ------------------------------------------------------------------ 上下文 */

export function createToolContext() {
  return {
    lastIds: [],
    highlighted: new Set(),
    outlined: new Set(),
    highlightedNodes: new Set(),
    outlinedNodes: new Set(),
    nodeOutlineColor: "ffb020",
    hidden: new Set(),
    /** 正在进行的路线漫游 { controller, stops } */
    tour: null,
    originalTransforms: new Map(),
    moving: new Set(),
    /** 设备 id → 正在沿其运动的路径 id */
    pathMotions: new Map(),
    /** Agent 创建的可引用对象：id → { kind, label, points, at } */
    objects: new Map(),
    clipping: false,
    envChanged: false,
    following: null,
  };
}

/* ------------------------------------------------------------------ 工具函数 */

function toArray(value) {
  if (value === undefined || value === null || value === "") return [];
  return Array.isArray(value) ? value : [value];
}

function resolveIds(args, ctx, { key = "entities", min = 1, max = MAX_BATCH } = {}) {
  // 兼容大模型常见的参数名偏差
  const refs = toArray(args[key] !== undefined ? args[key] : args.entityIds !== undefined ? args.entityIds : args.entity);
  let ids;
  if (refs.length) {
    const { ids: found, unknown } = resolveEntityRefs(refs);
    if (!found.length) throw new Error(`未找到设备：${unknown.join("、")}。请先用 query_entities 检索`);
    ids = found;
  } else {
    ids = ctx.lastIds.slice();
  }
  if (ids.length < min) throw new Error(min > 1 ? `至少需要 ${min} 个设备` : "没有可操作的设备，请先调用 query_entities 或指定 entities");
  return ids.slice(0, max);
}

function resolveOne(ref, ctx, label = "设备") {
  if (!ref && ctx.lastIds.length === 1) return ctx.lastIds[0];
  if (!ref) throw new Error(`请指定${label}`);
  const { ids } = resolveEntityRefs([ref]);
  if (!ids.length) throw new Error(`未找到${label}：${ref}`);
  return ids[0];
}

function hex(color, fallback) {
  if (!color) return fallback;
  const value = String(color).trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) return value.toLowerCase();
  const family = normalizeColorFamily(value);
  return (family && FAMILY_HEX[family]) || fallback;
}

function withAlpha(color, alpha) {
  return color.length === 8 ? color : color + alpha;
}

/** @returns {[number, number, number]} */
function vec3(value, label) {
  if (!Array.isArray(value) || value.length < 3 || value.slice(0, 3).some((v) => !Number.isFinite(Number(v)))) {
    throw new Error(`${label} 需要为 [x,y,z] 数字数组`);
  }
  return [Number(value[0]), Number(value[1]), Number(value[2])];
}

function boxesOf(ids) {
  const viewer = getViewer();
  const entityIds = [];
  const boxes = [];
  for (const id of ids) {
    const ref = nodeRefOf(id);
    if (!ref) {
      entityIds.push(id);
      continue;
    }
    const box = nodeBox(viewer, ref);
    if (box) boxes.push({ eid: id, ...box });
  }
  if (entityIds.length) boxes.push(...viewer.scene.getBoundingBox(entityIds));
  if (!boxes.length) throw new Error("无法获取设备包围盒");
  return boxes;
}

/** 业务设备若是模型内部节点（DSL 语义实体）返回其 nodeRef，否则 null */
function nodeRefOf(id) {
  const model = getModel(id);
  return model && model.nodeRef ? model.nodeRef : null;
}

function splitNodes(ids) {
  const nodes = [];
  const entities = [];
  ids.forEach((id) => (nodeRefOf(id) ? nodes : entities).push(id));
  return { nodes, entities };
}

function rejectNodes(ids, action) {
  const nodes = ids.filter((id) => nodeRefOf(id));
  if (nodes.length) {
    const names = nodes.slice(0, 3).map((id) => (getModel(id) || {}).name || id).join("、");
    throw new Error(`${names} 是厂房模型内部的设备节点，不支持${action}${getCustomApi() ? "；移动布局请用 case_startLayoutEdit / case_applyLayout，运转动画请用 case_applyDeviceStates / case_startProduction" : ""}`);
  }
}

const NODE_HIGHLIGHT_LAYER = "agent-highlight";
const NODE_OUTLINE_GROUP = "agent-outline";

function syncNodeOutline(ctx, color) {
  const outline = getViewer().outline;
  if (!ctx.outlinedNodes.size) {
    outline.remove(NODE_OUTLINE_GROUP);
    return;
  }
  if (color) ctx.nodeOutlineColor = color;
  outline.set(NODE_OUTLINE_GROUP, Array.from(ctx.outlinedNodes).map(nodeRefOf).filter(Boolean), { color: `#${ctx.nodeOutlineColor || "ffb020"}`, thickness: 2 });
}

/** 对多个包围盒计算取景并飞行（保持当前观察方向） */
async function flyToBox(u, durationMs) {
  const camera = getViewer().camera;
  const pose = camera.getPose();
  let dir = pose.position.map((v, i) => v - pose.target[i]);
  const len = Math.hypot(...dir) || 1;
  dir = len > 1e-6 ? dir.map((v) => v / len) : [0.6, 0.5, 0.6];
  const radius = Math.max(0.5, Math.hypot(...u.size) / 2);
  const dist = (radius / Math.sin((22.5 * Math.PI) / 180)) * 1.2;
  await camera.flyTo({ id: "agent-focus", name: "agent-focus", position: u.center.map((v, i) => v + dir[i] * dist), target: u.center }, durationMs);
}

/**
 * 案例提供 focusDevice（知道厂房 / 机房围护，镜头不会落在墙外）时，厂房内部设备节点优先用它取景。
 * 多台设备：以最靠近整体中心的设备为锚点，按整组尺寸放大取景距离（案例函数遇墙会自动拉近）。
 * 返回 false 表示案例不支持或调用失败，由调用方退回通用取景。
 */
async function focusWithCase(ids, durationMs) {
  const meta = customMeta("focusDevice");
  if (!meta || !(meta.params || []).some((p) => p.name === "id")) return false;
  try {
    const boxes = boxesOf(ids);
    const u = unionBox(boxes);
    /** @type {{ b: any, d: number } | null} */
    let best = null;
    for (const b of boxes) {
      const c = b.min.map((v, i) => (v + b.max[i]) / 2);
      const d = Math.hypot(...c.map((v, i) => v - u.center[i]));
      if (!best || d < best.d) best = { b, d };
    }
    const anchor = best.b;
    const params = { id: deviceCode(anchor.eid || ids[0]), durationMs };
    if (ids.length > 1 && (meta.params || []).some((p) => p.name === "distance")) {
      const one = Math.max(1.2, Math.hypot(...anchor.max.map((v, i) => v - anchor.min[i])) / 2);
      const all = Math.max(1.2, Math.hypot(...u.size) / 2);
      params.distance = Math.min(8, 2.8 * Math.max(1, (all + best.d) / one));
    }
    await callCustom("focusDevice", params);
    return true;
  } catch (e) {
    return false;
  }
}

function unionBox(boxes) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  boxes.forEach((b) => {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  });
  const center = min.map((v, i) => (v + max[i]) / 2);
  const size = min.map((v, i) => max[i] - v);
  return { min, max, center, size };
}

const r2 = (v) => Math.round(v * 100) / 100;

function footprintRadius(box) {
  return Math.max(1, Math.hypot(box.size[0], box.size[2]) / 2);
}

/** 运行时实体状态快照（location / rotator / scale3d / bVisible 等需经 toJSON 读取） */
/** @returns {any} */
function entityRuntime(id) {
  const entity = getViewer().scene.getByEids([id])[0];
  if (!entity) return null;
  return typeof entity.toJSON === "function" ? entity.toJSON() : entity;
}

function rememberTransform(ctx, id) {
  if (ctx.originalTransforms.has(id)) return;
  const entity = entityRuntime(id);
  if (!entity) return;
  ctx.originalTransforms.set(id, {
    location: [...entity.location],
    rotator: { ...entity.rotator },
    scale3d: [...entity.scale3d],
  });
}

async function addCoverings(tag, items) {
  const created = await getViewer().scene.add(items.map((item) => ({ entityName: tag, ...item })));
  return created.map((entity) => entity.eid);
}

/** Agent 创建的可再次引用的对象（路径等），供后续工具调用与多轮对话通过 id 引用 */
function registerObject(ctx, id, info) {
  ctx.objects.set(id, { ...info, at: Date.now() });
  if (ctx.objects.size > 50) ctx.objects.delete(ctx.objects.keys().next().value);
}

function closeLoop(points) {
  const [first] = points;
  const last = points[points.length - 1];
  return first.every((v, i) => Math.abs(v - last[i]) < 1e-6) ? points : [...points, [...first]];
}

function polylineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(...points[i].map((v, k) => v - points[i - 1][k]));
  return length;
}

/** 目标包围盒外扩 margin 的水平矩形环线，从离 start 最近的角点出发 */
function ringAround(box, margin, y, start) {
  const [x0, z0, x1, z1] = [box.min[0] - margin, box.min[2] - margin, box.max[0] + margin, box.max[2] + margin];
  const corners = [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]];
  let nearest = 0;
  corners.forEach((c, i) => {
    if (Math.hypot(c[0] - start[0], c[2] - start[2]) < Math.hypot(corners[nearest][0] - start[0], corners[nearest][2] - start[2])) nearest = i;
  });
  return closeLoop([...corners.slice(nearest), ...corners.slice(0, nearest)].map((p) => p.map(r2)));
}

/** Agent 对象注册表的精简描述（写入 system prompt 与 get_scene_state，供多轮引用） */
export function describeObjects(ctx) {
  const movingOn = new Map(Array.from(ctx.pathMotions.entries()).map(([eid, pathId]) => [pathId, (getModel(eid) || {}).name || eid]));
  return Array.from(ctx.objects.entries()).map(([id, o]) => ({
    id,
    kind: o.kind,
    label: o.label,
    points: o.points ? o.points.length : undefined,
    closed: o.closed || undefined,
    movingEntity: movingOn.get(id),
  }));
}

/* ------------------------------------------------------------------ 执行器 */

const executors = {
  async locate_entities(args, ctx) {
    if (args.clearPrevious !== false) await executors.clear_agent_overlays({}, ctx);
    const query = executors.query_entities(args, ctx);
    const effects = {};
    if (query.total) {
      if (args.poi !== false) effects.poi = (await executors.add_poi({}, ctx)).added;
      if (args.highlight === true) effects.highlight = executors.highlight_entities({ color: args.highlightColor }, ctx).count;
      if (args.outline !== false) effects.outline = executors.outline_entities({}, ctx).count;
      if (args.focus !== false) effects.focus = (await executors.focus_entities({}, ctx)).focused;
    }
    return { ...query, effects };
  },
  query_entities(args, ctx) {
    const filter = {
      color: args.color,
      nameKeyword: args.nameKeyword,
      groupKeyword: args.groupKeyword,
      visible: typeof args.visible === "boolean" ? args.visible : undefined,
    };
    const refs = toArray(args.entities || args.businessIds || args.ids);
    if (refs.length) {
      const { ids, unknown } = resolveEntityRefs(refs);
      filter.ids = ids.length ? ids : ["__none__"];
      if (unknown.length) filter.unknown = unknown;
    }
    if (args.nearEntity || args.nearPoint || args.near) {
      const radius = Number(args.radius || (args.near && args.near.radius)) || 10;
      let point = args.nearPoint || (args.near && args.near.point);
      if (args.nearEntity) {
        const id = resolveOne(args.nearEntity, ctx, "中心设备");
        point = boxesOf([id])[0].center;
        filter.excludeId = id;
      }
      filter.near = { point: vec3(point, "nearPoint"), radius };
    }
    let hits = queryModels(filter);
    if (filter.excludeId) hits = hits.filter((m) => m.id !== filter.excludeId);
    if (args.hasAnimation) hits = hits.filter((m) => m.clips.length);
    ctx.lastIds = hits.map((m) => m.id);
    const result = { total: hits.length, truncated: hits.length > MAX_RETURN, items: hits.slice(0, MAX_RETURN).map(briefModel) };
    if (!hits.length) {
      const summary = getSceneSummary();
      result.hint = `无结果。可用名称词表：${summary.deviceNames.slice(0, 20).join("、")}；颜色分布：${summary.colorFamilies.join("、")}`;
    }
    if (filter.unknown) result.unknown = filter.unknown;
    return result;
  },

  get_entity_detail(args, ctx) {
    const ids = resolveIds(args, ctx, { max: 10 });
    const boxes = new Map(boxesOf(ids).map((b) => [b.eid, b]));
    return ids.map((id) => {
      const m = getModel(id);
      const box = boxes.get(id);
      const runtime = entityRuntime(id);
      return {
        ...briefModel(m),
        size: box ? box.size.map(r2) : undefined,
        center: box ? box.center.map(r2) : undefined,
        metalness: m.metalness,
        roughness: m.roughness,
        assetId: m.assetId,
        visible: runtime ? runtime.bVisible !== false : m.visible,
        customData: m.customData,
      };
    });
  },

  get_scene_summary() {
    return getSceneSummary();
  },

  get_scene_state(args, ctx) {
    const viewer = getViewer();
    const env = viewer.environment.getEnvironment();
    const inView = viewer.picking.getEntitiesInViewport(["Static"]);
    const overlays = {};
    ALL_TAGS.forEach((tag) => {
      const count = viewer.scene.getByEntityName([tag]).length;
      if (count) overlays[tag.replace(AGENT_TAG, "")] = count;
    });
    return {
      camera: { ...viewer.camera.getMode(), selfRotating: viewer.camera.isSelfRotating(), follow: viewer.camera.getFollow() },
      environment: { time: env.skylightTime, weather: env.sceneWeather, filter: env.post.filter, exposure: env.post.exposure },
      devicesInView: inView.slice(0, 30).map((e) => e.entityName || e.eid),
      overlays,
      highlighted: ctx.highlighted.size,
      hidden: ctx.hidden.size,
      motions: viewer.motion.list(),
      animation: viewer.animations.getState(),
      clipping: ctx.clipping,
      agentObjects: describeObjects(ctx),
    };
  },

  async measure_distance(args, ctx) {
    const from = resolveOne(args.from, ctx, "起点设备");
    const to = resolveOne(args.to, ctx, "终点设备");
    const [a, b] = boxesOf([from, to]).sort((x, y) => (x.eid === from ? -1 : y.eid === from ? 1 : 0));
    const distance = getViewer().measurements.distance(a.center, b.center);
    const horizontal = Math.hypot(a.center[0] - b.center[0], a.center[2] - b.center[2]);
    if (args.draw !== false) {
      const lift = Math.max(a.max[1], b.max[1]) + 0.5;
      const p1 = [a.center[0], lift, a.center[2]];
      const p2 = [b.center[0], lift, b.center[2]];
      await addCoverings(TAGS.measure, [
        { type: "Path", polyline: { coordinates: [p1, p2] }, pathStyle: { type: "dashed_line", width: 0.15, color: "ffffffff", opacity: 1 } },
        {
          type: "Text3D",
          location: [(p1[0] + p2[0]) / 2, lift + 0.4, (p1[2] + p2[2]) / 2],
          text3DStyle: { text: `${r2(distance)} m`, color: "ffffffff", faceToCamera: true },
        },
      ]);
    }
    return { from: getModel(from).name, to: getModel(to).name, distance: r2(distance), horizontalDistance: r2(horizontal), heightDifference: r2(Math.abs(a.center[1] - b.center[1])) };
  },

  async add_poi(args, ctx) {
    const ids = resolveIds(args, ctx);
    const field = args.labelField || "name";
    const items = boxesOf(ids).map((box) => {
      const model = getModel(box.eid) || {};
      const label = args.labelText ? String(args.labelText) : field === "none" ? "" : (field === "businessId" && model.businessId) || model.name || "";
      // Y 轴向上：点位放在包围盒顶面中心略上方
      const lift = Math.max(0.3, box.size[1] * 0.1);
      return {
        type: "Poi",
        location: [box.center[0], box.max[1] + lift, box.center[2]],
        customId: model.businessId || box.eid,
        customData: { sourceEid: box.eid, name: model.name },
        poiStyle: { labelContent: [label, "ffffff", "14"] },
      };
    });
    return { added: (await addCoverings(TAGS.poi, items)).length };
  },

  async add_text_label(args, ctx) {
    const text = String(args.text || "").trim();
    if (!text) throw new Error("text 不能为空");
    const color = withAlpha(hex(args.color, "1b60ff"), "ff");
    const style = { color, faceToCamera: true, ...(args.style ? { type: args.style } : {}) };
    let items;
    if (args.location) {
      items = [{ type: "Text3D", location: vec3(args.location, "location"), text3DStyle: { ...style, text: text.slice(0, 256) } }];
    } else {
      const ids = resolveIds(args, ctx, { max: 50 });
      items = boxesOf(ids).map((box) => ({
        type: "Text3D",
        location: [box.center[0], box.max[1] + Math.max(0.5, box.size[1] * 0.2), box.center[2]],
        text3DStyle: { ...style, text: text.replace(/\{name\}/g, (getModel(box.eid) || {}).name || "").slice(0, 256) },
      }));
    }
    return { added: (await addCoverings(TAGS.text, items)).length };
  },

  async add_range(args, ctx) {
    const color = withAlpha(hex(args.color, "2f8cff"), "ff");
    const rangeStyle = {
      type: RANGE_TYPES.includes(args.style) ? args.style : "wave",
      color,
      fillAreaType: "solid",
      fillAreaColor: color.slice(0, 6) + "33",
      height: Number.isFinite(Number(args.height)) && args.height !== undefined ? Math.max(0, Number(args.height)) : 2,
    };
    const circle = (center, baseY, radius) => ({
      type: "Range",
      circlePolygon2D: { center: [center[0], center[2]], radius, coordZ: baseY },
      rangeStyle,
    });
    let items;
    if (args.center) {
      const c = vec3(args.center, "center");
      items = [circle(c, c[1], Number(args.radius) || 5)];
    } else {
      const boxes = boxesOf(resolveIds(args, ctx));
      if (args.merge) {
        const u = unionBox(boxes);
        items = [circle(u.center, u.min[1], Number(args.radius) || footprintRadius(u) + 1)];
      } else {
        items = boxes.map((b) => circle(b.center, b.min[1], Number(args.radius) || footprintRadius(b) + 0.5));
      }
    }
    return { added: (await addCoverings(TAGS.range, items)).length, radius: r2(items[0].circlePolygon2D.radius) };
  },

  async add_path(args, ctx) {
    let points;
    let names = [];
    if (args.points) {
      points = toArray(args.points).map((p) => vec3(p, "points"));
    } else {
      const ids = resolveIds(args, ctx, { min: 2, max: 100 });
      const boxes = new Map(boxesOf(ids).map((b) => [b.eid, b]));
      points = ids.filter((id) => boxes.has(id)).map((id) => boxes.get(id).center);
      names = ids.map((id) => (getModel(id) || {}).name);
    }
    if (points.length < 2) throw new Error("至少需要 2 个点");
    if (args.closed && !args.arc && points.length >= 3) points = closeLoop(points);
    const color = withAlpha(hex(args.color, "ff8a2a"), "ff");
    const width = Number(args.width) > 0 ? Number(args.width) : 0.3;
    let items;
    if (args.arc) {
      items = [];
      for (let i = 0; i < points.length - 1; i++) {
        const span = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][2] - points[i][2]);
        items.push({
          type: "Parabola",
          polyline: { coordinates: [points[i], points[i + 1]] },
          parabolaStyle: { type: "arrow", color, width, topHeight: Math.max(1, span * 0.4) },
        });
      }
    } else {
      items = [
        {
          type: "Path",
          polyline: { coordinates: points },
          pathStyle: { type: PATH_TYPES.includes(args.style) ? args.style : "arrow", color, width, opacity: 1 },
        },
      ];
    }
    const pathIds = await addCoverings(TAGS.path, items);
    if (!args.arc) registerObject(ctx, pathIds[0], { kind: "path", label: names.length ? names.join("→") : `${points.length} 点路径`, points, closed: Boolean(args.closed) });
    return {
      added: pathIds.length,
      pathIds: args.arc ? undefined : pathIds,
      points: points.length,
      lengthM: r2(polylineLength(points)),
      order: names.length ? names : undefined,
    };
  },

  async add_heatmap(args, ctx) {
    const ids = resolveIds(args, ctx);
    const boxes = boxesOf(ids);
    const field = args.valueField;
    let missing = 0;
    const features = boxes.map((b) => {
      const data = (getModel(b.eid) || {}).customData;
      let value = 1;
      if (field) {
        const raw = data && typeof data === "object" ? data[field] : undefined;
        if (Number.isFinite(Number(raw))) value = Number(raw);
        else missing++;
      }
      return { point: [b.center[0], b.min[1], b.center[2]], value };
    });
    const values = features.map((f) => f.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const diameter = Number(args.radius) > 0 ? Number(args.radius) : Math.max(4, ...boxes.map((b) => footprintRadius(b) * 3));
    const added = (await addCoverings(TAGS.heatmap, [
      {
        type: "HeatMap",
        points: { features },
        heatMapStyle: { brushDiameter: diameter, mappingValueRange: [min === max ? 0 : min, max || 1] },
      },
    ])).length;
    return { added, points: features.length, valueRange: [min, max], missingValue: missing || undefined };
  },

  async add_highlight_area(args, ctx) {
    const u = unionBox(boxesOf(resolveIds(args, ctx)));
    const pad = Number.isFinite(Number(args.padding)) && args.padding !== undefined ? Number(args.padding) : 2;
    const [x0, z0, x1, z1] = [u.min[0] - pad, u.min[2] - pad, u.max[0] + pad, u.max[2] + pad];
    const color = hex(args.color, "ffd23f").slice(0, 6);
    const added = (await addCoverings(TAGS.area, [
      {
        type: "HighlightArea",
        polygon2D: { coordinates: [[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]], coordZ: u.min[1] },
        highlightAreaStyle: { interiorColor: `${color}30`, exteriorOutlineColor: `${color}ff` },
      },
    ])).length;
    return { added, area: [r2(x1 - x0), r2(z1 - z0)] };
  },

  async clear_agent_overlays(args, ctx) {
    const viewer = getViewer();
    const types = toArray(args.types);
    const all = !types.length;
    const tags = all ? ALL_TAGS : types.filter((t) => TAGS[t]).map((t) => TAGS[t]);
    if ((tags.includes(TAGS.path) || tags.includes(TAGS.poi)) && ctx.pathMotions.size) {
      // 路径/标记点删除前先停掉相关运动，避免运动引用已删除的对象
      for (const id of Array.from(ctx.pathMotions.keys())) {
        const isMarker = (ctx.objects.get(id) || {}).kind === "marker";
        if (!tags.includes(TAGS.path) && !isMarker) continue;
        await viewer.motion.stop(id, undefined, { restore: !isMarker });
        ctx.moving.delete(id);
        ctx.pathMotions.delete(id);
      }
    }
    const removed = tags.length ? await viewer.scene.clearByEntityName(tags) : 0;
    if (tags.includes(TAGS.path) || tags.includes(TAGS.poi)) {
      for (const [id, o] of ctx.objects) if ((o.kind === "path" && tags.includes(TAGS.path)) || (o.kind === "marker" && tags.includes(TAGS.poi))) ctx.objects.delete(id);
    }
    if ((all || types.includes("highlight")) && ctx.highlighted.size) {
      viewer.scene.setEntityHighlight({ entities: Array.from(ctx.highlighted), bHighlight: false });
      ctx.highlighted.clear();
    }
    if ((all || types.includes("highlight")) && ctx.highlightedNodes.size) {
      viewer.extensions.clearNodeColors(NODE_HIGHLIGHT_LAYER);
      ctx.highlightedNodes.clear();
    }
    if ((all || types.includes("outline")) && ctx.outlined.size) {
      viewer.scene.setEntityOutline({ entities: Array.from(ctx.outlined), bOutline: false });
      ctx.outlined.clear();
    }
    if ((all || types.includes("outline")) && ctx.outlinedNodes.size) {
      ctx.outlinedNodes.clear();
      syncNodeOutline(ctx);
    }
    return { removedOverlays: removed };
  },

  highlight_entities(args, ctx) {
    const viewer = getViewer();
    const ids = resolveIds(args, ctx);
    const enable = args.enable !== false;
    const color = hex(args.color, "ffd400");
    const { nodes, entities } = splitNodes(ids);
    if (entities.length) {
      viewer.scene.setEntityHighlight({
        entities,
        bHighlight: enable,
        ...(enable ? { color: withAlpha(color, "ff") } : {}),
      });
      entities.forEach((id) => (enable ? ctx.highlighted.add(id) : ctx.highlighted.delete(id)));
    }
    for (const id of nodes) {
      viewer.extensions.setNodeColor(nodeRefOf(id), enable ? `#${color.slice(0, 6)}` : null, { id: NODE_HIGHLIGHT_LAYER, priority: 80 });
      if (enable) ctx.highlightedNodes.add(id);
      else ctx.highlightedNodes.delete(id);
    }
    return { count: ids.length, enable };
  },

  outline_entities(args, ctx) {
    const ids = resolveIds(args, ctx);
    const enable = args.enable !== false;
    const color = hex(args.color, "ffb020");
    const { nodes, entities } = splitNodes(ids);
    if (entities.length) {
      getViewer().scene.setEntityOutline({
        entities,
        bOutline: enable,
        ...(enable ? { color: withAlpha(color, "ff"), bCanbeOccluded: false } : {}),
      });
      entities.forEach((id) => (enable ? ctx.outlined.add(id) : ctx.outlined.delete(id)));
    }
    if (nodes.length) {
      nodes.forEach((id) => (enable ? ctx.outlinedNodes.add(id) : ctx.outlinedNodes.delete(id)));
      syncNodeOutline(ctx, enable ? color.slice(0, 6) : undefined);
    }
    return { count: ids.length, enable };
  },

  async set_visible(args, ctx) {
    const viewer = getViewer();
    const catalog = getCatalog();
    const allIds = catalog.models.filter((m) => !m.nodeRef).map((m) => m.id);
    const allNodes = catalog.models.filter((m) => m.nodeRef);
    if (args.restoreAll) {
      const hiddenNow = allIds.filter((id) => {
        const e = entityRuntime(id);
        return e && e.bVisible === false;
      });
      if (hiddenNow.length) await viewer.scene.setVisible(hiddenNow, true);
      const hiddenNodes = allNodes.length ? viewer.hierarchy.getHiddenNodes().length : 0;
      if (hiddenNodes) viewer.hierarchy.showAllNodes();
      ctx.hidden.clear();
      return { restoredFromHidden: hiddenNow.length + hiddenNodes, totalVisible: allIds.length + allNodes.length };
    }
    const ids = resolveIds(args, ctx, { max: allIds.length + allNodes.length });
    const { nodes, entities } = splitNodes(ids);
    const setNodes = (list, visible) => {
      if (list.length) viewer.hierarchy.setNodeVisible(list.map(nodeRefOf), visible);
    };
    if (args.only) {
      const keep = new Set(ids);
      const others = allIds.filter((id) => !keep.has(id));
      if (others.length) await viewer.scene.setVisible(others, false);
      if (entities.length) await viewer.scene.setVisible(entities, true);
      // 节点有父子层级：保留目标节点的祖先与后代，其余叶子节点隐藏
      const related = new Set(nodes);
      const byId = new Map(allNodes.map((m) => [m.id, m]));
      for (const id of nodes) {
        let p = byId.get(id) && byId.get(id).parentId;
        while (p && !related.has(p)) {
          related.add(p);
          p = byId.get(p) && byId.get(p).parentId;
        }
      }
      const isDescendant = (m) => {
        let p = m.parentId;
        while (p) {
          if (keep.has(p)) return true;
          p = byId.get(p) && byId.get(p).parentId;
        }
        return false;
      };
      const hideNodes = allNodes.filter((m) => !related.has(m.id) && !isDescendant(m) && !allNodes.some((c) => c.parentId === m.id)).map((m) => m.id);
      setNodes(hideNodes, false);
      setNodes(nodes, true);
      [...others, ...hideNodes].forEach((id) => ctx.hidden.add(id));
      ids.forEach((id) => ctx.hidden.delete(id));
      return { shown: ids.length, hidden: others.length + hideNodes.length };
    }
    const visible = args.visible !== false;
    if (entities.length) await viewer.scene.setVisible(entities, visible);
    setNodes(nodes, visible);
    ids.forEach((id) => (visible ? ctx.hidden.delete(id) : ctx.hidden.add(id)));
    return { count: ids.length, visible };
  },

  async transform_entities(args, ctx) {
    const viewer = getViewer();
    const ids = resolveIds(args, ctx, { max: 50 });
    if (!args.reset) rejectNodes(ids, "直接移动/旋转/缩放");
    if (args.reset) {
      let restored = 0;
      for (const id of ids) {
        const original = ctx.originalTransforms.get(id);
        if (!original) continue;
        await viewer.scene.setLocation([id], original.location);
        await viewer.scene.setRotator([id], original.rotator);
        await viewer.scene.setScale3d([id], original.scale3d);
        ctx.originalTransforms.delete(id);
        restored++;
      }
      return { restored };
    }
    // 大模型偶尔把未用到的 scale 填 0，视为未提供
    if (args.scale !== undefined && !(Number(args.scale) > 0)) delete args.scale;
    if (!args.offset && !args.location && !args.rotation && args.scale === undefined) throw new Error("请提供 offset / location / rotation / scale 之一");
    if (args.location && ids.length > 1) throw new Error("location 只能用于单个设备，多个设备请用 offset");
    const done = [];
    for (const id of ids) {
      rememberTransform(ctx, id);
      const entity = entityRuntime(id);
      const original = ctx.originalTransforms.get(id);
      if (!entity || !original) continue;
      if (args.location) await viewer.scene.setLocation([id], vec3(args.location, "location"));
      if (args.offset) {
        const d = vec3(args.offset, "offset");
        await viewer.scene.setLocation([id], entity.location.map((v, i) => v + d[i]));
      }
      if (args.rotation) {
        const r = args.rotation;
        const now = entityRuntime(id).rotator;
        await viewer.scene.setRotator([id], {
          pitch: now.pitch + (Number(r.pitch) || 0),
          yaw: now.yaw + (Number(r.yaw) || 0),
          roll: now.roll + (Number(r.roll) || 0),
        });
      }
      if (args.scale !== undefined) {
        const s = Number(args.scale);
        if (!(s > 0)) throw new Error("scale 需为正数");
        await viewer.scene.setScale3d([id], original.scale3d.map((v) => v * s));
      }
      const after = entityRuntime(id);
      done.push({ id, name: (getModel(id) || {}).name, location: after.location.map(r2), rotator: after.rotator, scale: after.scale3d.map(r2) });
    }
    return { transformed: done };
  },

  async focus_entities(args, ctx) {
    const ids = resolveIds(args, ctx);
    const duration = Number(args.durationMs) > 0 ? Number(args.durationMs) : 1200;
    const { nodes } = splitNodes(ids);
    if (nodes.length === ids.length && (await focusWithCase(ids, duration))) return { focused: ids.length };
    const camera = getViewer().camera;
    if (!nodes.length) await camera.focus(ids, duration);
    else if (ids.length === 1) await camera.focus(nodeRefOf(ids[0]), duration);
    else await flyToBox(unionBox(boxesOf(ids)), duration);
    if (ids.length === 1 && nodes.length) getViewer().selection.set(nodeRefOf(ids[0]), "agent");
    return { focused: ids.length };
  },

  async camera_control(args) {
    const camera = getViewer().camera;
    switch (args.action) {
      case "reset":
        camera.toggleSelfRotate(false);
        await camera.resetPose(1200);
        return { done: "reset" };
      case "move": {
        const direction = args.direction || "forward";
        if (!["forward", "backward", "left", "right", "up", "down"].includes(direction)) throw new Error(`move 不支持方向 ${direction}`);
        await camera.move({ direction, distance: Number(args.distance) > 0 ? Number(args.distance) : 5, durationMs: 800 });
        return { done: "move", direction };
      }
      case "rotate": {
        const direction = args.direction || "left";
        if (!["left", "right", "up", "down"].includes(direction)) throw new Error(`rotate 不支持方向 ${direction}`);
        await camera.rotate({ direction, angle: Number(args.angle) || 45, durationMs: 800 });
        return { done: "rotate", direction };
      }
      case "auto_rotate":
        camera.toggleSelfRotate(true, { speed: Number(args.speed) > 0 ? Number(args.speed) : 1, direction: args.clockwise === false ? "CounterClockwise" : "Clockwise" });
        return { selfRotating: camera.isSelfRotating() };
      case "stop_rotate":
        camera.toggleSelfRotate(false);
        return { selfRotating: camera.isSelfRotating() };
      case "stop":
        camera.stop();
        camera.toggleSelfRotate(false);
        return { done: "stop" };
      default:
        throw new Error(`未知相机操作：${args.action}`);
    }
  },

  async set_camera_mode(args) {
    const mode = String(args.mode || "").toUpperCase();
    if (!["RTS", "FPS", "TPS"].includes(mode)) throw new Error("mode 仅支持 RTS / FPS / TPS");
    const state = await getViewer().camera.setMode(/** @type {"RTS" | "FPS" | "TPS"} */ (mode));
    return { mode: state.mode };
  },

  async fly_to_bookmark(args) {
    const bookmark = getBookmark(String(args.bookmark || ""));
    if (!bookmark) throw new Error(`未找到书签：${args.bookmark}。可用：${getCatalog().bookmarks.map((b) => b.name).join("、")}`);
    await getViewer().camera.flyTo(bookmark, 1500);
    return { bookmark: bookmark.name };
  },

  async follow_entity(args, ctx) {
    const camera = getViewer().camera;
    if (args.stop) {
      camera.stopFollow();
      ctx.following = null;
      return { following: null };
    }
    const id = resolveOne(args.entity || args.entities, ctx);
    const state = entityRuntime(id);
    if (state && state.bVisible === false) throw new Error(`${(getModel(id) || {}).name} 当前处于隐藏状态，请先显示`);
    await camera.follow(id, { durationMs: 1000 });
    ctx.following = id;
    return { following: (getModel(id) || {}).name };
  },

  set_environment(args, ctx) {
    const env = getViewer().environment;
    if (args.reset) {
      env.reset();
      ctx.envChanged = false;
      return { reset: true };
    }
    const duration = Number(args.durationSeconds) >= 0 && args.durationSeconds !== undefined ? Number(args.durationSeconds) : 1;
    const applied = {};
    if (args.time) {
      const match = String(args.time).match(/^(\d{1,2})(?::(\d{1,2}))?$/);
      if (!match || Number(match[1]) > 23 || Number(match[2] || 0) > 59) throw new Error("time 需为 HH:mm");
      const time = `${match[1].padStart(2, "0")}:${(match[2] || "00").padStart(2, "0")}`;
      env.setSkylightTime(time, duration);
      applied.time = time;
    }
    if (args.weather) {
      const weather = WEATHERS.find((w) => w.toLowerCase() === String(args.weather).toLowerCase());
      if (!weather) throw new Error(`weather 仅支持：${WEATHERS.join(", ")}`);
      env.setSceneWeather(/** @type {any} */ (weather), duration);
      applied.weather = weather;
    }
    const post = {};
    if (args.filter) {
      if (!FILTERS.includes(args.filter)) throw new Error(`filter 仅支持：${FILTERS.join(", ")}`);
      post.filter = args.filter;
    }
    ["exposure", "saturation", "contrast", "bloomIntensity"].forEach((key) => {
      if (args[key] !== undefined && Number.isFinite(Number(args[key]))) post[key] = Number(args[key]);
    });
    if (Object.keys(post).length) {
      env.setScenePostSettings(post);
      Object.assign(applied, post);
    }
    if (!Object.keys(applied).length) throw new Error("没有可设置的环境参数");
    ctx.envChanged = true;
    return { applied };
  },

  async animate_entities(args, ctx) {
    const motion = getViewer().motion;
    const action = args.action;
    if (action === "stop") {
      const ids = args.entities || args.entity ? resolveIds(args, ctx) : Array.from(ctx.moving);
      for (const id of ids) await motion.stop(id, undefined, { restore: true });
      ids.forEach((id) => {
        ctx.moving.delete(id);
        ctx.pathMotions.delete(id);
      });
      return { stopped: ids.length };
    }
    const ids = resolveIds(args, ctx, { max: 50 });
    rejectNodes(ids, "通用运动");
    const duration = Number(args.durationSeconds) > 0 ? Number(args.durationSeconds) : 2;
    const loop = args.loop === false ? 1 : -1;
    for (const id of ids) {
      const entity = entityRuntime(id);
      if (!entity) continue;
      rememberTransform(ctx, id);
      // 先停掉同一设备上的旧运动，避免叠加
      if (ctx.moving.has(id)) await motion.stop(id, undefined, { restore: true });
      ctx.pathMotions.delete(id);
      if (action === "spin") {
        motion.playSelfRotation({
          entity: id,
          rotateAxis: ["X", "Y", "Z"].includes(args.axis) ? args.axis : "Y",
          rotateDirection: args.clockwise === false ? "CounterClockwise" : "Clockwise",
          rotateSpeed: Number(args.speed) > 0 ? Number(args.speed) : 60,
        });
      } else if (action === "float") {
        const amp = Number(args.amplitude) > 0 ? Number(args.amplitude) : 0.5;
        const p = entity.location;
        motion.playLocation({ entity: id, locations: /** @type {any} */ ([[...p], [p[0], p[1] + amp, p[2]], [...p]]), duration, loopTime: loop, easeType: "EaseInOut", smooth: true });
      } else if (action === "pulse") {
        const amp = Number(args.amplitude) > 0 ? Math.min(Number(args.amplitude), 2) : 0.2;
        const s = entity.scale3d;
        motion.playScale({ entity: id, scales: [[...s], s.map((v) => v * (1 + amp)), [...s]], duration, loopTime: loop, easeType: "EaseInOut" });
      } else if (action === "move_to") {
        const waypoints = toArray(args.waypoints).map((p) => vec3(p, "waypoints"));
        let targets;
        if (waypoints.length) {
          targets = waypoints;
        } else if (args.targetEntity) {
          const targetId = resolveOne(args.targetEntity, ctx, "目标设备");
          const box = boxesOf([targetId])[0];
          targets = [[box.max[0] + 1.5, entity.location[1], box.center[2]]];
        } else {
          targets = [vec3(args.target, "target")];
        }
        const multi = targets.length > 1;
        motion.playLocation({ entity: id, locations: /** @type {any} */ ([[...entity.location], ...targets]), duration, loopTime: 1, turnAlong: multi, smooth: multi, easeType: "EaseInOut" });
      } else {
        throw new Error(`未知动作：${action}`);
      }
      ctx.moving.add(id);
    }
    return { action, count: ids.length };
  },

  async move_along_path(args, ctx) {
    const viewer = getViewer();
    const ref = args.entity || toArray(args.entities)[0];
    let id = null;
    let proxyFor = null;
    const knownMarker = ref && ctx.objects.get(String(ref));
    if (knownMarker && knownMarker.kind === "marker") {
      id = String(ref);
    } else if (!args.marker) {
      if (!ref && ctx.lastIds.length !== 1) throw new Error("请指定运动的设备，或设置 marker=true 生成标记点沿路线移动");
      const found = resolveOne(ref, ctx, "运动设备");
      // 模型内部节点不能单独移动：生成同名标记点代替
      if (nodeRefOf(found)) proxyFor = found;
      else id = found;
    }
    const entity = id ? entityRuntime(id) : null;
    if (id && !entity) throw new Error(`未找到设备：${id}`);
    const proxyBox = proxyFor ? boxesOf([proxyFor])[0] : null;
    const startAt = entity ? entity.location : proxyBox ? [proxyBox.center[0], proxyBox.min[1], proxyBox.center[2]] : null;
    let pathId = args.pathId ? String(args.pathId) : "";
    let points;
    let around = null;
    if (pathId) {
      const known = ctx.objects.get(pathId);
      if (!known || known.kind !== "path") {
        const ids = Array.from(ctx.objects.entries()).filter(([, o]) => o.kind === "path").map(([k]) => k);
        throw new Error(`路径 ${pathId} 不存在${ids.length ? `，可用路径：${ids.join("、")}` : "，请先用 add_path 绘制或改用 aroundEntity/points"}`);
      }
      points = known.points;
    } else if (args.aroundEntity) {
      const targetId = resolveOne(args.aroundEntity, ctx, "绕行目标");
      if (targetId === id || targetId === proxyFor) throw new Error("绕行目标不能是运动设备本身");
      const box = boxesOf([targetId])[0];
      const own = id && !ctx.objects.has(id) ? boxesOf([id])[0] : proxyBox || { size: [0, 0, 0] };
      const margin = Number(args.margin) >= 0 && args.margin !== undefined ? Number(args.margin) : 3;
      const start = startAt || [box.center[0], box.min[1], box.center[2]];
      points = ringAround(box, margin + Math.max(own.size[0], own.size[2]) / 2, startAt ? start[1] : box.min[1], start);
      around = (getModel(targetId) || {}).name || targetId;
    } else if (toArray(args.points).length >= 2) {
      points = toArray(args.points).map((p) => vec3(p, "points"));
      if (args.closed && points.length >= 3) points = closeLoop(points);
    } else {
      throw new Error("请提供 pathId、aroundEntity 或 points 之一");
    }
    const length = polylineLength(points);
    if (length < 0.01) throw new Error("路径长度为 0");
    if (!pathId) {
      const color = withAlpha(hex(args.color, "32d6e6"), "ff");
      [pathId] = await addCoverings(TAGS.path, [
        {
          type: "Path",
          polyline: { coordinates: points },
          pathStyle: { type: "arrow", color, width: 0.3, opacity: args.showPath === false ? 0 : 1 },
        },
      ]);
      registerObject(ctx, pathId, { kind: "path", label: around ? `绕 ${around} 一圈` : `${points.length} 点路径`, points, closed: Boolean(around || args.closed) });
    }
    const lapSeconds = Number(args.lapSeconds) > 0 ? Number(args.lapSeconds) : Number(args.speed) > 0 ? length / Number(args.speed) : Math.min(120, Math.max(8, length / 2));
    const loop = args.loop !== false;
    let markerId;
    let label;
    if (!id) {
      label = String(args.markerLabel || (proxyFor && (getModel(proxyFor) || {}).name) || "巡检点").slice(0, 64);
      [markerId] = await addCoverings(TAGS.poi, [
        { type: "Poi", location: points[0], customId: `agent-marker-${Date.now()}`, customData: { marker: true, proxyFor: proxyFor || undefined }, poiStyle: { labelContent: [label, "ffffff", "14"] } },
      ]);
      registerObject(ctx, markerId, { kind: "marker", label });
      id = markerId;
    } else {
      rememberTransform(ctx, id);
    }
    if (ctx.moving.has(id)) await viewer.motion.stop(id, undefined, { restore: true });
    viewer.motion.moveAlongPath({ entity: id, path: pathId, time: r2(lapSeconds), bLoop: loop, turnAlong: !markerId && !ctx.objects.has(id), ...(markerId || ctx.objects.has(id) ? { offset: [0, 1.2, 0] } : {}) });
    ctx.moving.add(id);
    ctx.pathMotions.set(id, pathId);
    return {
      entity: label || (getModel(id) || {}).name || (ctx.objects.get(id) || {}).label || id,
      markerId: markerId || (ctx.objects.has(id) ? id : undefined),
      proxyFor: proxyFor ? (getModel(proxyFor) || {}).name : undefined,
      pathId,
      around: around || undefined,
      points: points.length,
      lengthM: r2(length),
      lapSeconds: r2(lapSeconds),
      speedMps: r2(length / lapSeconds),
      loop,
    };
  },

  play_animation(args, ctx) {
    const animations = getViewer().animations;
    switch (args.action) {
      case "play": {
        const id = resolveOne(args.entity || args.entities, ctx);
        const model = getModel(id);
        if (!model.clips.length) throw new Error(`${model.name} 没有可播放的动画片段`);
        const clip = args.clip ? model.clips.find((c) => c.toLowerCase() === String(args.clip).toLowerCase()) : model.clips[0];
        if (!clip) throw new Error(`${model.name} 没有片段 ${args.clip}，可用：${model.clips.join("、")}`);
        animations.playClip(id, clip, { loop: args.loop !== false });
        if (Number(args.rate) > 0) animations.setRate(Number(args.rate));
        return { playing: clip, entity: model.name };
      }
      case "pause":
        animations.pause();
        return { state: "paused" };
      case "resume":
        animations.resume();
        return { state: "playing" };
      case "stop":
        animations.stop();
        return { state: "stopped" };
      default:
        throw new Error(`未知动画操作：${args.action}`);
    }
  },

  set_clipping(args, ctx) {
    const clipping = getViewer().clipping;
    if (args.action === "clear") {
      clipping.clear();
      ctx.clipping = false;
      return { clipping: false };
    }
    const axis = ["x", "y", "z"].includes(String(args.axis).toLowerCase()) ? String(args.axis).toLowerCase() : "y";
    const index = { x: 0, y: 1, z: 2 }[axis];
    const allBoxes = boxesOf(getCatalog().models.map((m) => m.id));
    const u = unionBox(allBoxes);
    let position = Number(args.position);
    if (!Number.isFinite(position) || args.position === undefined) {
      // 默认切在目标设备中部；未指定时取各设备中心的中位数，避免被超大模型（地形/园区底座）拉偏
      const targets = toArray(args.entities).length ? boxesOf(resolveIds(args, ctx)) : null;
      if (targets) {
        position = unionBox(targets).center[index];
      } else {
        const centers = allBoxes.map((b) => Number(b.center[index])).sort((a, b) => a - b);
        position = centers[Math.floor(centers.length / 2)];
      }
    }
    // three.js 保留 dot(normal, p) + constant >= 0 的部分
    const keepAbove = args.keep === "above";
    /** @type {[number, number, number]} */
    const normal = [0, 0, 0];
    normal[index] = keepAbove ? 1 : -1;
    clipping.setPlane(normal, keepAbove ? -position : position);
    ctx.clipping = true;
    return { axis, position: r2(position), keep: keepAbove ? "above" : "below", sceneRange: [r2(u.min[index]), r2(u.max[index])] };
  },

  async capture_screenshot(args) {
    const blob = await getViewer().viewport.capture({ type: "image/png" });
    const name = `${String(args.fileName || `scene-${Date.now()}`).replace(/[\\/:*?"<>|]/g, "_").replace(/\.png$/i, "")}.png`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { file: name, sizeKB: Math.round(blob.size / 1024) };
  },

  async play_tour(args, ctx) {
    if (ctx.tour) {
      ctx.tour.controller.abort();
      ctx.tour = null;
      await executors.clear_agent_overlays({ types: ["text"] }, ctx);
    }
    if (args.stop) return { stopped: true };
    const catalog = getCatalog();
    const refs = toArray(args.bookmarks);
    const stops = (refs.length ? refs.map((r) => getBookmark(String(r))) : catalog.bookmarks.map((b) => catalog.bookmarkMap.get(b.id))).filter(Boolean);
    if (stops.length < 1) throw new Error(`没有可用的视角${catalog.bookmarks.length ? `，可用：${catalog.bookmarks.map((b) => b.name).join("、")}` : ""}`);
    const pause = Number(args.pauseSeconds) > 0 ? Number(args.pauseSeconds) : 3;
    const showInfo = args.showInfo !== false;
    const controller = new AbortController();
    const tour = { controller, stops: stops.map((b) => b.name), current: 0 };
    ctx.tour = tour;
    const viewer = getViewer();
    const devicesNear = (target) =>
      catalog.models
        .filter((m) => (m.tags || []).includes("equipment") || !m.nodeRef)
        .map((m) => ({ m, d: Math.hypot(m.position[0] - target[0], m.position[2] - target[2]) }))
        .filter((x) => x.d < 12)
        .sort((a, b) => a.d - b.d)
        .slice(0, 3)
        .map((x) => x.m.name);
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // 漫游在后台进行，工具立即返回；被 stop / reset / 新漫游中断时静默结束
    (async () => {
      do {
        for (let i = 0; i < stops.length; i++) {
          if (controller.signal.aborted) return;
          tour.current = i;
          const b = stops[i];
          await viewer.camera.flyTo(b, 1600);
          if (controller.signal.aborted) return;
          if (showInfo) {
            const near = devicesNear(b.target);
            await addCoverings(TAGS.text, [
              {
                type: "Text3D",
                location: [b.target[0], b.target[1] + 2.5, b.target[2]],
                text3DStyle: { text: `${b.name}${near.length ? `\n${near.join(" / ")}` : ""}`.slice(0, 256), color: "ffffffff", faceToCamera: true },
              },
            ]);
          }
          await wait(pause * 1000);
          if (showInfo && !controller.signal.aborted) await viewer.scene.clearByEntityName([TAGS.text]);
        }
      } while (args.loop && !controller.signal.aborted);
      if (ctx.tour === tour) ctx.tour = null;
    })().catch(() => {
      if (ctx.tour === tour) ctx.tour = null;
    });
    return { touring: true, stops: tour.stops, pauseSeconds: pause, totalSeconds: Math.round(stops.length * (pause + 1.6)), loop: Boolean(args.loop) };
  },

  async reset_scene(args, ctx) {
    const viewer = getViewer();
    const report = {};
    const step = async (name, fn) => {
      try {
        await fn();
      } catch (error) {
        report[name] = `失败：${error.message}`;
      }
    };
    await step("tour", () => (ctx.tour ? executors.play_tour({ stop: true }, ctx) : null));
    const custom = getCustomApi();
    if (custom && custom.has("resetScene")) await step("caseEffects", () => callCustom("resetScene", {}));
    await step("motion", async () => {
      await viewer.motion.stopAll({ restore: true });
      ctx.moving.clear();
      ctx.pathMotions.clear();
    });
    await step("overlays", () => executors.clear_agent_overlays({}, ctx));
    await step("animation", () => viewer.animations.stop());
    await step("transform", () => executors.transform_entities({ entities: Array.from(ctx.originalTransforms.keys()), reset: true }, ctx).catch(() => {}));
    await step("visible", () => executors.set_visible({ restoreAll: true }, ctx));
    await step("clipping", () => executors.set_clipping({ action: "clear" }, ctx));
    await step("follow", () => executors.follow_entity({ stop: true }, ctx));
    await step("environment", () => executors.set_environment({ reset: true }, ctx));
    await step("cameraMode", () => (viewer.camera.getMode().mode !== "RTS" ? viewer.camera.setMode("RTS") : null));
    if (!args.keepCamera) await step("camera", () => executors.camera_control({ action: "reset" }));
    ctx.lastIds = [];
    return { reset: true, ...report };
  },
};

function withTimeout(promise, ms, name) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${name} 执行超时`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * 清洗大模型参数：部分模型会把所有可选参数填上空值（""、[]、{}、null），
 * 这些空值应视为"未提供"，否则会误触发空间检索、剖切等分支。false / 0 保留。
 */
function stripEmpty(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const out = {};
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined || value === "") continue;
    if (Array.isArray(value) && !value.length) continue;
    if (typeof value === "object" && !Array.isArray(value)) {
      const nested = stripEmpty(value);
      if (!Object.keys(nested).length) continue;
      out[key] = nested;
      continue;
    }
    out[key] = value;
  }
  return out;
}

/**
 * 执行一次工具调用；异常统一转为 { error } 回传给大模型，由它决定重试或告知用户。
 * sdkCalls：本步骤期间真实发生的 SDK 公开接口调用（接口、入参、返回摘要、耗时），随对话记录上报平台。
 */
export async function executeTool(name, args, ctx) {
  const isCustom = typeof name === "string" && name.startsWith(CUSTOM_PREFIX);
  const fn = isCustom ? (a, c) => runCustomTool(name, a, c) : executors[name];
  if (!fn) return { ok: false, result: { error: `未知工具：${name}` }, sdkCalls: [] };
  const calls = [];
  try {
    const { value, calls: traced } = await traceSdkCalls(
      () => withTimeout(Promise.resolve().then(() => fn(stripEmpty(args), ctx)), isCustom ? CUSTOM_TIMEOUT_MS : TOOL_TIMEOUT_MS, name),
      calls
    );
    return { ok: true, result: value, sdkCalls: traced };
  } catch (error) {
    const message = (error && error.message) || String(error);
    console.warn(`[Agent] 工具 ${name} 失败：`, message, args);
    return { ok: false, result: { error: message.slice(0, 600) }, sdkCalls: calls };
  }
}
