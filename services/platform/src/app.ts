import Fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { randomUUID } from 'node:crypto';
import {
  TwinError, PROJECT_ID, IdSchema, RoleSchema, parseWith, z, type Role,
} from '@twin/contracts';
import { PlatformStore } from './store.js';
import { SessionManager, type Account } from './auth.js';
import { MAX_ASSET_BYTES } from './asset-inspect.js';
import { DeliveryService } from './delivery.js';
import { AgentService } from './agent.js';
import { LocalFileService } from './files.js';
import { VolumeService } from './volume.js';
import path from 'node:path';

export function createPlatformApp(store: PlatformStore, accounts: Account[], options: { logger?: boolean; origins?: string[]; delivery?: DeliveryService; hosts?: string[]; agent?: AgentService; files?: LocalFileService; volumes?: VolumeService } = {}) {
  const app = Fastify({
    logger: options.logger ? { redact: ['req.headers.cookie', 'req.headers.authorization', 'body.password'] } : false,
    genReqId: () => randomUUID(), bodyLimit: 24 * 1024 * 1024,
  });
  const sessions = new SessionManager(accounts);
  const delivery = options.delivery || new DeliveryService([]);
  const agent = options.agent || new AgentService(store.db);
  const files = options.files || new LocalFileService([]);
  const volumes = options.volumes || new VolumeService(path.join(store.directory, 'vtk-cache'), files, files.configuredRoots);
  const origins = new Set(options.origins || ['http://127.0.0.1:5185', 'http://127.0.0.1:5186']);
  const allowedHosts = new Set(['127.0.0.1', 'localhost', ...(options.hosts || [])]);
  const roles = new WeakMap<FastifyRequest, Role>();
  const role = (request: FastifyRequest): Role => {
    const value = roles.get(request);
    if (!value) throw new TwinError('E_AUTH_REQUIRED', 'Login required');
    return value;
  };
  const requireRole = (request: FastifyRequest, minimum: 'editor' | 'admin') => {
    const current = role(request);
    if (current === 'viewer' || (minimum === 'admin' && current !== 'admin')) throw new TwinError('E_PERMISSION_DENIED', `${minimum} role required`);
    return current;
  };
  const params = (request: FastifyRequest) => parseWith(z.object({ id: IdSchema }), request.params);
  const version = (request: FastifyRequest): number => {
    const tag = request.headers['if-match'];
    if (typeof tag !== 'string' || !/^"\d+"$/.test(tag)) throw new TwinError('E_INVALID_ARGUMENT', 'If-Match with quoted draft version is required');
    return parseWith(z.number().int().positive(), Number(tag.slice(1, -1)));
  };
  app.register(cookie);
  app.register(multipart, { limits: { fileSize: MAX_ASSET_BYTES, files: 2, fields: 1, parts: 3, fieldSize: 4 * 1024 * 1024 } });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    reply.header('cache-control', 'no-store');
    const pathname = request.url.split('?')[0];
    // Delivery traffic is bearer-token based (no cookies), so it may come from any host / configured origin.
    if (pathname.startsWith('/api/delivery/') || (pathname.startsWith('/api/objects/') && /^Bearer /.test(request.headers.authorization || ''))
      || (request.method === 'OPTIONS' && pathname.startsWith('/api/objects/'))) {
      const allowed = delivery.corsOrigin(request.headers.origin);
      reply.header('vary', 'Origin');
      if (allowed) {
        reply.header('access-control-allow-origin', allowed);
        reply.header('access-control-expose-headers', 'x-request-id');
      }
      if (request.method === 'OPTIONS') {
        if (!allowed) throw new TwinError('E_PERMISSION_DENIED', 'Origin not allowed');
        reply.header('access-control-allow-methods', 'GET, POST');
        reply.header('access-control-allow-headers', 'authorization, content-type');
        reply.header('access-control-max-age', '600');
        return reply.code(204).send();
      }
      return;
    }
    if (request.headers.origin && !origins.has(request.headers.origin)) throw new TwinError('E_PERMISSION_DENIED', 'Origin not allowed');
    const hostname = request.hostname;
    if (!allowedHosts.has(hostname)) throw new TwinError('E_PERMISSION_DENIED', 'Development service only accepts loopback or TWIN_PUBLIC_HOSTS hosts');
    if (pathname === '/api/health' || (pathname === '/api/session' && request.method === 'POST')) return;
    roles.set(request, sessions.role(request.cookies.twin_session));
  });
  app.setErrorHandler((error, request, reply) => {
    const failure = error instanceof TwinError ? error : new TwinError(
      error.statusCode && error.statusCode < 500 ? 'E_INVALID_ARGUMENT' : 'E_STORAGE',
      error.statusCode && error.statusCode < 500 ? error.message : 'Platform operation failed; inspect server diagnostics',
    );
    const codes: Partial<Record<typeof failure.code, number>> = {
      E_AUTH_REQUIRED: 401, E_PERMISSION_DENIED: 403, E_NOT_FOUND: 404, E_REVISION_CONFLICT: 409,
      E_INVALID_ARGUMENT: 400,       E_UNSUPPORTED_ASSET: 422, E_CAPABILITY_UNAVAILABLE: 422, E_QUEUE_LIMIT: 429,       E_DELIVERY_INVALID: 403, E_DELIVERY_EXPIRED: 401, E_UPSTREAM: 502,
    };
    const status = error.statusCode === 413 ? 413 : codes[failure.code] || 500;
    if (status >= 500) request.log.error({ err: error, requestId: request.id }, 'Platform request failed');
    reply.code(status).send({ ...failure.toJSON(), requestId: request.id });
  });
  app.get('/api/health', async () => ({ ok: true, mode: 'sqlite-file-development', projectId: PROJECT_ID, version: '0.1.0', pid: process.pid }));
  app.post('/api/session', async (request, reply) => {
    const body = parseWith(z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(256) }).strict(), request.body);
    const session = sessions.login(body.username, body.password, request.ip);
    reply.setCookie('twin_session', session.token, { httpOnly: true, sameSite: 'strict', secure: false, path: '/api', maxAge: 8 * 3600 });
    store.recordAudit('session.login', session.username, request.ip);
    return { role: session.role, username: session.username, projectId: PROJECT_ID, mode: 'local-development' };
  });
  app.get('/api/session', async request => ({ role: role(request), username: sessions.session(request.cookies.twin_session).username, projectId: PROJECT_ID, mode: 'local-development' }));
  app.delete('/api/session', async (request, reply) => {
    sessions.logout(request.cookies.twin_session);
    reply.clearCookie('twin_session', { path: '/api' });
    return { ok: true };
  });
  app.get('/api/assets', async request => role(request) === 'viewer' ? store.publicAssets() : store.assets());
  app.get('/api/assets/:id/versions/:revision', async request => {
    const input = parseWith(z.object({ id: IdSchema, revision: IdSchema }), request.params);
    if (role(request) === 'viewer' && !store.mayReadAsset(input.id, input.revision)) throw new TwinError('E_PERMISSION_DENIED', 'Asset has not been released');
    return store.asset(input.id, input.revision);
  });
  app.post('/api/assets/import', async (request, reply) => {
    const actor = requireRole(request, 'editor');
    let bytes: Buffer | undefined;
    let original: { bytes: Buffer; filename: string } | undefined;
    let metadata: unknown;
    for await (const part of request.parts()) {
      if (part.type === 'file' && part.fieldname === 'model') {
        if (bytes) throw new TwinError('E_INVALID_ARGUMENT', 'Duplicate model file');
        bytes = await part.toBuffer();
        if (part.file.truncated) throw new TwinError('E_INVALID_ARGUMENT', 'Model upload was truncated');
      } else if (part.type === 'file' && part.fieldname === 'original') {
        if (original) throw new TwinError('E_INVALID_ARGUMENT', 'Duplicate original file');
        original = { bytes: await part.toBuffer(), filename: part.filename };
        if (part.file.truncated) throw new TwinError('E_INVALID_ARGUMENT', 'Original upload was truncated');
      } else if (part.type === 'field' && part.fieldname === 'metadata' && typeof part.value === 'string') {
        if (metadata !== undefined || part.valueTruncated) throw new TwinError('E_INVALID_ARGUMENT', 'Duplicate or truncated metadata');
        try { metadata = JSON.parse(part.value); }
        catch (error) {
          if (error instanceof SyntaxError) throw new TwinError('E_INVALID_ARGUMENT', 'Metadata JSON is malformed');
          throw error;
        }
      } else throw new TwinError('E_INVALID_ARGUMENT', 'Expected model, optional original and metadata only');
    }
    if (!bytes || metadata === undefined) throw new TwinError('E_INVALID_ARGUMENT', 'Model and metadata are required');
    return reply.code(202).send(await store.importAsset(bytes, metadata, actor, original));
  });
  app.get('/api/jobs', async request => { requireRole(request, 'editor'); return store.jobs(); });
  app.get('/api/jobs/:id', async request => { requireRole(request, 'editor'); return store.job(params(request).id); });
  app.post('/api/jobs/:id/retry', async request => store.retryJob(params(request).id, requireRole(request, 'editor')));
  app.get('/api/objects/:hash', async (request, reply) => {
    const input = parseWith(z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/) }), request.params);
    if (/^Bearer /.test(request.headers.authorization || '')) {
      const claims = delivery.verify(request.headers.authorization, request.headers.origin);
      const { document } = await store.release(claims.sceneId, 'published');
      if (!document.assets.some(asset => asset.contentHash === input.hash || asset.metadataHash === input.hash)
        && !(await store.releasePackageHashes(claims.sceneId)).has(input.hash)) {
        throw new TwinError('E_PERMISSION_DENIED', 'Object is not part of the delivered scene');
      }
      reply.header('cache-control', 'private, max-age=31536000, immutable');
    } else if (role(request) === 'viewer' && !store.mayReadBlob(input.hash)) throw new TwinError('E_PERMISSION_DENIED', 'Object is not part of a published asset');
    const bytes = await store.blobs.read(input.hash);
    reply.header('etag', `"${input.hash}"`);
    reply.type(bytes.subarray(0, 4).toString('ascii') === 'glTF' ? 'model/gltf-binary' : bytes[0] === 123 ? 'application/json' : 'application/octet-stream');
    return reply.send(bytes);
  });
  // Vtk entity file:// sources: whitelisted (TWIN_FILE_ROOTS) read-only access for any logged-in role.
  app.get('/api/files', async (request, reply) => {
    role(request);
    const { file, size } = await files.resolve((request.query as Record<string, unknown>).path);
    const range = LocalFileService.range(request.headers.range, size);
    reply.header('accept-ranges', 'bytes');
    reply.type('application/octet-stream');
    if (range) {
      reply.code(206);
      reply.header('content-range', `bytes ${range.start}-${range.end}/${size}`);
      reply.header('content-length', range.end - range.start + 1);
    } else reply.header('content-length', size);
    return reply.send(LocalFileService.stream(file, range));
  });
  // Vtk volume point cloud + velocity grid (built once per source/options on a worker thread, cached on disk).
  app.get('/api/vtk/volume', async (request, reply) => {
    role(request);
    const query = parseWith(z.object({
      url: z.string().min(1).max(4096),
      case: z.string().max(256).optional(),
      part: z.string().max(256).optional(),
      points: z.coerce.number().int().min(1000).max(2_000_000).default(300000),
      fields: z.string().max(4096).optional(),
      velocity: z.string().max(256).optional(),
    }), request.query);
    let bytes: Uint8Array;
    try {
      bytes = await volumes.get({
        url: query.url, points: query.points,
        ...(query.case ? { caseId: query.case } : {}), ...(query.part ? { part: query.part } : {}), ...(query.velocity ? { velocity: query.velocity } : {}),
        ...(query.fields ? { fields: query.fields.split(',').map(item => item.trim()).filter(Boolean) } : {}),
      });
    } catch (error) {
      if (error instanceof TwinError) throw error;
      const failure = error as { code?: string; message?: string };
      throw new TwinError((failure.code && /^E_[A-Z_]+$/.test(failure.code) ? failure.code : 'E_UNSUPPORTED_ASSET') as 'E_UNSUPPORTED_ASSET', failure.message || String(error));
    }
    reply.type('application/octet-stream');
    return reply.send(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  });
  app.get('/api/scenes', async request => store.summaries().filter(scene => role(request) !== 'viewer' || scene.publishedRevision));
  app.post('/api/scenes', async request => store.createScene(request.body, requireRole(request, 'editor')));
  app.get('/api/scenes/:id/draft', async (request, reply) => {
    requireRole(request, 'editor');
    const draft = store.draft(params(request).id);
    reply.header('etag', `"${draft.version}"`);
    return draft;
  });
  app.patch('/api/scenes/:id/draft', async (request, reply) => {
    const actor = requireRole(request, 'editor');
    const draft = store.saveDraft(params(request).id, request.body, version(request), actor);
    reply.header('etag', `"${draft.version}"`);
    return draft;
  });
  app.post('/api/scenes/:id/releases', async request => {
    const actor = requireRole(request, 'editor');
    const id = params(request).id;
    const release = await store.publish(id, version(request), actor);
    // A published case always has a delivery code so integration teams can consume it right away.
    await delivery.ensure(id, release.document.name);
    return release;
  });
  app.get('/api/delivery-codes', async request => {
    requireRole(request, 'editor');
    return delivery.list().map(({ code, sceneId, name, enabled, expiresAt, allowedOrigins }) => ({ code, sceneId, name, enabled, expiresAt, allowedOrigins }));
  });
  app.post('/api/scenes/:id/delivery-codes', async request => {
    const actor = requireRole(request, 'editor');
    const id = params(request).id;
    const body = parseWith(z.object({ rotate: z.boolean().default(false) }).strict(), request.body || {});
    const head = store.sceneHead(id);
    if (!head) throw new TwinError('E_NOT_FOUND', 'Scene does not exist');
    if (!head.publishedRevision) throw new TwinError('E_INVALID_ARGUMENT', '案例发布后才能生成交付码');
    const code = body.rotate ? await delivery.rotate(id, head.name) : await delivery.ensure(id, head.name);
    store.recordAudit(body.rotate ? 'delivery.rotate' : 'delivery.issue', `${id}:${code.code}`, actor);
    return { code: code.code, sceneId: code.sceneId, name: code.name, enabled: code.enabled, expiresAt: code.expiresAt, allowedOrigins: code.allowedOrigins };
  });
  app.get('/api/scenes/:id/releases', async request => store.releases(params(request).id));
  app.get('/api/scenes/:id/releases/:revision', async request => {
    const input = parseWith(z.object({ id: IdSchema, revision: IdSchema }), request.params);
    return store.release(input.id, input.revision);
  });
  app.post('/api/scenes/:id/published-pointer', async request => {
    const actor = requireRole(request, 'admin');
    const body = parseWith(z.object({ revision: IdSchema, expectedPublishedRevision: IdSchema }).strict(), request.body);
    return store.rollback(params(request).id, body.revision, body.expectedPublishedRevision, actor);
  });
  app.get('/api/audit', async request => { requireRole(request, 'admin'); return store.auditEvents(); });

  /* -------- customApi: function library (专属功能, implemented in @twin/custom-sdk) and per-case bindings -------- */
  app.get('/api/custom-features', async request => { requireRole(request, 'editor'); return store.featureLibrary(); });
  app.get('/api/custom-api-packages', async request => { requireRole(request, 'editor'); return store.customApiPackages(); });
  app.post('/api/custom-api-packages', async request => {
    const actor = requireRole(request, 'editor');
    return store.uploadCustomApiPackage(request.body, username(request) || actor);
  });
  app.get('/api/scenes/:id/custom-apis', async request => {
    requireRole(request, 'editor');
    const query = parseWith(z.object({ revision: z.union([z.literal('draft'), z.literal('published'), IdSchema]).default('draft') }), request.query || {});
    return store.customApisAt(params(request).id, query.revision);
  });
  app.put('/api/scenes/:id/custom-apis', async request => {
    const actor = requireRole(request, 'editor');
    const id = params(request).id;
    const body = parseWith(z.object({ bindings: z.unknown() }).strict(), request.body);
    store.setCustomApis(id, body.bindings, username(request) || actor);
    return store.customApisAt(id, 'draft');
  });

  /* -------- delivery: read-only access by delivery code, always the current published revision -------- */
  const published = (sceneId: string) => {
    const summary = store.sceneHead(sceneId);
    if (!summary?.publishedRevision) throw new TwinError('E_NOT_FOUND', 'Delivered scene has no published version');
    return { sceneId, name: summary.name, revision: summary.publishedRevision };
  };
  app.post('/api/delivery/token', async request => {
    const body = parseWith(z.object({ code: z.string().min(1).max(64) }).strict(), request.body);
    const issued = delivery.issue(body.code.trim(), request.headers.origin, request.ip);
    store.recordAudit('delivery.token', `${body.code.trim()}:${issued.sceneId}`, request.headers.origin || request.ip);
    return { token: issued.token, expiresAt: issued.expiresAt, ...published(issued.sceneId) };
  });
  app.get('/api/delivery/status', async request => {
    const claims = delivery.verify(request.headers.authorization, request.headers.origin);
    return published(claims.sceneId);
  });
  app.get('/api/delivery/release', async request => {
    const claims = delivery.verify(request.headers.authorization, request.headers.origin);
    const release = await store.release(claims.sceneId, 'published');
    return { ...published(claims.sceneId), revision: release.revision, document: release.document };
  });
  /** customApi bindings frozen into the delivered (published) case version; implementations ship in the SDK. */
  app.get('/api/delivery/custom-apis', async request => {
    const claims = delivery.verify(request.headers.authorization, request.headers.origin);
    const { revision, bindings, definitions } = await store.customApisAt(claims.sceneId, 'published');
    return { sceneId: claims.sceneId, revision, bindings, definitions };
  });

  /* -------- scene AI agent: consumer side (delivery token) -------- */
  const claimsOf = (request: FastifyRequest) => delivery.verify(request.headers.authorization, request.headers.origin);
  app.post('/api/delivery/agent/sessions', async request => agent.startSession(claimsOf(request), request.body, {
    origin: request.headers.origin, ip: request.ip, userAgent: request.headers['user-agent'],
  }));
  app.post('/api/delivery/agent/chat', async request => agent.chat(claimsOf(request), request.body, request.ip));
  app.post('/api/delivery/agent/turns', async request => agent.recordTurn(claimsOf(request), request.body));
  app.post('/api/delivery/agent/turns/:id/feedback', async request => {
    const input = parseWith(z.object({ id: z.string().uuid() }), request.params);
    return agent.rate(claimsOf(request), input.id, request.body);
  });

  /* -------- scene AI agent: management (cookie session; editor reads/reviews, admin configures the model) -------- */
  const turnId = (request: FastifyRequest) => parseWith(z.object({ id: z.string().uuid() }), request.params).id;
  app.get('/api/agent/config', async request => { requireRole(request, 'admin'); return agent.publicConfig(); });
  app.put('/api/agent/config', async request => {
    const actor = requireRole(request, 'admin');
    const saved = agent.saveConfig(request.body, actor);
    store.recordAudit('agent.config', `${saved.model}@${saved.baseUrl}`, actor);
    return saved;
  });
  app.post('/api/agent/models', async request => { requireRole(request, 'admin'); return agent.listModels(request.body); });
  const username = (request: FastifyRequest) => sessions.session(request.cookies.twin_session).username;
  app.post('/api/agent/codegen', async request => { requireRole(request, 'editor'); return agent.codegen(request.body, username(request), request.ip); });
  app.post('/api/agent/codegen/:id/events', async request => { requireRole(request, 'editor'); return agent.codegenEvent(turnId(request), request.body, username(request)); });
  app.post('/api/agent/codegen/:id/feedback', async request => { requireRole(request, 'editor'); return agent.codegenFeedback(turnId(request), request.body, username(request)); });
  app.get('/api/agent/stats', async request => { requireRole(request, 'editor'); return agent.stats(request.query); });
  app.get('/api/agent/turns', async request => { requireRole(request, 'editor'); return agent.turns(request.query); });
  app.get('/api/agent/turns/:id', async request => { requireRole(request, 'editor'); return agent.turn(turnId(request)); });
  app.post('/api/agent/turns/:id/review', async request => agent.review(turnId(request), request.body, requireRole(request, 'editor')));
  app.get('/api/agent/sessions', async request => { requireRole(request, 'editor'); return agent.sessions(request.query); });
  app.get('/api/agent/sessions/:id', async request => { requireRole(request, 'editor'); return agent.session(turnId(request)); });
  app.get('/api/agent/export', async (request, reply) => {
    requireRole(request, 'editor');
    reply.type('application/x-ndjson; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="agent-turns-${new Date().toISOString().slice(0, 10)}.jsonl"`);
    return agent.exportTurns(request.query);
  });
  return app;
}
