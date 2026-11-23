import { getViewer } from "./host.js";
import { classifyColor, COLOR_FAMILIES, normalizeColorFamily } from "./color.js";

/**
 * 案例元数据索引：把 viewer.scene.getDocument()（已发布案例的完整 SceneDocument）整理成 Agent 可检索的结构。
 * - 实体 eid === SceneDocument.entityId，customId === businessId（见 SDK staticData）
 * - 以 sceneRevision 为缓存键，案例重新发布（app.updated）后自动重建
 */

let cache = null;
const FAMILY_SHARE_THRESHOLD = 0.25;

function round(values, digits = 2) {
  const p = 10 ** digits;
  return (values || []).map((v) => Math.round(Number(v) * p) / p);
}

/**
 * 实体实际渲染颜色：多数设备颜色来自模型资产（GLB）自带材质，SceneDocument.material.color 只是覆盖值。
 * 通过公开接口 scene.getRenderedColors（按网格顶点数加权）统计；不可用时返回 null，退回文档颜色。
 */
function renderedColorStats(viewer, entityId) {
  if (!viewer.scene || typeof viewer.scene.getRenderedColors !== "function") return null;
  const hexWeights = {};
  for (const { color, weight } of viewer.scene.getRenderedColors(entityId)) hexWeights[color] = (hexWeights[color] || 0) + weight;
  const total = Object.values(hexWeights).reduce((a, b) => a + b, 0);
  if (!total) return null;
  const familyWeights = {};
  let dominantHex = "";
  let dominantWeight = 0;
  for (const [hex, weight] of Object.entries(hexWeights)) {
    const family = classifyColor(hex);
    familyWeights[family] = (familyWeights[family] || 0) + weight;
    if (weight > dominantWeight) {
      dominantWeight = weight;
      dominantHex = hex;
    }
  }
  const families = Object.entries(familyWeights)
    .map(([family, weight]) => ({ family, share: weight / total }))
    .sort((a, b) => b.share - a.share);
  return { dominantHex, families };
}

function buildCatalog(doc, viewer) {
  const clipsOf = (entity) => {
    if (!entity.assetRef || typeof viewer.scene.getClipNames !== "function") return [];
    return viewer.scene.getClipNames(entity.entityId);
  };
  const byId = new Map();
  for (const entity of doc.entities || []) byId.set(entity.entityId, entity);

  const groupPath = (entity) => {
    const names = [];
    let parentId = entity.parentId;
    const seen = new Set();
    while (parentId && byId.has(parentId) && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      names.unshift(parent.name);
      parentId = parent.parentId;
    }
    return names;
  };

  const models = [];
  for (const entity of doc.entities || []) {
    if (entity.kind !== "model") continue;
    const material = entity.material || {};
    let customText = "";
    try {
      customText = entity.customData ? JSON.stringify(entity.customData) : "";
    } catch (e) {
      customText = "";
    }
    let stats = null;
    try {
      stats = renderedColorStats(viewer, entity.entityId);
    } catch (e) {
      stats = null;
    }
    const primaryFamily = stats ? stats.families[0].family : classifyColor(material.color);
    const colorFamilies = stats
      ? stats.families.filter((f, i) => i === 0 || f.share >= FAMILY_SHARE_THRESHOLD).map((f) => f.family)
      : [primaryFamily];
    models.push({
      id: entity.entityId,
      name: entity.name || "",
      businessId: entity.businessId || "",
      groups: groupPath(entity),
      color: material.color || (stats && stats.dominantHex) || "",
      colorFamily: primaryFamily,
      colorFamilies,
      metalness: material.metalness,
      roughness: material.roughness,
      position: round(entity.transform && entity.transform.position),
      assetId: entity.assetRef ? entity.assetRef.assetId : "",
      clips: clipsOf(entity),
      visible: entity.visible !== false,
      customData: entity.customData,
      searchText: [entity.name, entity.businessId, customText].join(" ").toLowerCase(),
    });
  }

  // DSL 案例：业务设备是模型内部节点（semantics.entities → nodeRef），作为节点设备并入目录；被引用的整体模型视为容器
  const nodes = semanticNodes(doc, viewer);
  const containerIds = new Set(nodes.map((n) => n.nodeRef.entityId));
  const visibleModels = nodes.length ? models.filter((m) => !containerIds.has(m.id)) : models;

  return {
    revision: doc.sceneRevision,
    sceneId: doc.sceneId,
    groupCount: (doc.entities || []).length - models.length,
    models: visibleModels.concat(nodes),
    containers: models.filter((m) => containerIds.has(m.id)).map((m) => m.id),
    bookmarks: (doc.bookmarks || []).map((b) => ({ id: b.id, name: b.name })),
    bookmarkMap: new Map((doc.bookmarks || []).map((b) => [b.id, b])),
  };
}

