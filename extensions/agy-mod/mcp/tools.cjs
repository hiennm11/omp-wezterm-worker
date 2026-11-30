/**
 * The tools of the MCP server of an Antigravity CLI session.
 *
 * The server exposes the report tool of the worker, the four channel tools
 * of ADR 0024 and the fact tool of ADR 0037. The client of the program calls
 * them by name.
 *
 * The module holds no state. The server script runs through the command
 * processor of Windows, so it is a CommonJS script.
 */

/** The states that the report tool accepts. */
const REPORT_STATES = ["working", "waiting", "needs_input", "completed"];

/** The name of the report tool. */
const REPORT_TOOL = "wezterm_worker_report";

/** The tools that the server exposes. */
function tools() {
	return [
		{
			name: REPORT_TOOL,
			description:
				"Report the state of your task. Use this tool once per instruction cycle. " +
				"A report is the only evidence that the owner accepts. " +
				"Report completed only when every task-owned work has finished and you observed every background result.",
			inputSchema: {
				type: "object",
				properties: {
					state: { type: "string", enum: REPORT_STATES },
					result: { type: "string" },
					dependency: { type: "string" },
					resumeCondition: { type: "string" },
					needs: { type: "string" },
					detail: { type: "string" },
				},
				required: ["state"],
			},
		},
		{
			name: "wezterm_worker_note_to_main",
			description:
				"Write a short note to the main session. " +
				"A note changes no state of the task and it does not wake the main session. " +
				"The main session reads the notes with its own tool.",
			inputSchema: {
				type: "object",
				properties: { text: { type: "string", description: "The text of the note. At most 4000 characters." } },
				required: ["text"],
			},
		},
		{
			name: "wezterm_worker_notes_from_main",
			description:
				"Read the notes that the main session wrote for you. " +
				"Call it at the start of each instruction cycle and before you report completed. " +
				"Pass the number of the last note that you read, or 0 for the first read.",
			inputSchema: {
				type: "object",
				properties: {
					afterSeq: {
						type: "number",
						description: "The number of the last note that you read. The default is 0, which gives every note.",
					},
				},
			},
		},
		{
			name: "wezterm_worker_propose_fact",
			description:
				"Propose a fact to the main session. " +
				"The fact waits in your session directory until the main session promotes it. " +
				"A proposed fact changes nothing for another worker.",
			inputSchema: {
				type: "object",
				properties: {
					key: { type: "string", description: "The key of the fact. A short name that is unique in the store." },
					text: { type: "string", description: "The text of the fact. At most 4000 characters." },
				},
				required: ["key", "text"],
			},
		},
	];
}

module.exports = { REPORT_STATES, REPORT_TOOL, tools };
