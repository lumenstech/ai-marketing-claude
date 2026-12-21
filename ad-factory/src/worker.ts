import { createRepository } from './db.js';
import { runFactory, type FactoryRunInput } from './factory.js';
import { processImageJobs, type GenerationEnv } from './job-processor.js';
import { createCreativeLibrary } from './library.js';
import { authorize, uuid } from './pilot.js';
import { planCreatives } from './planner.js';

interface Env extends GenerationEnv {
  AD_FACTORY_GRANTS?: string;
  DRAFT_WRITES_ENABLED?: string;
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const query = url.searchParams;
  const get = request.method === 'GET';
  if (get && path === '/health') {
    const ok = await createRepository(env.DATABASE_URL).health();
    return json({ ok, service: 'ad-factory-core', version: 'adf.pilot.v1' }, ok ? 200 : 503);
  }
  const grant = await authorize(request, env.AD_FACTORY_GRANTS);
  if (!grant) return json({ error: 'unauthorized' }, 401);
  const forbidden = () => json({ error: 'forbidden' }, 403);
  const invalid = () => json({ error: 'invalid_request' }, 400);
  const missing = () => json({ error: 'creative_not_found' }, 404);
  if (query.getAll('brandId').some(id => id !== grant.brandId)) return forbidden();

  if (get && path === '/v1/pilot') {
    const id = query.get('creativeId');
    if (!uuid(id) || query.getAll('creativeId').length !== 1 || query.getAll('brandId').length !== 1) return invalid();
    const item = await createCreativeLibrary(env.DATABASE_URL, grant).pilot(id);
    return item ? json(item) : missing();
  }
  if (grant.role === 'pilot') return forbidden();

  if (get && path === '/v1/library') {
    const productId = query.get('productId') ?? undefined;
    const limit = Number(query.get('limit') ?? 50);
    if ((productId !== undefined && !uuid(productId)) || !Number.isInteger(limit) || limit < 1 || limit > 200) return invalid();
    return json(await createCreativeLibrary(env.DATABASE_URL, grant).list({
      productId, status: query.get('status') ?? undefined, limit
    }));
  }
  if (get && path.startsWith('/v1/library/')) {
    const id = path.slice('/v1/library/'.length);
    if (!uuid(id)) return invalid();
    const item = await createCreativeLibrary(env.DATABASE_URL, grant).get(id);
    return item ? json(item) : missing();
  }
  // Explicit allowlist. No raw jobs, snapshots, score overrides or state transitions from clients.
  if (grant.role !== 'planner' || request.method !== 'POST'
      || !['/v1/plan', '/v1/factory/run'].includes(path)) return forbidden();
  const input = await request.json() as FactoryRunInput;
  const p = input?.product;
  if (p?.brandId !== grant.brandId || (input.brandSlug !== undefined && input.brandSlug !== grant.brandSlug)) return forbidden();
  if (!uuid(p.id) || typeof p.name !== 'string' || !p.name.trim()
      || ![p.benefits, p.painPoints, p.objections].every(Array.isArray)) return invalid();
  const { platforms, personas, variantsPerPersona = 3 } = input.options ?? {};
  if ((platforms !== undefined && (!Array.isArray(platforms) || !platforms.length || platforms.length > 5))
      || (personas !== undefined && (!Array.isArray(personas) || personas.length > 10))
      || !Number.isInteger(variantsPerPersona) || variantsPerPersona < 1 || variantsPerPersona > 10) return invalid();
  if (path === '/v1/plan') {
    const briefs = planCreatives(p, input.options);
    return json({ count: briefs.length, briefs });
  }
  if (env.DRAFT_WRITES_ENABLED !== 'true' || input.queueImageGeneration === true) return forbidden();
  const repo = createRepository(env.DATABASE_URL);
  if (!await repo.ownsProduct(grant.brandId, grant.brandSlug, p.id)) return forbidden();
  return json(await runFactory(repo, { ...input, brandSlug: grant.brandSlug, queueImageGeneration: false }), 201);
}

export default {
  async fetch(request: Request, env: Env) {
    try { return await handle(request, env); }
    catch (err) {
      if (err instanceof SyntaxError) return json({ error: 'invalid_json' }, 400);
      return json({ error: 'service_unavailable' }, 503);
    }
  },
  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }) {
    if (env.GENERATION_ENABLED === 'true') ctx.waitUntil(processImageJobs(env, 5));
  }
};
