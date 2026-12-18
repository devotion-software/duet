import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Duet's own version, public, so a Duet project can use this as its version URL. */
export const GET: RequestHandler = () =>
	json({ version: __APP_VERSION__ }, { headers: { 'cache-control': 'public, max-age=60' } });
