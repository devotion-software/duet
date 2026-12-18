import { defineEnvVars } from '@sveltejs/kit/env';

/** Unset or empty is left undefined. */
const optional = (value: string | undefined) => value || undefined;

/** Variables the browser needs, read when the app starts (so one Docker image works anywhere). */
export const variables = defineEnvVars({
	SENTRY_DSN: {
		public: true,
		schema: optional,
		description: 'Sentry DSN for the server and browser. Nothing is sent to Sentry unless this is set.'
	},
	SENTRY_ENVIRONMENT: {
		public: true,
		schema: optional,
		description: 'Sentry environment name. Defaults to production (development in dev).'
	},
	SENTRY_TRACES_SAMPLE_RATE: {
		public: true,
		schema: optional,
		description: 'Share of requests and page loads traced, 0–1. Defaults to 0.1.'
	}
});
