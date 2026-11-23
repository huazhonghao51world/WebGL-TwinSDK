/**
 * Static checks on a customApi package entry. The bundle runs inside the twin page with the host's three.js,
 * so it must be self-contained (no bare module specifiers) and must not create its own renderer / render loop / UI.
 */
const BARE_IMPORT = /(?:^|[\s;}])import\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']([^"'./][^"']*)["']/g;
const BARE_DYNAMIC = /\bimport\(\s*["']([^"'./][^"']*)["']\s*\)/g;
const EXPORTS_FUNCTIONS = /export\s*\{[^}]*\bfunctions\b[^}]*\}|export\s+(?:const|let|var)\s+functions\b|export\s+default\b/;
const FORBIDDEN: Array<[RegExp, string]> = [
  [/new\s+\w*\.?WebGLRenderer\s*\(/, '创建了自己的 WebGLRenderer（请使用 host.renderer）'],
  [/\.setAnimationLoop\s*\(/, '设置了自己的渲染循环（请使用 host.onFrame）'],
];
const WARNINGS: Array<[RegExp, string]> = [
  [/requestAnimationFrame\s*\(/, '使用了 requestAnimationFrame，建议改用 host.onFrame 以便统一回收'],
  [/document\.(body|querySelector)|\.innerHTML\s*=/, '直接操作页面 DOM；定制接口不应生成页面 UI'],
  [/REVISION\s*=\s*["']\d+/, '疑似打包了独立的 three.js 副本（应由宿主注入）'],
];

export function inspectPackageCode(code: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const bare = new Set<string>();
  for (const pattern of [BARE_IMPORT, BARE_DYNAMIC]) for (const match of code.matchAll(pattern)) bare.add(match[1]);
  if (bare.size) errors.push(`存在未打包的模块依赖：${[...bare].slice(0, 8).join(', ')}（three 须映射到宿主，其余依赖须打进包内）`);
  if (!EXPORTS_FUNCTIONS.test(code)) errors.push('未导出 functions 数组');
  for (const [pattern, text] of FORBIDDEN) if (pattern.test(code)) errors.push(text);
  return { errors, warnings: WARNINGS.filter(([pattern]) => pattern.test(code)).map(([, text]) => text) };
}
