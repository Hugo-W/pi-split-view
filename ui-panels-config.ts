/**
 * ui-panels-config.ts — shared persistent config for the unified split-view
 * extension (thinking / tools / files panels). Stored at ~/.pi/agent/ui-panels.json.
 *
 * Defaults: thinking and tools default ON (when `split` is on); files defaults OFF.
 * `toolMode` defaults to "compact".
 *
 * The JSON stores startup defaults. Band resizes save the dimension that
 * changed. /split-save saves the full layout, including panel toggles.
 */

import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CONFIG_PATH = path.join(homedir(), ".pi", "agent", "ui-panels.json");

export type ToolMode = "compact" | "full";

/** SV-27: how much of the reasoning stream the thinking panel keeps.
 * "turn" = only the current turn (the buffer is cleared on each new user
 * message); "session" = accumulate every turn until MAX_LINES pushes the
 * oldest rows out. */
export type ThinkingScope = "turn" | "session";

export interface UiPanelsConfig {
	/** Master: is the top band (thinking | tools over chat) active. */
	split?: boolean;
	/** Thinking panel within the band. Defaults to true when absent. */
	thinking?: boolean;
	/** Thinking panel buffer scope. Defaults to "session" (accumulate, the
	 * pre-SV-27 behaviour) when absent. */
	thinkingScope?: ThinkingScope;
	/** Tools panel within the band. Defaults to true when absent. */
	tools?: boolean;
	/** Files side panel (fullscreen dock or regular overlay). */
	files?: boolean;
	/** Files panel edit-diff subpanel. Defaults to true when absent. */
	diff?: boolean;
	/** Divider between successive assistant messages in response-only mode:
	 * "rule" = dim dashed line, "space" = plain blank line. Defaults to "rule". */
	answerDivider?: "rule" | "space";
	/** Tool panel detail mode. */
	toolMode?: ToolMode;
	/** Panel C shows response-only (own-rendered) instead of pi's full transcript. */
	trimResponse?: boolean;
	/** Top band height in rows (6–40, default 20). */
	bandHeight?: number;
	/** Tools panel's share of the band width in percent (20–60, default 35). */
	toolsWidthPct?: number;
	/** Files dock width in columns (set by dragging its edge). Absent = auto
	 * (25% of the terminal, 34–48 cols). */
	filesWidth?: number;
}

/** SV-12: strict boolean read — only real booleans count; absent or
 * wrongly-typed values (strings, numbers, objects, null) fall back to the
 * same defaults as a missing field, so bad JSON can never become an
 * accidental truthy flag. */
