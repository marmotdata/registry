import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import adapter from '@sveltejs/adapter-static';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),

	compilerOptions: {
		// mm-button and friends render a native button in their shadow root, which Svelte's
		// a11y checks can't see. Keep the checks for everything else.
		warningFilter: (w) =>
			!(
				(w.code === 'a11y_click_events_have_key_events' ||
					w.code === 'a11y_no_static_element_interactions') &&
				/`<mm-[a-z-]+>`/.test(w.message)
			)
	},

	kit: {
		adapter: adapter({
			pages: 'build',
			assets: 'build',
			fallback: '404.html',
			precompress: false,
			strict: true
		}),
		paths: {
			base: /** @type {'' | `/${string}`} */ (process.env.BASE_PATH ?? '')
		},
		prerender: {
			handleHttpError: ({ path, referrer, message, status }) => {
				// Plugin detail pages embed upstream docs whose links reference
				// pages in the source doc site, not routes here. Let those 404s pass.
				if (status === 404) {
					console.warn(`Skipping broken link: ${path} (from ${referrer})`);
					return;
				}
				throw new Error(message);
			},
			// The same upstream docs link to headings their later versions renamed. A stale anchor
			// must not fail the build, because this job also re-signs the plugin index before it expires.
			handleMissingId: ({ path, id, referrers }) => {
				console.warn(`Skipping missing anchor: ${path}#${id} (from ${referrers.join(', ')})`);
			}
		}
	}
};

export default config;
