import { sentrySvelteKit } from '@sentry/sveltekit/vite';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };

/**
 * Source maps are uploaded to Sentry only when SENTRY_AUTH_TOKEN (plus SENTRY_ORG and
 * SENTRY_PROJECT) is set at build time, and are then deleted from the build so they aren't served.
 */
const uploadSourceMaps = Boolean(process.env.SENTRY_AUTH_TOKEN);

// Says in the build log whether the upload will happen (the plugin is silent when it won't).
// Never prints the token itself.
if (process.argv.includes('build')) {
	const missing = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT'].filter((name) => !process.env[name]);
	console.log(
		missing.length === 0
			? `[sentry] Uploading source maps for duet@${pkg.version} to ${process.env.SENTRY_ORG}/${process.env.SENTRY_PROJECT}`
			: `[sentry] Not uploading source maps: ${missing.join(', ')} not set for the build`
	);
}

export default defineConfig({
	define: {
		__APP_VERSION__: JSON.stringify(pkg.version)
	},
	plugins: [
		// Must come before the SvelteKit plugin. The release matches SENTRY_RELEASE in #lib/sentry.
		sentrySvelteKit({
			org: process.env.SENTRY_ORG,
			project: process.env.SENTRY_PROJECT,
			authToken: process.env.SENTRY_AUTH_TOKEN,
			autoUploadSourceMaps: uploadSourceMaps,
			release: { name: `duet@${pkg.version}`, create: uploadSourceMaps, finalize: uploadSourceMaps },
			telemetry: false
		}),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			// Server-side spans for handle, loads, actions and endpoints, sent to Sentry by
			// src/instrumentation.server.ts.
			tracing: { server: true }
		})
	],
	server: {
		// Fixed port keeps BETTER_AUTH_URL / OAuth callbacks stable across restarts.
		port: 5180,
		strictPort: true
	}
});
