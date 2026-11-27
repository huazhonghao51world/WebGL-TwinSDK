import { describe, expect, it } from 'vitest';
import { encodedImageSize, fitWithin, resolveGpuBudget } from '../packages/runtime/src/gpu-budget';

function webpVp8x(width: number, height: number): Uint8Array {
  const b = new Uint8Array(30);
  b.set([...'RIFF'].map(c => c.charCodeAt(0)), 0);
  b.set([...'WEBP'].map(c => c.charCodeAt(0)), 8);
  b.set([...'VP8X'].map(c => c.charCodeAt(0)), 12);
  const w = width - 1; const h = height - 1;
  b.set([w & 255, (w >> 8) & 255, (w >> 16) & 255, h & 255, (h >> 8) & 255, (h >> 16) & 255], 24);
  return b;
}
function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24);
  const view = new DataView(b.buffer);
  view.setUint32(0, 0x89504e47); view.setUint32(16, width); view.setUint32(20, height);
  return b;
}

describe('GPU texture budget', () => {
  it('reads texture size from WebP and PNG headers without decoding', () => {
    expect(encodedImageSize(webpVp8x(2048, 1024))).toEqual({ width: 2048, height: 1024 });
    expect(encodedImageSize(png(4096, 256))).toEqual({ width: 4096, height: 256 });
    expect(encodedImageSize(new Uint8Array(8))).toBeNull();
  });
  it('downscales only above the limit and keeps the aspect ratio', () => {
    expect(fitWithin({ width: 2048, height: 1024 }, 512)).toMatchObject({ resizeWidth: 512, resizeHeight: 256 });
    expect(fitWithin({ width: 512, height: 512 }, 512)).toEqual({});
    expect(fitWithin({ width: 4096, height: 4096 }, Infinity)).toEqual({});
  });
  it('keeps the standard budget on every GPU unless the URL asks for compact, and honours explicit sizes', () => {
    expect(resolveGpuBudget('auto', 'ANGLE (NVIDIA GeForce RTX 3070 Direct3D11)')).toMatchObject({ profile: 'standard', textureMaxSize: 1024 });
    expect(resolveGpuBudget('auto', 'Moore Threads MTT S80')).toMatchObject({ profile: 'standard', textureMaxSize: 1024 });
    expect(resolveGpuBudget('auto', 'ANGLE (Mesa, Fantasy III, OpenGL 4.3)')).toMatchObject({ profile: 'standard', textureMaxSize: 1024 });
    expect(resolveGpuBudget(2048, 'Moore Threads MTT S80').textureMaxSize).toBe(2048);
    expect(resolveGpuBudget('original', 'any').textureMaxSize).toBe(Infinity);
  });
});
