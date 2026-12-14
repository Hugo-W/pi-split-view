import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const MODULE_URL = new URL("../ui-panels-config.ts", import.meta.url).href;

function createFixture() {
	const home = mkdtempSync(path.join(tmpdir(), "pi-split-view-config-"));
	const agentDir = path.join(home, ".pi", "agent");
	const configPath = path.join(agentDir, "ui-panels.json");
	const scriptPath = path.join(home, "write-config.mjs");
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		scriptPath,
		`import { homedir } from "node:os";
import { resolve } from "node:path";
if (resolve(homedir()) !== resolve(${JSON.stringify(home)})) throw new Error("Unsafe test home");
const config = await import(${JSON.stringify(MODULE_URL)});
const [, , key, value] = process.argv;
const ok = key === "layout"
	? config.saveUiPanelsConfig({ bandHeight: Number(value) })
	: config.saveBandDimension(key, Number(value));
if (!ok) process.exit(2);
`,
	);
	return { home, agentDir, configPath, scriptPath };
}

function runWriter(
	fixture: ReturnType<typeof createFixture>,
	key: "bandHeight" | "toolsWidthPct" | "layout",
	value: number,
	preload?: string,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			USERPROFILE: fixture.home,
			HOME: fixture.home,
			PI_CODING_AGENT_DIR: fixture.agentDir,
		};
		delete env.HOMEDRIVE;
		delete env.HOMEPATH;
		const child = spawn(
			process.execPath,
			[
				"--experimental-strip-types",
				...(preload ? ["--require", preload] : []),
				fixture.scriptPath, key, String(value),
			],
			{ env, windowsHide: true, timeout: 15_000 },
		);
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => (stderr += chunk));
		child.once("error", reject);
		child.once("exit", (code, signal) => {
			if (code === 0) resolve();
			else reject(new Error(`writer exited ${code ?? signal}: ${stderr}`));
		});
	});
}

function assertNoWriteArtifacts(fixture: ReturnType<typeof createFixture>) {
	assert.equal(existsSync(`${fixture.configPath}.lock`), false);
	assert.deepEqual(readdirSync(fixture.agentDir).filter((name) => name.endsWith(".tmp")), []);
}

test(
	"dimension writers merge fields and expose complete JSON",
	{ timeout: 25_000 },
	async (t) => {
		const fixture = createFixture();
		t.after(() => rmSync(fixture.home, { recursive: true, force: true }));
		writeFileSync(
			fixture.configPath,
			JSON.stringify({
				split: true,
				thinking: true,
				tools: true,
				thinkingScope: "turn",
				fixture: { preserve: true },
			}),
		);
		let readError: unknown;
		const reader = setInterval(() => {
			try {
				JSON.parse(readFileSync(fixture.configPath, "utf8"));
			} catch (error) {
				readError = error;
			}
		}, 1);
		try {
			await Promise.all([
				runWriter(fixture, "bandHeight", 22),
				...Array.from({ length: 24 }, (_, index) =>
					runWriter(fixture, "toolsWidthPct", 20 + index),
				),
			]);
		} finally {
			clearInterval(reader);
		}
		assert.equal(readError, undefined);
		const saved = JSON.parse(readFileSync(fixture.configPath, "utf8"));
		assert.equal(saved.bandHeight, 22);
		assert.ok(saved.toolsWidthPct >= 20 && saved.toolsWidthPct < 44);
		assert.equal(saved.thinkingScope, "turn");
		assert.deepEqual(saved.fixture, { preserve: true });
		assertNoWriteArtifacts(fixture);
	},
);

test("a leftover lock fails closed until it is explicitly removed", async (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.home, { recursive: true, force: true }));
	writeFileSync(fixture.configPath, JSON.stringify({ bandHeight: 14, fixture: true }));
	const lockPath = `${fixture.configPath}.lock`;
	mkdirSync(lockPath);
	await assert.rejects(runWriter(fixture, "layout", 25), /writer exited 2/);
	assert.deepEqual(readdirSync(lockPath), []); // not our lock, even if empty
	writeFileSync(path.join(lockPath, "owner"), "crashed-writer");
	await assert.rejects(runWriter(fixture, "bandHeight", 24), /writer exited 2/);
	assert.deepEqual(JSON.parse(readFileSync(fixture.configPath, "utf8")), {
		bandHeight: 14,
		fixture: true,
	});
	assert.equal(readFileSync(path.join(lockPath, "owner"), "utf8"), "crashed-writer");
	assert.deepEqual(
		readdirSync(fixture.agentDir).filter((name) => name.endsWith(".tmp")),
		[],
	);

	rmSync(lockPath, { recursive: true });
	await runWriter(fixture, "bandHeight", 24);
	assert.equal(JSON.parse(readFileSync(fixture.configPath, "utf8")).bandHeight, 24);
	assertNoWriteArtifacts(fixture);
});

test("a malformed config is not overwritten by an incremental save", async (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.home, { recursive: true, force: true }));
	writeFileSync(fixture.configPath, "{not-json");
	await assert.rejects(runWriter(fixture, "bandHeight", 26), /writer exited 2/);
	assert.equal(readFileSync(fixture.configPath, "utf8"), "{not-json");
	assertNoWriteArtifacts(fixture);
});

test("a failed write never leaves a partially acquired lock", async (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.home, { recursive: true, force: true }));
	const preload = path.join(fixture.home, "disk-full.cjs");
	writeFileSync(preload, `
const fs = require("node:fs");
const write = fs.writeFileSync;
fs.writeFileSync = (file, ...args) => {
	if (String(file).startsWith(${JSON.stringify(fixture.configPath)})) {
		throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
	}
	return write(file, ...args);
};
require("node:module").syncBuiltinESMExports();
`);
	await assert.rejects(runWriter(fixture, "bandHeight", 22, preload), /writer exited 2/);
	assert.deepEqual(readdirSync(fixture.agentDir), []);
	await runWriter(fixture, "bandHeight", 23);
	assert.deepEqual(JSON.parse(readFileSync(fixture.configPath, "utf8")), { bandHeight: 23 });
	assertNoWriteArtifacts(fixture);
});

test("rename and cleanup failures return false and still release the lock", async (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.home, { recursive: true, force: true }));
	const original = JSON.stringify({ bandHeight: 14, toolsWidthPct: 35 });
	writeFileSync(fixture.configPath, original);
	const preload = path.join(fixture.home, "deny-replace.cjs");
	writeFileSync(preload, `
const fs = require("node:fs");
const config = ${JSON.stringify(fixture.configPath)};
const rename = fs.renameSync, remove = fs.rmSync;
fs.renameSync = (file, target) => {
	if (target === config) throw new Error("Cannot replace config");
	return rename(file, target);
};
fs.rmSync = (file, options) => {
	if (file.startsWith(config) && file.endsWith(".tmp")) throw new Error("Cannot remove temp");
	return remove(file, options);
};
require("node:module").syncBuiltinESMExports();
`);
	await assert.rejects(runWriter(fixture, "layout", 22, preload), /writer exited 2/);
	assert.equal(readFileSync(fixture.configPath, "utf8"), original);
	assert.equal(existsSync(`${fixture.configPath}.lock`), false);
	assert.equal(readdirSync(fixture.agentDir).filter((f) => f.endsWith(".tmp")).length, 1);
	await runWriter(fixture, "toolsWidthPct", 41);
	assert.deepEqual(JSON.parse(readFileSync(fixture.configPath, "utf8")), {
		bandHeight: 14, toolsWidthPct: 41,
	});
});
