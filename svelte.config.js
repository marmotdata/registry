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
		// A strict Content-Security-Policy, emitted as a meta tag in every prerendered page because
		// GitHub Pages cannot send headers. Hash mode covers SvelteKit's own inline bootstrap script.
		// The pre-paint theme script is static/theme.js, so it needs no hash. Inline style attributes
		// are used throughout, hence 'unsafe-inline' for styles; SvelteKit adds no style hashes then.
		// Community READMEs show images from any https host. Fonts are bundled, so only 'self'.
		csp: {
			mode: 'hash',
			directives: {
				'default-src': ['self'],
				'script-src': ['self'],
				'style-src': ['self', 'unsafe-inline'],
				'img-src': ['self', 'data:', 'https:'],
				'font-src': ['self'],
				'connect-src': ['self'],
				'object-src': ['none'],
				'base-uri': ['self'],
				'form-action': ['self'],
				'frame-src': ['none']
			}
		},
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
			// The community plugin page has no entries until the registry lists a community plugin.
			// Every other prerenderable route must still be reached.
			handleUnseenRoutes: ({ routes, message }) => {
				if (routes.every((id) => id === '/community/[namespace]/[name]')) return;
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
