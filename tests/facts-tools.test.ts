/**
 * The tools of the facts.
 *
 * The tests drive the facts tool through its real code path, with real files
 * in a temporary directory. The main session writes, lists and retracts
 * promoted facts.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { promotedFactsFile } from "../extensions/lib/facts-store.ts";
import { registerFactsTool } from "../extensions/worker-tools/facts.ts";
import { fakeRuntime, finish, mainToolOf, OWN } from "./worker-channel-helpers.ts";

test("a fact without a key, without text, or over the limit is refused", async () => {
	const { rt, dir } = fakeRuntime();
	try {
		const facts = mainToolOf(rt, registerFactsTool, "wezterm_worker_facts");

		const noKey = await facts.execute("t1", { action: "set", key: "  ", text: "a text" });
		assert.equal(noKey.isError, true);
		assert.match(noKey.content[0]?.text ?? "", /needs a key/);

		const noText = await facts.execute("t2", { action: "set", key: "build", text: "   " });
		assert.equal(noText.isError, true);
		assert.match(noText.content[0]?.text ?? "", /needs text/);

		const tooLong = await facts.execute("t3", { action: "set", key: "build", text: "x".repeat(4001) });
		assert.equal(tooLong.isError, true);
		assert.match(tooLong.content[0]?.text ?? "", /at most 4000 characters/);
	} finally {
		finish(rt, dir);
	}
});

test("the main session writes and lists promoted facts", async () => {
	const { rt, dir } = fakeRuntime();
	try {
		const facts = mainToolOf(rt, registerFactsTool, "wezterm_worker_facts");
		const written = await facts.execute("t1", {
			action: "set",
			key: "build",
			text: "The build fails on Windows.",
		});
		assert.equal(written.isError, undefined);
		assert.match(written.content[0]?.text ?? "", /fact 'build' is promoted/);
		const file = promotedFactsFile(dir, OWN);
		assert.ok(existsSync(file), "the main session wrote no promoted file");
		assert.match(readFileSync(file, "utf8").trim(), /"text":"The build fails on Windows\."/);

		const listed = await facts.execute("t2", { action: "list" });
		assert.equal(listed.isError, undefined);
		assert.match(listed.content[0]?.text ?? "", /build \[promoted\]/);
		assert.match(listed.content[0]?.text ?? "", /The build fails on Windows\./);
	} finally {
		finish(rt, dir);
	}
});

test("a retraction names the worker that keeps its snapshot", async () => {
	const { rt, dir } = fakeRuntime();
	try {
		const facts = mainToolOf(rt, registerFactsTool, "wezterm_worker_facts");
		await facts.execute("t1", { action: "set", key: "build", text: "The build fails on Windows." });

		const retracted = await facts.execute("t2", { action: "retract", key: "build" });
		assert.equal(retracted.isError, undefined);
		assert.match(retracted.content[0]?.text ?? "", /fact 'build' is retracted/);
		assert.match(retracted.content[0]?.text ?? "", /keeps its snapshot/);

		const listed = await facts.execute("t3", { action: "list" });
		assert.match(listed.content[0]?.text ?? "", /build \[retracted\]/);
	} finally {
		finish(rt, dir);
	}
});

test("the main session refuses to write without a session identity", async () => {
	const { rt, dir } = fakeRuntime();
	try {
		rt.sessionId = null;
		const facts = mainToolOf(rt, registerFactsTool, "wezterm_worker_facts");
		const written = await facts.execute("t1", { action: "set", key: "build", text: "a text" });
		assert.equal(written.isError, true);
		assert.match(written.content[0]?.text ?? "", /no identity/);
		assert.equal(existsSync(join(dir, "facts")), false, "the tool wrote a file without an identity");
	} finally {
		finish(rt, dir);
	}
});

test("the main session refuses an unknown action and the removed promote action", async () => {
	const { rt, dir } = fakeRuntime();
	try {
		const facts = mainToolOf(rt, registerFactsTool, "wezterm_worker_facts");
		const wrongAction = await facts.execute("t1", { action: "drop" });
		assert.equal(wrongAction.isError, true);
		assert.match(wrongAction.content[0]?.text ?? "", /must be one of list, set, retract/);

		const removed = await facts.execute("t2", { action: "promote", key: "build" });
		assert.equal(removed.isError, true);
		assert.match(removed.content[0]?.text ?? "", /must be one of list, set, retract/);
	} finally {
		finish(rt, dir);
	}
});
