/**
 * The documents under docs/ hold the reference material of the repository.
 *
 * The README stays the entry point. The test checks that the README stays
 * short, that every document exists, and that the links of every document
 * resolve.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");

/** The documents under docs/ that the README links. */
const DOCUMENTS = [
	"docs/backends.md",
	"docs/channel-and-facts.md",
	"docs/concurrency.md",
	"docs/configuration.md",
	"docs/development.md",
	"docs/lifecycle.md",
	"docs/repository-layout.md",
	"docs/usage.md",
];

/** The maximum number of lines of the README. */
const MAX_README_LINES = 400;

function read(path: string): string {
	return readFileSync(join(ROOT, path), "utf8");
}

test("the README stays the entry point and stays short", () => {
	const lines = read("README.md").split("\n").length;
	assert.ok(lines <= MAX_README_LINES, `the README holds ${lines} lines`);
});

test("the README names every document under docs/ that holds reference material", () => {
	const readme = read("README.md");
	for (const document of DOCUMENTS) {
		assert.ok(existsSync(join(ROOT, document)), document);
		assert.ok(readme.includes(`](${document})`), `the README links ${document}`);
	}
});

test("every relative link of every document resolves to an existing file", () => {
	const broken: string[] = [];
	for (const document of ["README.md", ...DOCUMENTS]) {
		for (const match of read(document).matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
			const target = match[1];
			if (target.startsWith("http")) continue;
			const path = resolve(dirname(join(ROOT, document)), target);
			if (!existsSync(path)) broken.push(`${document} -> ${target}`);
		}
	}
	assert.deepEqual(broken, [], "A link of a document points at a file that does not exist.");
});

test("every document under docs/ holds one top heading", () => {
	for (const document of DOCUMENTS) {
		const headings = read(document)
			.split("\n")
			.filter((line) => /^#{1,6} /.test(line));
		assert.ok(headings.length > 0, document);
		assert.equal(headings[0].startsWith("# "), true, `${document} starts with one top heading`);
		for (const heading of headings.slice(1)) {
			assert.equal(heading.startsWith("## "), true, `${document} holds a heading below the top level`);
		}
	}
});
