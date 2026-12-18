/**
 * Sentry in the browser: errors, page-load and navigation traces, and session replays. Off unless
 * SENTRY_DSN is set. Replays mask all text and inputs, mask attributes that can hold task or
 * project content, and block images and video, so only the page's structure and clicks are
 * recorded. Page URLs in replays are scrubbed like everything else (#lib/sentry).
 */
import * as Sentry from '@sentry/sveltekit';
import { dev } from '$app/env';
import { SENTRY_DSN, SENTRY_ENVIRONMENT, SENTRY_TRACES_SAMPLE_RATE } from '$app/env/public';
import { scrubDeep, scrubEvent, sentryEnvironment, sharedOptions, tracesSampleRate } from '#lib/sentry';

if (SENTRY_DSN) {
	const environment = sentryEnvironment(SENTRY_ENVIRONMENT, !dev);
	Sentry.init({
		dsn: SENTRY_DSN,
		environment,
		tracesSampleRate: tracesSampleRate(SENTRY_TRACES_SAMPLE_RATE),
		// Send through Duet's own server (instrumentation.server.ts forwards it to Sentry).
		tunnel: true,
		integrations: [
			Sentry.replayIntegration({
				maskAllText: true,
				maskAllInputs: true,
				blockAllMedia: true,
				// Task and project names also appear in tooltips, labels and link targets.
				maskAttributes: ['title', 'placeholder', 'aria-label', 'aria-description', 'alt', 'href'],
				// The navigation and request breadcrumbs in the recording carry page and API URLs. The
				// SDK only passes these custom entries here, not DOM snapshots, whose text is masked above.
				beforeAddRecordingEvent: (event) => scrubDeep(event)
			})
		],
		// A tenth of production sessions are recorded, and every session that hits an error.
		replaysSessionSampleRate: environment === 'production' ? 0.1 : 0,
		replaysOnErrorSampleRate: 1,
		...sharedOptions()
	});
	// Replay events skip beforeSend; this scrubs the list of pages they visited.
	Sentry.addEventProcessor((event) => (event.type === 'replay_event' ? scrubEvent(event) : event));
}

export const handleError = Sentry.handleErrorWithSentry();
