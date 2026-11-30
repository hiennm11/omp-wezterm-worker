/**
 * The files of an Antigravity CLI session.
 *
 * The session directory of a worker holds the file `.agents/hooks.json`,
 * the file `.agents/mcp_config.json` and the file of the settings of the
 * session. The flag `--add-dir` of the program loads the first two files,
 * and the flag `--settings` loads the third one.
 *
 * The module copies the hook script and the MCP server of the package into
 * the session directory of the worker. Every session owns its own copy, so
 * two workers never share one script.
 *
 * The module never writes under the home folder of the user. It writes only
 * inside the session directory that the caller names.
 */

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { AGY_CUSTOM_DIR, agyPath } from "./agy-session.ts";

/** The directory of the hook scripts and of the MCP server of the package. */
export const AGY_MOD_DIR = join(import.meta.dirname, "..", "agy-mod");

/** The name of the file that holds the hooks of a session. */
const AGY_HOOKS_FILE = "hooks.json";

/** The name of the file that holds the MCP servers of a session. */
const AGY_MCP_FILE = "mcp_config.json";

/** The name of the hook script of the package. */
const HOOK_SCRIPT = "hook.cjs";

/** The name of the MCP server script of the package. */
const MCP_SCRIPT = "server.cjs";

/** The name of the script of the tools of the MCP server. */
const MCP_TOOLS_SCRIPT = "tools.cjs";

/**
 * The hook that covers the tools of the session.
 *
 * The program names a tool in the field `matcher`. The value `*` covers
 * every tool of the session.
 */
const TOOL_MATCHER = "*";

/**
 * The hook script of one session, with its path.
 *
 * The copy lives in the session directory, so the program of the user never
 * runs a script of the extension directory.
 */
function copyHookScript(sessionDir: string): string {
	const dir = join(sessionDir, AGY_CUSTOM_DIR, "hooks");
	mkdirSync(dir, { recursive: true });
	const target = join(dir, HOOK_SCRIPT);
	copyFileSync(join(AGY_MOD_DIR, "hooks", HOOK_SCRIPT), target);
	return target;
}

/**
 * The MCP server script of one session, with its path.
 *
 * The copy lives in the session directory, so the program of the user never
 * runs a script of the extension directory. The script of the tools of the
 * server goes with it, because the server requires it.
 */
function copyMcpScript(sessionDir: string): string {
	const dir = join(sessionDir, AGY_CUSTOM_DIR, "mcp");
	mkdirSync(dir, { recursive: true });
	const target = join(dir, MCP_SCRIPT);
	copyFileSync(join(AGY_MOD_DIR, "mcp", MCP_SCRIPT), target);
	copyFileSync(join(AGY_MOD_DIR, "mcp", MCP_TOOLS_SCRIPT), join(dir, MCP_TOOLS_SCRIPT));
	return target;
}

/**
 * The command of one hook of a session.
 *
 * The program runs the hooks of a session through the command processor of
 * Windows, so the command names `node` and the path of the script. The path
 * holds the slashes of the program, because the program parses the file of
 * the hooks as JSON.
 */
function hookCommand(script: string): string {
	return `node "${agyPath(script)}"`;
}

/**
 * The file of the hooks of one session.
 *
 * The file holds one named hook. The named hook covers the events of the
 * session. The `PreToolUse` hook answers `allow`, so the call proceeds and
 * the permission of the person stays.
 */
export function agyHooks(hookScript: string): string {
	const hooks = {
		SessionStart: [{ type: "command", command: hookCommand(hookScript) }],
		PreInvocation: [{ type: "command", command: hookCommand(hookScript) }],
		PreToolUse: [{ matcher: TOOL_MATCHER, hooks: [{ type: "command", command: hookCommand(hookScript) }] }],
		PostToolUse: [{ matcher: TOOL_MATCHER, hooks: [{ type: "command", command: hookCommand(hookScript) }] }],
		Stop: [{ type: "command", command: hookCommand(hookScript) }],
	};
	return `${JSON.stringify({ "wezterm-worker": { enabled: true, ...hooks } }, null, 2)}\n`;
}

/**
 * The file of the MCP servers of one session.
 *
 * The file names one server of type stdio. The server exposes the report
 * tool of the worker.
 */
export function agyMcpConfig(mcpScript: string): string {
	const config = {
		mcpServers: {
			weztermworker: {
				command: "node",
				args: [agyPath(mcpScript)],
				tools: {
					wezterm_worker_report: { eager: true },
				},
			},
		},
	};
	return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * Write the files of the session of a worker.
 *
 * The function writes the file of the hooks and the file of the MCP servers
 * into the folder `.agents` of the session directory. It returns the paths of
 * the two files.
 */
export function writeAgySessionFiles(sessionDir: string): { hooksFile: string; mcpFile: string } {
	const customDir = join(sessionDir, AGY_CUSTOM_DIR);
	mkdirSync(customDir, { recursive: true });
	const hookScript = copyHookScript(sessionDir);
	const mcpScript = copyMcpScript(sessionDir);
	const hooksFile = join(customDir, AGY_HOOKS_FILE);
	const mcpFile = join(customDir, AGY_MCP_FILE);
	writeFileSync(hooksFile, agyHooks(hookScript), "utf8");
	writeFileSync(mcpFile, agyMcpConfig(mcpScript), "utf8");
	return { hooksFile, mcpFile };
}
