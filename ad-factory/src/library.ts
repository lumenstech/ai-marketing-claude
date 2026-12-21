import { neon } from '@neondatabase/serverless';

import { pilotResponse, type Grant } from './pilot.js';

export function createCreativeLibrary(databaseUrl: string, grant: Grant) {
  const sql = neon(databaseUrl);
  return {
    async pilot(creativeId: string) {
      const rows = await sql`
        select c.id as creative_id,c.brand_id,b.slug,c.product_id,c.platform as creative_platform,c.status,
          p.id as publication_id,p.platform,p.external_id,m.captured_at,m.impressions,m.clicks,
          m.spend,m.revenue,m.conversions,m.raw->>'currency' as currency
        from adf_creative c
        join adf_brand b on b.id=c.brand_id and b.slug=${grant.brandSlug}
        join adf_product prod on prod.id=c.product_id and prod.brand_id=c.brand_id
        left join adf_publication p on p.creative_id=c.id
        left join lateral (
          select * from adf_metric_snapshot where publication_id=p.id
          order by captured_at desc,id desc limit 1
        ) m on true
        where c.brand_id=${grant.brandId} and c.id=${creativeId}
        order by p.id
      `;
      return pilotResponse(grant,creativeId,rows);
    },

    async list(input: { productId?:string; status?:string; limit?:number } = {}) {
      const limit = Math.max(1, Math.min(input.limit ?? 50, 200));
      const rows = await sql`
        select
          c.id,c.brand_id,c.product_id,c.parent_creative_id,c.platform,c.persona,c.hook,c.angle,c.cta,c.script,c.brief,c.status,c.generation,c.created_at,
          coalesce(jsonb_agg(jsonb_build_object(
            'id',a.id,'kind',a.kind,'role',ca.role,'provider',a.provider,'storageKey',a.storage_key,'mimeType',a.mime_type,'metadata',a.metadata
          )) filter (where a.id is not null),'[]'::jsonb) as assets
        from adf_creative c
        join adf_brand b on b.id=c.brand_id and b.slug=${grant.brandSlug}
        join adf_product prod on prod.id=c.product_id and prod.brand_id=c.brand_id
        left join adf_creative_asset ca on ca.creative_id=c.id
        left join adf_asset a on a.id=ca.asset_id and a.brand_id=c.brand_id
        where c.brand_id=${grant.brandId}
          and (${input.productId ?? null}::uuid is null or c.product_id=${input.productId ?? null})
          and (${input.status ?? null}::text is null or c.status=${input.status ?? null})
        group by c.id
        order by c.created_at desc
        limit ${limit}
      `;
      return rows;
    },

    async get(creativeId: string) {
      const rows = await sql`
        select
          c.*,
          coalesce(jsonb_agg(jsonb_build_object(
            'id',a.id,'kind',a.kind,'role',ca.role,'provider',a.provider,'storageKey',a.storage_key,'mimeType',a.mime_type,'metadata',a.metadata
          )) filter (where a.id is not null),'[]'::jsonb) as assets
        from adf_creative c
        join adf_brand b on b.id=c.brand_id and b.slug=${grant.brandSlug}
        join adf_product prod on prod.id=c.product_id and prod.brand_id=c.brand_id
        left join adf_creative_asset ca on ca.creative_id=c.id
        left join adf_asset a on a.id=ca.asset_id and a.brand_id=c.brand_id
        where c.id=${creativeId} and c.brand_id=${grant.brandId}
        group by c.id
      `;
      return rows[0] ?? null;
    }
  };
}
