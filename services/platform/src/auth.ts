import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { parseWith, z, type Role, RoleSchema, TwinError } from '@twin/contracts';

export const AccountSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
  role: RoleSchema,
}).strict();
export type Account = z.infer<typeof AccountSchema>;

export const DEFAULT_ADMIN = { username: 'admin', password: 'admin123' } as const;

/** Platform accounts. Permissions are not modelled yet, so the built-in account is a single administrator. */
export function platformAccounts(): Account[] {
  return parseWith(z.array(AccountSchema).min(1), [{
    username: process.env.TWIN_ADMIN_USER || DEFAULT_ADMIN.username,
    password: process.env.TWIN_ADMIN_PASSWORD || DEFAULT_ADMIN.password,
    role: 'admin',
  }]);
}

const fingerprint = (value: string) => createHash('sha256').update(value, 'utf8').digest();

export interface SessionInfo { role: Role; username: string }

export class SessionManager {
  private sessions = new Map<string, SessionInfo & { expires: number }>();
  private attempts = new Map<string, { count: number; reset: number }>();
  private readonly accounts: Account[];
  constructor(accounts: Account[]) {
    this.accounts = parseWith(z.array(AccountSchema).min(1), accounts);
    if (new Set(this.accounts.map(account => account.username)).size !== this.accounts.length) {
      throw new TwinError('E_INVALID_ARGUMENT', 'Duplicate platform usernames');
    }
  }
  login(username: string, password: string, address: string): { token: string } & SessionInfo {
    const now = Date.now();
    const previous = this.attempts.get(address);
    const attempt = previous && previous.reset > now ? previous : { count: 0, reset: now + 60000 };
    this.attempts.set(address, attempt);
    if (++attempt.count > 20) throw new TwinError('E_QUEUE_LIMIT', 'Too many login attempts; wait one minute');
    // Compare fixed-length digests so neither the username nor the password length leaks through timing.
    const user = fingerprint(username.trim());
    const secret = fingerprint(password);
    let matched: Account | undefined;
    for (const account of this.accounts) {
      const userOk = timingSafeEqual(user, fingerprint(account.username));
      const secretOk = timingSafeEqual(secret, fingerprint(account.password));
      if (userOk && secretOk) matched = account;
    }
    if (!matched) throw new TwinError('E_AUTH_REQUIRED', 'Invalid username or password');
    for (const [token, session] of this.sessions) if (session.expires <= now) this.sessions.delete(token);
    if (this.sessions.size >= 500) throw new TwinError('E_QUEUE_LIMIT', 'Too many active sessions');
    const token = randomBytes(32).toString('hex');
    const info: SessionInfo = { role: matched.role, username: matched.username };
    this.sessions.set(token, { ...info, expires: now + 8 * 3600000 });
    return { token, ...info };
  }
  session(token: string | undefined): SessionInfo {
    const session = token ? this.sessions.get(token) : undefined;
    if (!session || session.expires < Date.now()) throw new TwinError('E_AUTH_REQUIRED', 'Login required');
    return { role: session.role, username: session.username };
  }
  role(token: string | undefined): Role { return this.session(token).role; }
  logout(token: string | undefined): void { if (token) this.sessions.delete(token); }
}
