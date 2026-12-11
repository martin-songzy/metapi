import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { deleteModelProbeHeaders } from './modelProbeHeadersService.js';
import { deleteModelProbeSiteStream } from './modelProbeSiteStreamService.js';

export async function deleteSite(siteId: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.sites).where(eq(schema.sites.id, siteId)).run();
    await deleteModelProbeHeaders(siteId, tx);
    await deleteModelProbeSiteStream(siteId, tx);
  });
}
