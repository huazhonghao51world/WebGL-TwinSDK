/**
 * 颜色解析与色系归类：把 material.color（#RRGGBB / #RGB / RRGGBB / rgb() / 0xRRGGBB）归入中文可描述的色系，
 * 供 Agent 按"黄色""红色"等自然语言筛选实体。
 */

export const COLOR_FAMILIES = {
  red: "红色",
  orange: "橙色",
  yellow: "黄色",
  green: "绿色",
  cyan: "青色",
  blue: "蓝色",
  purple: "紫色",
  pink: "粉色",
  white: "白色",
  gray: "灰色",
  black: "黑色",
  unknown: "未知",
};

// 顺序即匹配优先级："蓝绿"要先于"蓝"/"绿"命中
const ALIASES = [
  ["cyan", ["蓝绿", "青", "cyan"]],
  ["red", ["红", "red", "赤"]],
  ["orange", ["橙", "橘", "orange"]],
  ["yellow", ["黄", "yellow", "金"]],
  ["green", ["绿", "green"]],
  ["blue", ["蓝", "blue"]],
  ["purple", ["紫", "purple", "violet"]],
  ["pink", ["粉", "pink", "品红", "洋红"]],
  ["white", ["白", "white"]],
  ["gray", ["灰", "gray", "grey", "银"]],
  ["black", ["黑", "black"]],
];

/** 自然语言颜色词 → 色系 key；无法识别返回 null */
export function normalizeColorFamily(word) {
  if (!word) return null;
  const text = String(word).trim().toLowerCase();
  if (COLOR_FAMILIES[text]) return text;
  for (const [key, aliases] of ALIASES) {
    if ([].concat(aliases).some((alias) => text.includes(alias))) return key;
  }
  return null;
}

/** 解析颜色为 {r,g,b}（0~255）；失败返回 null */
export function parseColor(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") {
    return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
  }
  const text = String(value).trim();
  const rgb = text.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgb) return { r: +rgb[1], g: +rgb[2], b: +rgb[3] };
  let hex = text.replace(/^#|^0x/i, "");
  if (/^[0-9a-f]{3,4}$/i.test(hex)) hex = hex.slice(0, 3).split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function toHsl({ r, g, b }) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: h * 60, s, l };
}

/** 颜色值 → 色系 key */
export function classifyColor(value) {
  const rgb = parseColor(value);
  if (!rgb) return "unknown";
  const { h, s, l } = toHsl(rgb);
  if (l >= 0.9) return "white";
  if (l <= 0.12) return "black";
  if (s < 0.18) return l > 0.75 ? "white" : l < 0.2 ? "black" : "gray";
  if (h < 15 || h >= 345) return "red";
  if (h < 42) return "orange";
  if (h < 70) return "yellow";
  if (h < 165) return "green";
  if (h < 195) return "cyan";
  if (h < 255) return "blue";
  if (h < 290) return "purple";
  return "pink";
}
