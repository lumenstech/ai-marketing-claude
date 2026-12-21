import { neon } from '@neondatabase/serverless';

export function createJobStore(databaseUrl: string) {
  const sql = neon(databaseUrl);
  return {
    async claimNext(brandId: string, brandSlug: string, kind = 'generate-image') {
      const rows = await sql`
        with next as (
          select j.id from adf_job j
          join adf_creative c on c.id=j.creative_id and c.status='draft'
          join adf_brand b on b.id=c.brand_id and b.id=${brandId} and b.slug=${brandSlug}
          join adf_product p on p.id=c.product_id and p.brand_id=b.id
          where j.kind=${kind} and j.attempts < 3
            and j.payload->>'brandId'=b.id::text and j.payload->>'brandSlug'=b.slug
            and j.payload->>'creativeId'=c.id::text and j.payload->>'productId'=p.id::text
            and j.payload->'brief'=c.brief and c.brief#>>'{product,id}'=p.id::text
            and c.brief#>>'{product,brandId}'=b.id::text
            and j.status='queued'
          order by j.created_at asc
          for update of j skip locked
          limit 1
        )
        update adf_job j
        set status='processing',
            attempts=j.attempts+1,
            started_at=coalesce(j.started_at,now()),
            lease_expires_at=now()+interval '5 minutes',
            error=null,
            updated_at=now()
        from next
        where j.id=next.id
        returning j.*
      `;
      return rows[0] ?? null;
    },

    async complete(id: string, result: unknown) {
      const rows = await sql`
        update adf_job
        set status='completed',result=${JSON.stringify(result)}::jsonb,error=null,lease_expires_at=null,updated_at=now()
        where id=${id}
        returning *
      `;
      return rows[0] ?? null;
    },

    async fail(id: string, error: string) {
      const rows = await sql`
        update adf_job
        set status='failed',error=${error},lease_expires_at=null,updated_at=now()
        where id=${id}
        returning *
      `;
      return rows[0] ?? null;
    },

    async markCreativeGenerated(creativeId: string) {
      await sql`update adf_creative set status='generated' where id=${creativeId} and status='draft'`;
    }
  };
}
