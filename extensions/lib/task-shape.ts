/**
 * The shape check for the task text of a spawn.
 *
 * A worker that has no scope and no stop criterion wanders and runs long. The
 * check looks for two sections in the task: `Target` and `Acceptance`. It
 * checks that the headings exist. It does not judge their content.
 */

import type { CommsMode } from "./comms-check.ts";

/** The sections that every task must hold. */
export const REQUIRED_SECTIONS = ["Target", "Acceptance"] as const;

/** The file that holds the template of a task. The skill folder of the agents holds it, so the path holds for every project. */
export const TASK_TEMPLATE = "~/.agents/skills/wezterm-omp-pane-ops/task-template.md";

/** The result of the check. */
export interface TaskShape {
	/** The required sections that the task lacks. */
	missing: string[];
	/** `fail` refuses the task. `warn` adds a notice. `pass` and `off` add nothing. */
	verdict: "pass" | "warn" | "fail" | "off";
}

/** The sections of a task that no Markdown heading names. */
export function missingSections(task: string): string[] {
	const headings = new Set<string>();
	for (const match of task.matchAll(/^#{1,6}[ \t]+([^\n]*?)[ \t:]*$/gm)) {
		headings.add(match[1].trim().toLowerCase());
	}
	return REQUIRED_SECTIONS.filter((section) => !headings.has(section.toLowerCase()));
}

/** The verdict for a task. The mode of the communication check sets the strictness. */
export function checkTaskShape(task: string, mode: CommsMode): TaskShape {
	if (mode === "off") return { missing: [], verdict: "off" };
	const missing = missingSections(task);
	if (missing.length === 0) return { missing, verdict: "pass" };
	return { missing, verdict: mode === "enforce" ? "fail" : "warn" };
}

/** The line that names the missing sections. It tells the writer where the template is. */
export function taskShapeLine(shape: TaskShape): string {
	return (
		`The task lacks the sections: ${shape.missing.join(", ")}. ` +
		`Write each section as a Markdown heading, for example "# ${shape.missing[0]}". ` +
		"The section Target names the files that the worker can change and the files that it must not touch. " +
		"The section Acceptance names one command and its expected output. " +
		`The template is in ${TASK_TEMPLATE}.`
	);
}
