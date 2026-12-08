#!/usr/bin/env node
/*
 * Checks a LibreProjects checkout for problems a reviewer would otherwise
 * have to spot by eye: broken syntax, dangling references, missing logos.
 *
 * Usage: node check-data.js <head dir> [<base dir>]
 *
 * With a base checkout, only problems that the change introduces are errors;
 * problems already present in the base are listed as warnings, so that an
 * old defect never blocks an unrelated pull request.
 *
 * Writes a Markdown report to $REPORT_FILE, or else to $GITHUB_STEP_SUMMARY,
 * when one is set, and the
 * list of added or changed projects to $CHANGED_PROJECTS_FILE when it is set.
 */
'use strict';
const fs = require('fs');
const path = require('path');

function loadData(dir) {
	const file = path.join(dir, 'js', 'data.json');
	const src = fs.readFileSync(file, 'utf8');
	const start = src.indexOf('var lp');
	const end = src.indexOf('$(document)');
	if (start < 0 || end < 0) {
		throw new Error('js/data.json: cannot find "var lp = {...}" followed by "$(document)"');
	}
	// data.json is JavaScript, not JSON: evaluate the object literal only.
	const lp = new Function(src.slice(start, end) + '; return lp;')();
	return { lp, src };
}

function pngSize(file) {
	const buf = fs.readFileSync(file);
	const signature = '89504e470d0a1a0a';
	if (buf.length < 24 || buf.toString('hex', 0, 8) !== signature) {
		return null;
	}
	return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function isUrl(value) {
	try {
		const url = new URL(value);
		return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname;
	} catch (e) {
		return false;
	}
}

function check(dir) {
	const issues = [];
	const add = (message) => issues.push(message);

	// Locales: every file must be valid JSON, or the translation is ignored.
	const localeDir = path.join(dir, 'js', 'locales');
	for (const name of fs.readdirSync(localeDir).filter((f) => f.endsWith('.json')).sort()) {
		try {
			JSON.parse(fs.readFileSync(path.join(localeDir, name), 'utf8'));
		} catch (e) {
			add(`js/locales/${name}: invalid JSON (${e.message})`);
		}
	}

	let data;
	try {
		data = loadData(dir);
	} catch (e) {
		add(`js/data.json: cannot be evaluated (${e.message})`);
		return { issues, lp: null };
	}
	const { lp, src } = data;

	// Line endings: data.json uses CRLF; a mix shows up as a rewrite of the whole file.
	const crlf = (src.match(/\r\n/g) || []).length;
	const lf = (src.match(/\n/g) || []).length - crlf;
	if (crlf && lf) {
		add(`js/data.json: mixed line endings (${crlf} CRLF, ${lf} LF)`);
	}

	const ids = (list) => new Set((list || []).map((x) => x.id));
	const categories = ids(lp.categories);
	const licenses = ids(lp.licenses);
	const alternatives = ids(lp.alternatives);
	const locales = ids(lp.locales);

	for (const locale of locales) {
		if (locale !== 'en' && !fs.existsSync(path.join(localeDir, locale + '.json'))) {
			add(`locale "${locale}": js/locales/${locale}.json is missing`);
		}
	}
	for (const license of lp.licenses || []) {
		if (license.address && !isUrl(license.address)) {
			add(`license "${license.id}": address is not a valid URL`);
		}
		if (!fs.existsSync(path.join(dir, 'logos', 'licenses', license.id + '.png'))) {
			add(`license "${license.id}": logos/licenses/${license.id}.png is missing`);
		}
	}
	for (const alternative of lp.alternatives || []) {
		if (!isUrl(alternative.address)) {
			add(`alternative "${alternative.id}": address is not a valid URL`);
		}
		if (!fs.existsSync(path.join(dir, 'logos', 'alternatives', alternative.id + '.png'))) {
			add(`alternative "${alternative.id}": logos/alternatives/${alternative.id}.png is missing`);
		}
	}

	const seen = new Set();
	for (const project of lp.projects || []) {
		const id = project.id;
		const where = `project "${id}"`;
		if (!id || !/^[a-z0-9-]+$/.test(id)) {
			add(`${where}: id must use only lowercase letters, digits and dashes`);
		}
		if (seen.has(id)) {
			add(`${where}: duplicate id`);
		}
		seen.add(id);
		for (const field of ['name', 'description', 'address']) {
			if (!project[field] || typeof project[field] !== 'string') {
				add(`${where}: "${field}" is missing`);
			}
		}
		if (!categories.has(project.category)) {
			add(`${where}: unknown category "${project.category}"`);
		}
		if (project.address && !isUrl(project.address)) {
			add(`${where}: address is not a valid URL`);
		}
		if (project.source && !isUrl(project.source)) {
			add(`${where}: source is not a valid URL`);
		}
		if (!project.source) {
			add(`${where}: "source" (link to the source code) is missing`);
		}
		if (!Array.isArray(project.licenses) || !project.licenses.length) {
			add(`${where}: "licenses" is missing`);
		}
		for (const license of project.licenses || []) {
			if (!licenses.has(license)) {
				add(`${where}: unknown license "${license}"`);
			}
		}
		for (const alternative of project.alternative || []) {
			if (!alternatives.has(alternative)) {
				add(`${where}: unknown alternative "${alternative}"`);
			}
		}
		const logo = path.join(dir, 'logos', id + '.png');
		if (!fs.existsSync(logo)) {
			add(`${where}: logos/${id}.png is missing`);
		} else {
			const size = pngSize(logo);
			if (!size) {
				add(`${where}: logos/${id}.png is not a PNG file`);
			} else if (size.width !== size.height || size.width < 70) {
				// The page shows logos at 70x70: they must be square and at least that big.
				add(`${where}: logos/${id}.png is ${size.width}x${size.height}, expected a square of at least 70x70 (160x160 recommended)`);
			}
		}
	}

	for (const favorite of lp.defaultFavorites || []) {
		if (!seen.has(favorite)) {
			add(`defaultFavorites: unknown project "${favorite}"`);
		}
	}

	return { issues, lp };
}

function changedProjects(head, base) {
	const before = new Map(((base && base.projects) || []).map((p) => [p.id, JSON.stringify(p)]));
	const after = new Map(((head && head.projects) || []).map((p) => [p.id, p]));
	const added = [];
	const changed = [];
	for (const [id, project] of after) {
		if (!before.has(id)) {
			added.push(project);
		} else if (before.get(id) !== JSON.stringify(project)) {
			changed.push(project);
		}
	}
	const removed = [...before.keys()].filter((id) => !after.has(id));
	return { added, changed, removed };
}

function escape(text) {
	return String(text == null ? '' : text).replace(/\|/g, '\\|').replace(/</g, '&lt;');
}

function main() {
	const headDir = process.argv[2] || '.';
	const baseDir = process.argv[3];
	const head = check(headDir);
	const base = baseDir ? check(baseDir) : { issues: [], lp: null };

	// Compare without the details in brackets: the position of a JSON
	// syntax error moves whenever lines are added above it.
	const key = (issue) => issue.replace(/ \(.*\)$/, '');
	const oldKeys = new Set(base.issues.map(key));
	const newKeys = new Set(head.issues.map(key));
	const errors = head.issues.filter((i) => !oldKeys.has(key(i)));
	const warnings = head.issues.filter((i) => oldKeys.has(key(i)));
	const fixed = base.issues.filter((i) => !newKeys.has(key(i)));

	for (const e of errors) {
		console.log(`::error::${e}`);
	}
	for (const w of warnings) {
		console.log(`pre-existing: ${w}`);
	}

	const diff = baseDir ? changedProjects(head.lp, base.lp) : { added: [], changed: [], removed: [] };
	if (process.env.CHANGED_PROJECTS_FILE) {
		const urls = [];
		for (const p of [...diff.added, ...diff.changed]) {
			for (const field of ['address', 'source']) {
				if (p[field] && isUrl(p[field])) {
					urls.push(`${p.id}\t${field}\t${p[field]}`);
				}
			}
		}
		fs.writeFileSync(process.env.CHANGED_PROJECTS_FILE, urls.join('\n') + (urls.length ? '\n' : ''));
	}

	const out = [];
	out.push('## Data check');
	out.push('');
	out.push(errors.length
		? `:x: **${errors.length} new problem(s)** introduced by this change:`
		: ':white_check_mark: No new problems.');
	for (const e of errors) out.push(`- ${escape(e)}`);
	if (fixed.length) {
		out.push('', `:tada: ${fixed.length} pre-existing problem(s) fixed:`);
		for (const f of fixed) out.push(`- ${escape(f)}`);
	}
	if (baseDir) {
		const logoBase = process.env.LOGO_BASE_URL;
		if (diff.added.length || diff.changed.length) {
			out.push('', '### Added or changed projects', '');
			out.push('| | Project | Category | Address | Source | Licenses | Alternative to |');
			out.push('|---|---|---|---|---|---|---|');
			for (const p of [...diff.added, ...diff.changed]) {
				const logo = logoBase ? `<img src="${logoBase}/logos/${p.id}.png" width="48" style="background:#333">` : '';
				const label = diff.added.includes(p) ? 'new' : 'changed';
				out.push(`| ${logo} | **${escape(p.name)}** (${label})<br>${escape(p.description)} | ${escape(p.category)} | ${escape(p.address)} | ${escape(p.source)} | ${escape((p.licenses || []).join(', '))} | ${escape((p.alternative || []).join(', '))} |`);
			}
		}
		if (diff.removed.length) {
			out.push('', `### Removed projects`, '', diff.removed.map((id) => '`' + id + '`').join(', '));
		}
	}
	if (warnings.length) {
		out.push('', `<details><summary>${warnings.length} pre-existing problem(s), not caused by this change</summary>`, '');
		for (const w of warnings) out.push(`- ${escape(w)}`);
		out.push('', '</details>');
	}
	const report = out.join('\n') + '\n';
	const target = process.env.REPORT_FILE || process.env.GITHUB_STEP_SUMMARY;
	if (target) {
		fs.appendFileSync(target, report);
	} else {
		process.stdout.write('\n' + report);
	}
	process.exitCode = errors.length ? 1 : 0;
}

main();
