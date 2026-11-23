import { TwinError, TwinPlatformClient, type TwinViewer, type createTwinViewer } from '@twin/sdk';

export const client = new TwinPlatformClient();

export type Site = 'editor' | 'debug' | 'demo';
const SITE_PORTS: Record<Site, string> = {
  editor: import.meta.env.VITE_EDITOR_PORT || '5186',
  debug: import.meta.env.VITE_DEBUG_PORT || '5188',
  demo: import.meta.env.VITE_DEMO_PORT || '5185',
};
/** Same host as the current page so the cookie session is shared across sites (cookies ignore ports). */
export function siteUrl(site: Site, suffix = ''): string {
  return `${location.protocol}//${location.hostname}:${SITE_PORTS[site]}${suffix}`;
}
export function relativeTime(at: number | null | undefined): string {
  if (!at) return '—';
  const seconds = Math.round((Date.now() - at) / 1000);
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  if (seconds < 86400 * 30) return `${Math.floor(seconds / 86400)} 天前`;
  return new Date(at).toLocaleDateString('zh-CN');
}
/** Clipboard write that also works on plain-http LAN pages (no secure context → execCommand fallback). */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const area = document.createElement('textarea');
  area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0';
  document.body.appendChild(area); area.select();
  try { return document.execCommand('copy'); } finally { area.remove(); }
}
/** Platform API root as seen from this page (for delivery snippets). */
export function apiRoot(): string { return `${location.protocol}//${location.hostname}:${import.meta.env.VITE_API_PORT || '5184'}/api`; }
export function bytes(value: number | undefined): string {
  if (value === undefined) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1048576) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1048576).toFixed(1)} MB`;
}
export function message(error: unknown): string {
  if (error instanceof TwinError) {
    const detail = Array.isArray(error.details) ? error.details[0] : null;
    const extra = detail && typeof detail === 'object' && 'message' in detail ? ` — ${String(detail.message)}` : '';
    return `${error.code}: ${error.message}${extra} [${error.requestId.slice(0, 8)}]`;
  }
  return error instanceof Error ? error.message : String(error);
}
export function download(name: string, data: Blob | unknown): void {
  const blob = data instanceof Blob ? data : new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function number(value: number | undefined, digits = 1): string {
  return value === undefined ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: digits });
}

declare global {
  interface Window {
    __twinP0?: { getViewer: () => TwinViewer | null; createViewer: typeof createTwinViewer; client: TwinPlatformClient };
  }
}
