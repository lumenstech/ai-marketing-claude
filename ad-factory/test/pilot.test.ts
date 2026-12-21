import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { authorize, pilotResponse, type Grant } from '../src/pilot.js';
import worker from '../src/worker.js';
import { processImageJobs } from '../src/job-processor.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/partwall-pilot.json', import.meta.url), 'utf8'));
const token = 'synthetic-only-'.repeat(3);
const grant: Grant = {
  brandId:fixture.brandId,brandSlug:'partwall',role:'pilot',
  tokenSha256:createHash('sha256').update(token).digest('hex')
};
const env = { DATABASE_URL:'', AD_FACTORY_GRANTS:JSON.stringify([grant]) };
function req(path:string, method='GET') {
  return new Request('https://example.invalid'+path, {method,headers:{authorization:'Bearer '+token}});
}

test('deny global legacy token, ambiguous grants and invalid secrets', async () => {
  const r = req('/v1/pilot');
  assert.deepEqual(await authorize(r, env.AD_FACTORY_GRANTS),grant);
  for (const config of [undefined,'{','{}','[]',JSON.stringify([grant, {...grant,brandSlug:'data-gear'}])])
    assert.equal(await authorize(r,config),null);
  assert.equal((await worker.fetch(r,{ DATABASE_URL:'',AD_FACTORY_GRANTS:undefined })).status,401);
});

test('pilot rejects library reads and every mutation before database or provider access',async () => {
  for (const path of ['jobs','metrics','score','jobs/process','plan','generate/image','mutations/process-next','experiments/evaluate','factory/run','brands','assets','creatives','products']) {
    const res = await worker.fetch(req('/v1/'+path,'POST'),env);
    assert.equal(res.status,403,path);
  }
  for (const path of ['library','library/'+fixture.creativeId,'pilot?brandId=other','pilot?brandId='+grant.brandId+'&brandId=other'])
    assert.equal((await worker.fetch(req('/v1/'+path),env)).status,403,path);
  assert.equal((await worker.fetch(req('/v1/pilot'),env)).status,400);
  assert.equal((await worker.fetch(req('/v1/pilot?brandId='+grant.brandId+'&creativeId=bad'),env)).status,400);
});

test('planner can preview but cannot queue image jobs or process global records',async () => {
  const planner = {...env,AD_FACTORY_GRANTS:JSON.stringify([{...grant,role:'planner'}])};
  const input = {product:{id:fixture.productId,brandId:grant.brandId,name:'demo',benefits:[],objections:[],painPoints:[]}};
  const post = (path:string, body:unknown) => worker.fetch(new Request(req('/v1/'+path,'POST'), {body:JSON.stringify(body)}),planner);
  assert.equal((await post('plan',input)).status,200);
  assert.equal((await post('plan',{...input,brandSlug:'servicefixes'})).status,403);
  assert.equal((await post('factory/run',input)).status,403);
  assert.equal((await post('metrics',input)).status,403);
  assert.equal((await post('jobs/process',input)).status,403);
});

test('scheduler and processor independently refuse disabled or unscoped generation', async () => {
  await worker.scheduled({},env,{waitUntil(){assert.fail('unexpected scheduling');}});
  for (const e of [env,{...env,GENERATION_ENABLED:'true'}])
    assert.deepEqual(await processImageJobs(e),{processed:0,skipped:'generation_disabled'});
});

test('pilot fixture is an allowlisted projection, separating platform revenue from cash',() => {
  const row = {
    brand_id:grant.brandId,slug:'partwall',creative_id:fixture.creativeId,product_id:fixture.productId,
    creative_platform:'facebook',status:'published',publication_id:fixture.publications[0].publicationId,
    external_id:'synthetic-ad-01',platform:'facebook',captured_at:'2026-12-20T00:00:00.000Z',
    impressions:'5000',clicks:120,spend:'160.0000',revenue:'920.0000',conversions:3,currency:'USD',
    raw:{sensitive:'never disclose'}
  };
  assert.deepEqual(pilotResponse(grant,fixture.creativeId,[row]),fixture);
  assert.equal(pilotResponse(grant,fixture.creativeId,[row,{...row,slug:'servicefixes'}]),null);
  assert.equal(pilotResponse(grant,fixture.productId,[row]),null);
  assert.equal(pilotResponse(grant,fixture.creativeId,[{...row,brand_id:'other'}]),null);
  assert.deepEqual(pilotResponse(grant,fixture.creativeId,[{...row,publication_id:null}])?.publications,[]);
  const result = pilotResponse(grant,fixture.creativeId,[{...row,clicks:'NaN',spend:-1,revenue:null,impressions:0,currency:'unknown'}])!.publications[0];
  assert.equal(result.clicks,null);
  assert.equal(result.spend,null);
  assert.equal(result.platformRevenue,null);
  assert.equal(result.currency,null);
  assert.equal(result.impressions,0);
});

test('metrics adapters reject absent or mismatched observations and keep tokens out of URLs', async t => {
  const { MetaMetricsProvider } = await import('../src/platforms/meta.js');
  const { TikTokMetricsProvider } = await import('../src/platforms/tiktok.js');
  const meta = new MetaMetricsProvider({accessToken:token,graphBaseUrl:'https://graph.facebook.com/v22.0'});
  const tik = new TikTokMetricsProvider({accessToken:token,advertiserId:'synthetic'});
  const replies: unknown[] = [{data:[]},{code:0,data:{list:[{dimensions:{ad_id:'other'},metrics:{}}]}},
    {code:0,data:{list:[{dimensions:{ad_id:'test'},metrics:{video_watched_2s:100,clicks:4}}]}}];
  t.mock.method(globalThis,'fetch',async (url: URL) => {
    assert.equal(url.toString().includes(token),false);
    return Response.json(replies.shift());
  });
  await assert.rejects(meta.getAdMetrics('test','2026-12-01','2026-12-02'),/missing_metrics/);
  await assert.rejects(tik.getAdMetrics('test','2026-12-01','2026-12-02'),/missing_metrics/);
  const metrics = await tik.getAdMetrics('test','2026-12-01','2026-12-02');
  assert.equal(metrics.clicks,4);
  assert.equal(metrics.videoViews3s,undefined);
});
