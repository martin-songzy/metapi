import { asc } from 'drizzle-orm';

import { db, schema } from '../db/index.js';

/**
 * Sites represented by Connection Management's Complete Account and Direct Key tabs.
 * Every accounts row resolves into exactly one of those two segments; the token
 * pool is a sub-view of complete accounts, not an independent site source. Account
 * health and status do not affect visibility in either segment.
 */
export async function listConnectionManagementSiteIds(): Promise<number[]> {
  const rows = await db.selectDistinct({ siteId: schema.accounts.siteId })
    .from(schema.accounts)
    .orderBy(asc(schema.accounts.siteId))
    .all();
  return rows.map((row) => row.siteId);
}
