import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { TwinError, IdSchema, parseWith, z } from '@twin/contracts';

/**
 * A delivery code grants read-only access to one scene and always follows its current published revision.
 * Stage 1: codes are preset in <data>/delivery-codes.json (or TWIN_DELIVERY_CODES); a business platform replaces this later.
 */
export const DeliveryCodeSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  sceneId: IdSchema,
  name: z.string().max(120).default(''),
  /** Exact origins such as http://10.0.0.5:3666, or '*' for any origin (development only). */
  allowedOrigins: z.array(z.string().max(200)).min(1).max(50),
  expiresAt: z.string().datetime().nullable().default(null),
  enabled: z.boolean().default(true),
}).strict();
export type DeliveryCode = z.infer<typeof DeliveryCodeSchema>;

export const PRESET_DELIVERY_CODE = 'TWN-DEMO-LINEA-0001';
const TOKEN_TTL_SECONDS = 15 * 60;

export async function loadDeliveryCodes(directory: string): Promise<DeliveryCode[]> {
  const schema = z.array(DeliveryCodeSchema).max(1000);
  if (process.env.TWIN_DELIVERY_CODES) return parseWith(schema, JSON.parse(process.env.TWIN_DELIVERY_CODES));
  const filename = path.join(directory, 'delivery-codes.json');
  try { return parseWith(schema, JSON.parse(await readFile(filename, 'utf8'))); }
  catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  const preset: DeliveryCode[] = [{
    code: PRESET_DELIVERY_CODE, sceneId: 'line-a', name: '泵站产线 A（预置演示交付码）', allowedOrigins: ['*'], expiresAt: null, enabled: true,
  }];
  await mkdir(directory, { recursive: true });
  await writeFile(filename, JSON.stringify(preset, null, 2), { flag: 'wx' });
  return preset;
}

export async function saveDeliveryCodes(directory: string, codes: DeliveryCode[]): Promise<void> {
  const filename = path.join(directory, 'delivery-codes.json');
  const temp = `${filename}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, JSON.stringify(codes, null, 2));
  await rename(temp, filename);
}

export interface DeliveryClaims { code: string; sceneId: string; exp: number }

export class DeliveryService {
  private readonly codes = new Map<string, DeliveryCode>();
  private readonly secret: Buffer;
  private attempts = new Map<string, { count: number; reset: number }>();
  constructor(codes: DeliveryCode[], secret = process.env.TWIN_DELIVERY_SECRET, private readonly persist?: (codes: DeliveryCode[]) => Promise<void>) {
    for (const code of codes) this.codes.set(code.code, code);
    this.secret = secret ? Buffer.from(secret) : randomBytes(32);
  }
  list(): DeliveryCode[] { return [...this.codes.values()].map(code => structuredClone(code)); }
  forScene(sceneId: string): DeliveryCode[] { return this.list().filter(code => code.sceneId === sceneId); }
  /** Returns the scene's active code, issuing one (any origin, no expiry) when it has none. */
  async ensure(sceneId: string, name: string): Promise<DeliveryCode> {
    const active = this.forScene(sceneId).find(code => code.enabled && (!code.expiresAt || Date.parse(code.expiresAt) > Date.now()));
    return active || this.issueCode(sceneId, name);
  }
  /** Issues a new code for the scene and disables the previous ones (rotation). */
  async rotate(sceneId: string, name: string): Promise<DeliveryCode> {
    for (const code of this.codes.values()) if (code.sceneId === sceneId) code.enabled = false;
    return this.issueCode(sceneId, name);
  }
  private async issueCode(sceneId: string, name: string): Promise<DeliveryCode> {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const part = () => [...randomBytes(4)].map(byte => alphabet[byte % alphabet.length]).join('');
    let value = '';
    do { value = `TWN-${part()}-${part()}-${part()}`; } while (this.codes.has(value));
    const entry = parseWith(DeliveryCodeSchema, { code: value, sceneId, name: name.slice(0, 120), allowedOrigins: ['*'], expiresAt: null, enabled: true });
    this.codes.set(value, entry);
    await this.persist?.(this.list());
    return structuredClone(entry);
  }

  /** Exchanges a delivery code for a short-lived bearer token. */
  issue(code: string, origin: string | undefined, address: string): { token: string; expiresAt: number; sceneId: string } {
    const now = Date.now();
    const previous = this.attempts.get(address);
    const attempt = previous && previous.reset > now ? previous : { count: 0, reset: now + 60000 };
    this.attempts.set(address, attempt);
    if (++attempt.count > 60) throw new TwinError('E_QUEUE_LIMIT', 'Too many delivery token requests; wait one minute');
    const entry = this.validCode(code, origin);
    const exp = Math.floor(now / 1000) + TOKEN_TTL_SECONDS;
    return { token: this.sign({ code: entry.code, sceneId: entry.sceneId, exp }), expiresAt: exp * 1000, sceneId: entry.sceneId };
  }
  /** Verifies a bearer token and re-checks that its code is still enabled for the calling origin. */
  verify(authorization: string | undefined, origin: string | undefined): DeliveryClaims {
    const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization || '');
    if (!match) throw new TwinError('E_AUTH_REQUIRED', 'Delivery token required');
    const expected = createHmac('sha256', this.secret).update(match[1]).digest();
    const actual = Buffer.from(match[2], 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new TwinError('E_DELIVERY_INVALID', 'Delivery token is invalid');
    let claims: DeliveryClaims;
    try { claims = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')); }
    catch { throw new TwinError('E_DELIVERY_INVALID', 'Delivery token is invalid'); }
    if (claims.exp * 1000 <= Date.now()) throw new TwinError('E_DELIVERY_EXPIRED', 'Delivery token expired; exchange the delivery code again');
    const entry = this.validCode(claims.code, origin);
    if (entry.sceneId !== claims.sceneId) throw new TwinError('E_DELIVERY_INVALID', 'Delivery code was re-assigned');
    return claims;
  }
  /** CORS: the allow-origin value for a request, or null when the origin is not configured on any code. */
  corsOrigin(origin: string | undefined): string | null {
    if (!origin) return null;
    for (const code of this.codes.values()) if (code.allowedOrigins.includes('*') || code.allowedOrigins.includes(origin)) return origin;
    return null;
  }
  private validCode(code: string, origin: string | undefined): DeliveryCode {
    const entry = this.codes.get(code);
    if (!entry || !entry.enabled) throw new TwinError('E_DELIVERY_INVALID', 'Delivery code is invalid or disabled');
    if (entry.expiresAt && Date.parse(entry.expiresAt) <= Date.now()) throw new TwinError('E_DELIVERY_EXPIRED', 'Delivery code has expired');
    if (origin && !entry.allowedOrigins.includes('*') && !entry.allowedOrigins.includes(origin)) {
      throw new TwinError('E_PERMISSION_DENIED', `Origin ${origin} is not allowed for this delivery code`);
    }
    return entry;
  }
  private sign(claims: DeliveryClaims): string {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${payload}.${createHmac('sha256', this.secret).update(payload).digest('base64url')}`;
  }
}
