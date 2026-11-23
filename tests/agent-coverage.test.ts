import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const node = (...args: string[]) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
const json = (file: string) => JSON.parse(readFileSync(path.join(root, 'packages', 'agent', 'src', file), 'utf8'));

describe('agent executor ↔ SDK public API contract', () => {
  it('sdk-surface.json matches the current TwinViewer public API', () => {
    const result = node('scripts/sdk-surface.mjs', '--check');
    expect(result.stderr + result.stdout).toContain('up to date');
    expect(result.status).toBe(0);
  });

  it('every public API is used by an executor or classified in sdk-exclusions.json, and coverage.json is current', () => {
    const result = node('scripts/agent-coverage.mjs', '--check');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const coverage = json('coverage.json');
    expect(coverage.byStatus.unclassified ?? 0).toBe(0);
    expect(coverage.covered).toBeGreaterThan(40);
    const surface = new Set(json('sdk-surface.json').apis.map((api: { api: string }) => api.api));
    for (const executor of coverage.executors) for (const api of executor.effectiveApis) expect(surface.has(api)).toBe(true);
  });

  it('every tool offered to the model has an executor, and the scan finds the APIs it really calls', () => {
    const coverage = json('coverage.json');
    const executors = new Map<string, { effectiveApis: string[] }>(coverage.executors.map((e: { tool: string }) => [e.tool, e]));
    const definitions = readFileSync(path.join(root, 'packages', 'agent', 'src', 'tools.js'), 'utf8').match(/\n {4}name: "([a-z_]+)"/g)!.map(line => line.split('"')[1]);
    for (const name of definitions) expect(executors.has(name), `executor for ${name}`).toBe(true);
    expect(executors.get('move_along_path')!.effectiveApis).toEqual(expect.arrayContaining(['motion.moveAlongPath', 'scene.add', 'scene.getBoundingBox']));
    expect(executors.get('set_environment')!.effectiveApis).toEqual(expect.arrayContaining(['environment.setSceneWeather', 'environment.setSkylightTime']));
    expect(coverage.catalogApis).toEqual(expect.arrayContaining(['scene.getDocument', 'scene.getRenderedColors', 'scene.getClipNames']));
  });

  it('agent executors type-check against the real TwinViewer', () => {
    const result = node(path.join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'packages/agent/tsconfig.json');
    expect(result.stdout).toBe('');
    expect(result.status).toBe(0);
  }, 120000);
});
