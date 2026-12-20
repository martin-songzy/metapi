import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { deleteModelProbeKeyConfigs } from './modelProbeKeyConfigService.js';
import { deleteDisabledProbeModels } from './modelProbeDisabledModelsService.js';
import { deleteModelProbeHeaders } from './modelProbeHeadersService.js';
import { deleteModelProbeSiteStream } from './modelProbeSiteStreamService.js';

export async function deleteSite(siteId: number): Promise<void> {
  await db.transaction(async (tx) => {
    const accounts = await tx.select({ id: schema.accounts.id }).from(schema.accounts).where(eq(schema.accounts.siteId, siteId)).all();
    for (const { id } of accounts) await deleteModelProbeKeyConfigs(tx, id);
    await deleteDisabledProbeModels([siteId], tx);
    await tx.delete(schema.sites).where(eq(schema.sites.id, siteId)).run();
    await deleteModelProbeHeaders(siteId, tx);
    await deleteModelProbeSiteStream(siteId, tx);
  });
}
