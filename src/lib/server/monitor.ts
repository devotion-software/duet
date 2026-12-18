import { createMonitor } from '@devotion/monitor';
import { sql } from 'drizzle-orm';
import { db } from './db';

/**
 * Status for the Devotion admin monitor, served at /health. Anyone gets `{ ok, status }`;
 * a request with `Authorization: Bearer <MONITOR_TOKEN>` also gets the version, commit
 * (from SOURCE_COMMIT in Coolify) and the db check.
 */
export const monitor = createMonitor({
	app: 'duet',
	version: __APP_VERSION__,
	checks: {
		db: () => db.execute(sql`select 1`)
	}
});
