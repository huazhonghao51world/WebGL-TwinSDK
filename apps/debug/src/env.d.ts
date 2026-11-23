import type { TwinViewer } from '@twin/sdk';

declare global {
  interface Window {
    __twinDebug?: {
      getViewer: () => TwinViewer | null;
      isReady: () => boolean;
      examples: () => Array<{ id: string; expectError: boolean; needsPump: boolean; needsDsl: boolean }>;
      runExample: (id: string) => Promise<{ ok: boolean; code: string | null; durationMs: number }>;
      reset: () => Promise<void>;
      cleanup: () => Promise<string[]>;
      undocumented: () => string[];
      examplesWithoutDocs: () => string[];
    };
  }
}
export {};