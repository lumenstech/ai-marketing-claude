import type { CreativeBrief, ProductInput } from './types.js';
import { planCreatives, type PlanOptions } from './planner.js';

export interface FactoryRepository {
  createCreative(input: {
    id: string;
    brandId: string;
    productId: string;
    brief: CreativeBrief;
    parentCreativeId?: string;
    generation?: number;
  }): Promise<any>;
  createOrGetJob(input: {
    idempotencyKey: string;
    kind: string;
    creativeId?: string;
    payload?: unknown;
  }): Promise<any>;
}

export interface FactoryRunInput {
  product: ProductInput;
  brandSlug: string;
  options?: PlanOptions;
  queueImageGeneration?: boolean;
}

function safeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  const row = value as Record<string,unknown>;
  return Object.fromEntries(Object.keys(row).sort().map(k => [k, canonical(row[k])]));
}

export async function draftId(brief: CreativeBrief) {
  const input = new TextEncoder().encode(JSON.stringify(['adf-draft-v1', canonical(brief)]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',input));
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = Array.from(bytes.slice(0,16), b => b.toString(16).padStart(2,'0')).join('');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}

export async function runFactory(repo: FactoryRepository, input: FactoryRunInput) {
  const briefs = planCreatives(input.product, input.options);
  const created: Array<{ creative: any; job: any | null }> = [];
  const queueImages = input.queueImageGeneration === true;
  const seen = new Set<string>();

  for (let index = 0; index < briefs.length; index++) {
    const brief = briefs[index];
    const id = await draftId(brief);
    if (seen.has(id)) continue;
    seen.add(id);
    const creative = await repo.createCreative({
      id,
      brandId: input.product.brandId,
      productId: input.product.id,
      brief,
      generation: 0
    });

    let job = null;
    if (queueImages) {
      const idempotencyKey = [
        'adf',
        safeKey(input.brandSlug),
        input.product.id,
        creative.id,
        'source-image'
      ].join(':');
      job = await repo.createOrGetJob({
        idempotencyKey,
        kind: 'generate-image',
        creativeId: creative.id,
        payload: {
          brandId: input.product.brandId,
          brandSlug: input.brandSlug,
          productId: input.product.id,
          creativeId: creative.id,
          brief
        }
      });
    }

    created.push({ creative, job });
  }

  return {
    productId: input.product.id,
    brandId: input.product.brandId,
    planned: created.length,
    queued: created.filter((item) => item.job).length,
    creatives: created
  };
}