/** 业务类别 → 中文同义词，便于按"机器人/空压机/管网"等口语检索 */
const KIND_ALIASES = {
  robot: "机器人 机械臂",
  cnc: "加工中心 机床 CNC 核心设备",
  "laser-welder": "焊接 焊机 激光",
  xray: "探伤 X射线 射线",
  packer: "包装机 包装",
  conveyor: "输送线 输送带 传送带",
  agv: "AGV 小车 物流车",
  stacker: "堆垛机 仓储",
  asrs: "立体仓库 仓库 货架",
  pipe: "管网 管道 管线 隐蔽工程",
  "fire-cabinet": "消防 灭火器 应急物资",
  aed: "急救 应急物资",
  eyewash: "洗眼器 应急物资",
  exit: "出口 安全出口 疏散",
  energy: "电能表 电表 能耗",
  "air-compressor": "空压机 压缩机",
  "air-receiver": "储气罐 储罐",
  chiller: "冷水机组 制冷",
  transformer: "变压器 配电",
  "cooling-tower": "冷却塔",
  ahu: "空调 空调机组 暖通",
  monitor: "监测仪 辐射 剂量",
  roof: "屋顶 屋面",
  wall: "外墙 墙体 围护",
  "assembly-point": "集合点 紧急集合",
};

function kindAliases(kind, tags) {
  const words = [];
  for (const part of String(kind || "").split(".").concat(tags || [])) if (KIND_ALIASES[part]) words.push(KIND_ALIASES[part]);
  if ((tags || []).includes("equipment")) words.push("设备");
  return words.join(" ");
}

/** 节点世界包围盒（公开接口 viewer.extensions.getObject）；取不到时返回 null */
export function nodeBox(viewer, ref) {
  const ext = viewer.extensions;
  if (!ext || typeof ext.getObject !== "function" || !ext.THREE) return null;
  try {
    const box = new ext.THREE.Box3().setFromObject(ext.getObject(ref));
    if (box.isEmpty()) return null;
    const min = box.min.toArray();
    const max = box.max.toArray();
    return { min, max, center: min.map((v, i) => (v + max[i]) / 2), size: min.map((v, i) => max[i] - v) };
  } catch (e) {
    return null;
  }
}

function semanticNodes(doc, viewer) {
  const list = (doc.semantics && doc.semantics.entities) || [];
  const byId = new Map(list.map((s) => [s.id, s]));
  return list
    .filter((s) => s.ref && s.ref.entityId && s.ref.nodeKey)
    .map((s) => {
      const groups = [];
      const seen = new Set();
      let parentId = s.parentId;
      while (parentId && byId.has(parentId) && !seen.has(parentId)) {
        seen.add(parentId);
        groups.unshift(byId.get(parentId).name);
        parentId = byId.get(parentId).parentId;
      }
      const box = nodeBox(viewer, s.ref);
      const businessId = s.businessId || "";
      return {
        id: s.id,
        name: s.name || s.id,
        businessId,
        groups,
        kind: s.kind || "",
        tags: s.tags || [],
        parentId: s.parentId || null,
        nodeRef: { entityId: s.ref.entityId, nodeKey: s.ref.nodeKey },
        color: "",
        colorFamily: null,
        colorFamilies: [],
        position: box ? round(box.center) : [0, 0, 0],
        assetId: "",
        clips: [],
        visible: true,
        customData: undefined,
        searchText: [s.name, s.id, businessId, s.kind, (s.tags || []).join(" "), kindAliases(s.kind, s.tags)].join(" ").toLowerCase(),
      };
    });
}

