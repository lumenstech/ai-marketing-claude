/** Mint distinct random secrets per caller. Store only SHA-256 fingerprints in Worker secrets. */
export interface Grant {
  brandId: string;
  brandSlug: string;
  role: 'pilot' | 'reader' | 'planner';
  tokenSha256: string;
}
export function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

export async function authorize(request: Request, config?: string): Promise<Grant | null> {
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_.~-]{32,256})$/)?.[1];
  if (!token || !config) return null;
  let grants: unknown;
  try { grants = JSON.parse(config); } catch { return null; }
  if (!Array.isArray(grants)) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const matches = grants.filter(g => g?.tokenSha256 === hex);
  const g = matches[0];
  if (matches.length !== 1 || !uuid(g.brandId) || typeof g.brandSlug !== 'string'
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(g.brandSlug)
    || !['pilot', 'reader', 'planner'].includes(g.role)) return null;
  return g;
}

type Row = Record<string,unknown>;
function measured(value: unknown, count = false): number | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && (!count || Number.isSafeInteger(n)) ? n : null;
}

export function pilotResponse(grant: Grant, creativeId: string, rows: Row[]) {
  const first = rows[0];
  if (!first || rows.some(row => row.brand_id !== grant.brandId || row.slug !== grant.brandSlug
    || row.creative_id !== creativeId || row.product_id !== first.product_id)) return null;
  return {
    version: 'adf.pilot.v1', brandId: grant.brandId, brandSlug: grant.brandSlug, creativeId,
    productId: first.product_id, platform: first.creative_platform, status: first.status,
    publications: rows.filter(row => row.publication_id != null).map(row => ({
      publicationId: row.publication_id, platform: row.platform, externalId: row.external_id,
      capturedAt: row.captured_at == null ? null : new Date(String(row.captured_at)).toISOString(),
      impressions: measured(row.impressions, true), clicks: measured(row.clicks, true),
      spend: measured(row.spend), platformRevenue: measured(row.revenue),
      conversions: measured(row.conversions),
      currency: typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency) ? row.currency : null
    }))
  };
}
