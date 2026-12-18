import { monitor } from '#lib/server/monitor';
import type { RequestHandler } from './$types';

// Public and unthrottled; hooks.server.ts skips the session lookup for this path.
export const GET: RequestHandler = ({ request }) => monitor.handler(request);
export const HEAD: RequestHandler = ({ request }) => monitor.handler(request);
