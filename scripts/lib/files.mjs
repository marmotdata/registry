// Reading and writing the community records under community/.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Every committed record, community/<namespace>/<name>.json. */
export function readRecords(dir) {
	const records = [];
	if (!existsSync(dir)) return records;
	for (const ns of readdirSync(dir, { withFileTypes: true })) {
		if (!ns.isDirectory()) continue;
		for (const file of readdirSync(join(dir, ns.name))) {
			if (file.endsWith('.json')) records.push(JSON.parse(readFileSync(join(dir, ns.name, file), 'utf8')));
		}
	}
	return records;
}

export function readJSON(path, fallback) {
	return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
}

export function writeJSON(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

export function writeText(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

export function remove(path) {
	rmSync(path, { force: true });
}
