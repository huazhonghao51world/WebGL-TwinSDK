import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Agent executor ↔ SDK public API coverage.
 * Scans packages/agent/src/tools.js (executors, helper functions, namespace aliases, executor delegation) and catalog.js
 * for calls to TwinViewer public APIs listed in sdk-surface.json, merges the manual exclusions (sdk-exclusions.json)
 * and writes packages/agent/src/coverage.json — the data behind the admin "执行器" dashboard.
 *
 *   node scripts/agent-coverage.mjs          write coverage.json
 *   node scripts/agent-coverage.mjs --check  exit 1 when coverage.json is stale or the registry is inconsistent
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = path.join(root, 'packages', 'agent', 'src');
const read = async name => (await readFile(path.join(dir, name), 'utf8')).replace(/^\uFEFF/, '');

export async function buildCoverage() {
  const surface = JSON.parse(await read('sdk-surface.json'));
  const exclusions = JSON.parse(await read('sdk-exclusions.json'));
  const tools = await read('tools.js');
  const catalog = await read('catalog.js');
  const known = new Set(surface.apis.map(api => api.api));
  const namespaces = [...new Set(surface.apis.map(api => api.namespace))].filter(ns => ns !== '(viewer)');

  const scan = (code) => {
    const found = new Set();
    const aliases = new Map(namespaces.map(ns => [ns, ns]));
    for (const m of code.matchAll(/const (\w+) = (?:getViewer\(\)|viewer)\.(\w+);/g)) if (namespaces.includes(m[2])) aliases.set(m[1], m[2]);
    const names = [...aliases.keys()].join('|');
    for (const m of code.matchAll(new RegExp(`\\b(${names})\\.(\\w+)\\(`, 'g'))) {
      const api = `${aliases.get(m[1])}.${m[2]}`;
      if (known.has(api)) found.add(api);
    }
    return found;
  };

  const start = tools.indexOf('const executors = {');
  const end = tools.indexOf('\n};', start);
  if (start < 0 || end < 0) throw new Error('executors block not found in tools.js');
  const prelude = tools.slice(0, start);
  const body = tools.slice(start, end);

  // Helper functions defined before the executors (boxesOf, addCoverings, …) and the APIs they call.
  const helpers = new Map();
  const helperMarks = [...prelude.matchAll(/\n(?:async )?function (\w+)\(/g)];
  helperMarks.forEach((m, i) => helpers.set(m[1], prelude.slice(m.index, helperMarks[i + 1] ? helperMarks[i + 1].index : undefined)));
  const helperApis = new Map();
  const resolveHelper = (name, seen = new Set()) => {
    if (helperApis.has(name)) return helperApis.get(name);
    if (seen.has(name)) return new Set();
    seen.add(name);
    const code = helpers.get(name);
    const apis = scan(code);
    for (const other of helpers.keys()) if (other !== name && new RegExp(`\\b${other}\\(`).test(code)) resolveHelper(other, seen).forEach(api => apis.add(api));
    helperApis.set(name, apis);
    return apis;
  };
  for (const name of helpers.keys()) resolveHelper(name);

  const marks = [...body.matchAll(/\n {2}(?:async )?([a-z_]+)\((?:args)?(?:, ctx)?\) \{/g)];
  const executors = marks.map((m, i) => {
    const code = body.slice(m.index, marks[i + 1] ? marks[i + 1].index : undefined);
    const direct = scan(code);
    for (const [name, apis] of helperApis) if (new RegExp(`\\b${name}\\(`).test(code)) apis.forEach(api => direct.add(api));
    const delegates = [...new Set([...code.matchAll(/executors\.(\w+)\(/g)].map(d => d[1]))].filter(d => d !== m[1]);
    return { tool: m[1], apis: [...direct].sort(), delegates };
  });
  const byTool = new Map(executors.map(e => [e.tool, e]));
  const effective = (tool, seen = new Set()) => {
    if (seen.has(tool)) return new Set();
    seen.add(tool);
    const entry = byTool.get(tool);
    const apis = new Set(entry ? entry.apis : []);
    for (const delegate of entry ? entry.delegates : []) effective(delegate, seen).forEach(api => apis.add(api));
    return apis;
  };
  const catalogApis = [...scan(catalog)].sort();

  const covered = new Map();
  const cover = (api, tool) => { if (!covered.has(api)) covered.set(api, new Set()); covered.get(api).add(tool); };
  for (const e of executors) effective(e.tool).forEach(api => cover(api, e.tool));
  for (const api of catalogApis) cover(api, '(案例目录)');

  const excluded = new Map(Object.entries(exclusions.apis || {}));
  const problems = [];
  for (const api of excluded.keys()) {
    if (!known.has(api)) problems.push(`sdk-exclusions.json lists unknown API ${api}`);
    else if (covered.has(api)) problems.push(`${api} is used by ${[...covered.get(api)].join(', ')} but still listed in sdk-exclusions.json`);
  }
  for (const [api, entry] of excluded) if (!exclusions.categories?.[entry.category]) problems.push(`${api}: unknown category ${entry.category}`);
  const unclassified = surface.apis.map(a => a.api).filter(api => !covered.has(api) && !excluded.has(api));
  for (const api of unclassified) problems.push(`${api} is neither used by an executor nor listed in sdk-exclusions.json`);

  const apis = surface.apis.map(entry => {
    const tools = covered.get(entry.api);
    const exclusion = excluded.get(entry.api);
    return {
      api: entry.api, namespace: entry.namespace, signature: entry.signature, doc: entry.doc,
      status: tools ? 'covered' : exclusion ? exclusion.category : 'unclassified',
      tools: tools ? [...tools].sort() : [], reason: exclusion ? exclusion.reason : '',
    };
  });
  const count = status => apis.filter(api => api.status === status).length;
  const notApplicable = Object.entries(exclusions.categories).filter(([, c]) => c.applicable === false).map(([key]) => key);
  const applicable = apis.filter(api => !notApplicable.includes(api.status)).length;
  return {
    coverage: {
      surfaceCount: apis.length,
      covered: count('covered'),
      applicable,
      categories: exclusions.categories,
      byStatus: Object.fromEntries([...new Set(apis.map(api => api.status))].map(status => [status, count(status)])),
      executors: executors.map(e => ({ tool: e.tool, apis: e.apis, delegates: e.delegates, effectiveApis: [...effective(e.tool)].sort() })),
      catalogApis,
      apis,
    },
    problems,
  };
}

const { coverage, problems } = await buildCoverage();
const text = `${JSON.stringify(coverage, null, 2)}\n`;
const outFile = path.join(dir, 'coverage.json');
if (process.argv.includes('--check')) {
  let current = '';
  try { current = await readFile(outFile, 'utf8'); } catch { /* missing */ }
  if (current !== text) problems.push('packages/agent/src/coverage.json is out of date; run `npm run agent:coverage`');
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`agent coverage ok: ${coverage.covered}/${coverage.surfaceCount} APIs used by executors (${coverage.applicable} applicable)`);
} else {
  await writeFile(outFile, text);
  console.log(`coverage.json: ${coverage.covered}/${coverage.surfaceCount} covered, ${coverage.applicable} applicable`);
  if (problems.length) { console.error(problems.join('\n')); process.exitCode = 1; }
}
