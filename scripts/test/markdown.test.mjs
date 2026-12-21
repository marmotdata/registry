import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderCommunityReadme, safeURL } from '../lib/markdown.mjs';

const render = (md) => renderCommunityReadme(md, { fullName: 'kelp-data/marmot-plugin-warehouse', ref: 'v0.1.0' });

// Every way a README could try to run script or load something active on the registry page.
const attacks = [
	'<script>alert(1)</script>',
	'Text <script>alert(1)</script> inline',
	'<img src=x onerror="alert(1)">',
	'<svg onload=alert(1)></svg>',
	'<iframe src="https://evil.example"></iframe>',
	'<a href="javascript:alert(1)">x</a>',
	'[x](javascript:alert(1))',
	'[x](JAVASCRIPT:alert(1))',
	'[x](java\tscript:alert(1))',
	'[x](&#106;avascript:alert(1))',
	'[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
	'[x](vbscript:msgbox(1))',
	'[x][ref]\n\n[ref]: javascript:alert(1)',
	'<javascript:alert(1)>',
	'![x](javascript:alert(1))',
	'![x](data:image/svg+xml;base64,PHN2Zy8+)',
	'![x](http://insecure.example/a.png)',
	'[x](https://ok.example "a\\" onmouseover=\\"alert(1)")',
	'```html" onload="alert(1)\ncode\n```',
	'<div style="background:url(javascript:alert(1))">x</div>',
	'<style>body{display:none}</style>',
	'<form action="https://evil.example"><input></form>',
	'<meta http-equiv="refresh" content="0;url=https://evil.example">'
];

test('a README can inject no script, active content or HTML', () => {
	for (const md of attacks) {
		const html = render(md);
		assert.doesNotMatch(html, /<(script|svg|iframe|style|form|input|meta|div)\b/i, md);
		// Escaped text such as &lt;img onerror=...&gt; is harmless; only real tags may not carry handlers.
		for (const tag of html.match(/<[a-z][^>]*>/gi) ?? []) assert.doesNotMatch(tag.replace(/"[^"]*"/g, `""`), /\son[a-z]+\s*=/i, `${md} gave ${tag}`);
		assert.doesNotMatch(html, /href="\s*(javascript|data|vbscript):/i, md);
		assert.doesNotMatch(html, /src="\s*(javascript|data|http):/i, md);
		for (const m of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
			assert.match(m[1], /^(https:\/\/|http:\/\/|mailto:|#)/, `${md} gave ${m[1]}`);
		}
	}
});

test('ordinary markdown still renders', () => {
	const html = render('# Warehouse\n\nSee [the docs](https://docs.example/x) and [setup](docs/setup.md#start), or [mail](mailto:a@example.com).\n\n![logo](img/logo.png)\n\n```yaml\nname: warehouse\n```\n\n[top](#warehouse)\n');
	assert.match(html, /<h1[^>]*>Warehouse<\/h1>/);
	assert.match(html, /href="https:\/\/docs\.example\/x"/);
	assert.match(html, /href="https:\/\/github\.com\/kelp-data\/marmot-plugin-warehouse\/blob\/v0\.1\.0\/docs\/setup\.md#start"/);
	assert.match(html, /href="mailto:a@example\.com"/);
	assert.match(html, /src="https:\/\/raw\.githubusercontent\.com\/kelp-data\/marmot-plugin-warehouse\/v0\.1\.0\/img\/logo\.png"/);
	assert.match(html, /<pre class="language-yaml"><code class="language-yaml">name: warehouse/);
	assert.match(html, /href="#warehouse"/);
	assert.match(html, /rel="nofollow noopener noreferrer ugc"/);
});

test('raw HTML is shown as text', () => {
	assert.match(render('<b>bold</b>'), /&lt;b&gt;bold&lt;\/b&gt;/);
});

test('safeURL keeps only the schemes asked for', () => {
	assert.equal(safeURL('https://a.example/x', null, ['https:']), 'https://a.example/x');
	assert.equal(safeURL('http://a.example/x', null, ['https:']), null);
	assert.equal(safeURL(' javascript:alert(1)', 'https://b.example/', ['https:']), null);
	assert.equal(safeURL('x.png', 'https://b.example/d/', ['https:']), 'https://b.example/d/x.png');
});