/** 当前案例索引（按 revision 缓存） */
export function getCatalog() {
  const viewer = getViewer();
  const revision = viewer.scene.getRevision();
  if (cache && cache.revision === revision) return cache;
  cache = buildCatalog(viewer.scene.getDocument(), viewer);
  return cache;
}

export function invalidateCatalog() {
  cache = null;
}

function countBy(list, key) {
  const result = {};
  for (const item of list) {
    const value = typeof key === "function" ? key(item) : item[key];
    if (!value) continue;
    result[value] = (result[value] || 0) + 1;
  }
  return result;
}

function topEntries(map, limit) {
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => `${name}(${count})`);
}

const FULL_LIST_LIMIT = 80;

/**
 * 场景摘要：注入 system prompt，让大模型知道"案例里有什么"。
 * 设备数不超过 FULL_LIST_LIMIT 时直接附带全量精简清单，否则只给按名称聚合的类别词表。
 */
export function getSceneSummary() {
  const catalog = getCatalog();
  const { models } = catalog;
  const colorCounts = {};
  models.forEach((m) => m.colorFamilies.forEach((f) => (colorCounts[COLOR_FAMILIES[f]] = (colorCounts[COLOR_FAMILIES[f]] || 0) + 1)));
  const nameCounts = countBy(models, (m) => m.name.replace(/[\s_\-#.]*\d+$/, "") || m.name);
  const groupCounts = countBy(models, (m) => m.groups[m.groups.length - 1]);
  const customKeys = new Set();
  models.slice(0, 200).forEach((m) => {
    if (m.customData && typeof m.customData === "object") Object.keys(m.customData).forEach((k) => customKeys.add(k));
  });
  const withClips = models.filter((m) => m.clips.length);
  return {
    sceneId: catalog.sceneId,
    revision: catalog.revision,
    modelCount: models.length,
    groupCount: catalog.groupCount,
    colorFamilies: topEntries(colorCounts, 12),
    deviceNames: topEntries(nameCounts, 60),
    groups: topEntries(groupCounts, 30),
    customDataKeys: Array.from(customKeys).slice(0, 30),
    withBusinessId: models.filter((m) => m.businessId).length,
    animatedDevices: withClips.slice(0, 30).map((m) => ({ id: m.id, name: m.name, clips: m.clips })),
    bookmarks: catalog.bookmarks.slice(0, 30),
    ...(models.length <= FULL_LIST_LIMIT ? { entities: models.map(briefModel) } : {}),
  };
}

function runtimeVisible(id) {
  try {
    const model = getModel(id);
    if (model && model.nodeRef) {
      const hidden = getViewer().hierarchy.getHiddenNodes();
      return !hidden.some((r) => r.entityId === model.nodeRef.entityId && r.nodeKey === model.nodeRef.nodeKey);
    }
    const [entity] = getViewer().scene.getByEids([id]);
    if (!entity) return true;
    const state = /** @type {any} */ (typeof entity.toJSON === "function" ? entity.toJSON() : entity);
    return state.bVisible !== false;
  } catch (e) {
    return true;
  }
}

/**
 * 把大模型给的实体引用（id / 业务编号 / 名称）解析为 entityId。
 * 名称先精确匹配（忽略大小写），再唯一包含匹配；返回 { ids, unknown }。
 */
export function resolveEntityRefs(refs) {
  const { models } = getCatalog();
  const ids = [];
  const unknown = [];
  for (const raw of refs) {
    const ref = String(raw).trim();
    if (!ref) continue;
    const lower = ref.toLowerCase();
    let hit = models.find((m) => m.id === ref) || models.find((m) => m.businessId && m.businessId === ref);
    if (!hit) hit = models.find((m) => m.name.toLowerCase() === lower);
    if (!hit) {
      const partial = models.filter((m) => m.name.toLowerCase().includes(lower));
      if (partial.length === 1) hit = partial[0];
    }
    if (!hit) {
      // 宽松匹配：忽略空格、#、-、_（"CNC01" / "加工中心1" / "立式加工中心#1"）
      const loose = normalizeRef(ref);
      if (loose) {
        hit = models.find((m) => normalizeRef(m.id) === loose || (m.businessId && normalizeRef(m.businessId) === loose) || normalizeRef(m.name) === loose);
        if (!hit) {
          const partial = models.filter((m) => normalizeRef(m.name).includes(loose));
          if (partial.length === 1) hit = partial[0];
        }
      }
    }
    if (hit) ids.push(hit.id);
    else unknown.push(ref);
  }
  return { ids: Array.from(new Set(ids)), unknown };
}

export function normalizeRef(value) {
  return String(value || "").toLowerCase().replace(/[\s#\-_－—·.()（）]/g, "").replace(/0+(\d)/g, "$1");
}

export function getModel(id) {
  return getCatalog().models.find((m) => m.id === id) || null;
}

/**
 * 条件检索实体（全部条件为 AND）
 * @param {{color?:string, nameKeyword?:string, groupKeyword?:string, businessIds?:string[], ids?:string[], assetId?:string,
 *          near?:{point:number[], radius:number}, visible?:boolean}} filter
 */
export function queryModels(filter = {}) {
  const { models } = getCatalog();
  const family = filter.color ? normalizeColorFamily(filter.color) : null;
  if (filter.color && !family) throw new Error(`无法识别的颜色：${filter.color}`);
  const keywords = String(filter.nameKeyword || "")
    .toLowerCase()
    .split(/[\s,，]+/)
    .filter(Boolean);
  const groupKeyword = String(filter.groupKeyword || "").toLowerCase();
  const businessIds = filter.businessIds && filter.businessIds.length ? new Set(filter.businessIds.map(String)) : null;
  const ids = filter.ids && filter.ids.length ? new Set(filter.ids.map(String)) : null;
  const near = filter.near && Array.isArray(filter.near.point) ? filter.near : null;

  return models.filter((m) => {
    if (family && !m.colorFamilies.includes(family)) return false;
    if (keywords.length && !keywords.every((k) => m.searchText.includes(k))) return false;
    if (groupKeyword && !m.groups.some((g) => String(g).toLowerCase().includes(groupKeyword))) return false;
    if (businessIds && !businessIds.has(m.businessId)) return false;
    if (ids && !ids.has(m.id)) return false;
    if (filter.assetId && m.assetId !== filter.assetId) return false;
    if (typeof filter.visible === "boolean" && runtimeVisible(m.id) !== filter.visible) return false;
    if (near) {
      const [x, y, z] = near.point;
      const [px, py, pz] = m.position;
      const dist = Math.hypot(px - x, py - y, pz - z);
      if (dist > Number(near.radius || 0)) return false;
    }
    return true;
  });
}

/** 返回给大模型的精简实体描述 */
export function briefModel(m) {
  return {
    id: m.id,
    name: m.name,
    businessId: m.businessId || undefined,
    group: m.groups.join("/") || undefined,
    kind: m.kind || undefined,
    color: m.color || undefined,
    colorFamily: m.colorFamilies.map((f) => COLOR_FAMILIES[f]).join("/") || undefined,
    position: m.position,
    clips: m.clips.length ? m.clips : undefined,
  };
}

export function getBookmark(idOrName) {
  const catalog = getCatalog();
  if (catalog.bookmarkMap.has(idOrName)) return catalog.bookmarkMap.get(idOrName);
  const hit = catalog.bookmarks.find((b) => b.name === idOrName || (b.name || "").includes(idOrName));
  return hit ? catalog.bookmarkMap.get(hit.id) : null;
}
