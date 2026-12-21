// Renders a community plugin's README for its registry page. The author is not trusted, so no
// HTML they write reaches the page: raw HTML is shown as text, links keep only http, https and
// mailto, images only https, and relative links point at the file in the repository at the
// release tag. The site's Content-Security-Policy is a second line behind this.

import { Marked } from 'marked';

function escapeHtml(s) {
	return String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** Returns href as an absolute URL with an allowed scheme, or null. Relative paths resolve against base. */
export function safeURL(href, base, schemes) {
	if (typeof href !== 'string') return null;
	// Browsers drop control characters and whitespace inside a scheme, so "java\tscript:" is javascript:; refuse any such href.
	if (/[\u0000-\u001f\u007f\s]/.test(href.trim())) return null;
	let url;
	try {
		url = base ? new URL(href.trim(), base) : new URL(href.trim());
	} catch {
		return null;
	}
	if (!schemes.includes(url.protocol)) return null;
	return url.toString();
}

/** Renders README markdown of the GitHub repository fullName at ref into safe HTML. */
export function renderCommunityReadme(markdown, { fullName, ref }) {
	const blob = `https://github.com/${fullName}/blob/${encodeURIComponent(ref)}/`;
	const raw = `https://raw.githubusercontent.com/${fullName}/${encodeURIComponent(ref)}/`;
	const marked = new Marked({ gfm: true, breaks: false, async: false });
	marked.use({
		renderer: {
			html({ text }) {
				return escapeHtml(text);
			},
			link({ href, title, tokens }) {
				const body = this.parser.parseInline(tokens);
				if (typeof href === 'string' && href.startsWith('#')) {
					return `<a href="#${encodeURIComponent(href.slice(1))}">${body}</a>`;
				}
				const url = safeURL(href, blob, ['http:', 'https:', 'mailto:']);
				if (!url) return body;
				const t = title ? ` title="${escapeHtml(title)}"` : '';
				return `<a href="${escapeHtml(url)}"${t} rel="nofollow noopener noreferrer ugc">${body}</a>`;
			},
			image({ href, title, text }) {
				const url = safeURL(href, raw, ['https:']);
				if (!url) return escapeHtml(text ?? '');
				const t = title ? ` title="${escapeHtml(title)}"` : '';
				return `<img src="${escapeHtml(url)}" alt="${escapeHtml(text ?? '')}"${t} loading="lazy" referrerpolicy="no-referrer">`;
			},
			code({ text, lang }) {
				const cls = lang && /^[a-z0-9+#-]{1,20}$/i.test(lang) ? ` class="language-${lang.toLowerCase()}"` : '';
				return `<pre${cls}><code${cls}>${escapeHtml(text)}</code></pre>\n`;
			}
		}
	});
	return marked.parse(markdown);
}