function boolOr(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

/** Normalize raw config with defaults (never throws). */
export function normalizeConfig(raw: UiPanelsConfig): Required<{
	split: boolean;
	thinking: boolean;
	tools: boolean;
	files: boolean;
	diff: boolean;
	answerDivider: "rule" | "space";
	toolMode: ToolMode;
	thinkingScope: ThinkingScope;
	trimResponse: boolean;
	bandHeight: number;
	toolsWidthPct: number;
	filesWidth: number | null;
}> {
	// SV-12: tolerate any shape — a null root, an array or a primitive reads
	// as an empty config instead of throwing on property access.
	const root: UiPanelsConfig =
		typeof raw === "object" && raw !== null && !Array.isArray(raw)
			? raw
			: {};
	const split = boolOr(root.split, false);
	const tm: ToolMode = root.toolMode === "full" ? "full" : "compact";
	// SV-12: only a real finite number is usable; Number(null) === 0 would
	// otherwise clamp to 6. Non-numeric/unusable values use the default.
	const rawHeight: unknown = root.bandHeight;
	const usableHeight =
		typeof rawHeight === "number" && Number.isFinite(rawHeight)
			? Math.trunc(rawHeight)
			: 20;
	const bandHeight = Math.max(6, Math.min(40, usableHeight));
	// F: toolsWidthPct — same strict typing as bandHeight (real finite number,
	// default 35 on garbage), clamped to 20–60.
	const rawPct: unknown = root.toolsWidthPct;
	const usablePct =
		typeof rawPct === "number" && Number.isFinite(rawPct)
			? Math.trunc(rawPct)
			: 35;
	const toolsWidthPct = Math.max(20, Math.min(60, usablePct));
	// filesWidth: a real finite number ≥ 24 cols (capped at 200), else auto.
	const rawFw: unknown = root.filesWidth;
	const filesWidth =
		typeof rawFw === "number" && Number.isFinite(rawFw) && rawFw >= 24
			? Math.min(200, Math.trunc(rawFw))
			: null;
	return {
		split,
		thinking: split && boolOr(root.thinking, true),
		tools: split && boolOr(root.tools, true),
		files: boolOr(root.files, false),
		diff: boolOr(root.diff, true),
		answerDivider: root.answerDivider === "space" ? "space" : "rule",
		toolMode: tm,
		// SV-27: strict read — only the literal "turn" opts in; anything else
		// falls back to the "session" default, preserving the original behaviour.
		thinkingScope: root.thinkingScope === "turn" ? "turn" : "session",
		trimResponse: boolOr(root.trimResponse, false),
		bandHeight,
		toolsWidthPct,
		filesWidth,
	};
}

function readConfig(): UiPanelsConfig {
	const parsed: unknown = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new TypeError("Expected an object in ui-panels.json");
	}
	return parsed as UiPanelsConfig;
}

export function loadUiPanelsConfig(): UiPanelsConfig {
	try {
		return readConfig();
	} catch {
		return {};
	}
}

// Atomic mkdir serializes the read/merge/replace sequence. A crashed writer
// can leave the directory behind; fail closed instead of guessing that another
// process's lock is stale and potentially deleting a newly-acquired lock.
const LOCK_PATH = `${CONFIG_PATH}.lock`;
const LOCK_RETRY_DELAY = new Int32Array(new SharedArrayBuffer(4));
const LOCK_WAIT_MS = 250;

function acquireConfigLock(): boolean {
	// Limit time spent on the UI thread, including timer overshoot on Windows.
	const deadline = performance.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			mkdirSync(LOCK_PATH);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
			const remaining = deadline - performance.now();
			if (remaining <= 0) return false;
			Atomics.wait(LOCK_RETRY_DELAY, 0, 0, Math.min(5, remaining));
		}
	}
}

function writeConfig(getConfig: () => UiPanelsConfig): boolean {
	if (!acquireConfigLock()) return false;
	let temporaryPath: string | undefined;
	try {
		const config = getConfig();
		temporaryPath = `${CONFIG_PATH}.${process.pid}.${Date.now()}.tmp`;
		writeFileSync(temporaryPath, JSON.stringify(config, null, 2));
		renameSync(temporaryPath, CONFIG_PATH);
		return true;
	} catch {
		try {
			if (temporaryPath) rmSync(temporaryPath, { force: true });
		} catch {
			// A failed temp-file cleanup must not hide the write failure or skip unlock.
		}
		return false;
	} finally {
		try {
			rmdirSync(LOCK_PATH);
		} catch {
			// Never recursively remove unexpected contents or undo a committed save.
		}
	}
}

export function saveBandDimension(key: "bandHeight" | "toolsWidthPct", value: number): boolean {
	return writeConfig(() => {
		let current: UiPanelsConfig;
		try {
			current = readConfig();
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			current = {};
		}
		return { ...current, [key]: value };
	});
}

/** Persist the complete startup layout and report whether the write succeeded. */
export function saveUiPanelsConfig(cfg: UiPanelsConfig): boolean {
	return writeConfig(() => cfg);
}

/**
 * This module is a shared utility imported by split-view.ts. pi auto-discovers
 * every *.ts file in this directory as an extension and requires a default
 * factory export, so expose a no-op one here.
 */
export default function (_pi: ExtensionAPI) {
	/* no-op: this is a shared config module, not a real extension */
}
