import type { Allocation } from './queries';

export type TaskEvent = NonNullable<Allocation['events']>[number];

/** Generic follow-up events that say a failure happened, not what it was. */
const followUps = new Set(['Not Restarting', 'Killing', 'Killed', 'Restart Signaled']);

/**
 * Why the driver task failed, from Nomad's task events: the newest event that failed the task
 * and explains it, else the newest one with an exit code, else the newest one with a message.
 */
export function failureReason(allocation: Pick<Allocation, 'events'> | null): TaskEvent | null {
	const events = [...(allocation?.events ?? [])].reverse();
	return (
		events.find((e) => e.failsTask && e.message && !followUps.has(e.type)) ??
		events.find((e) => e.exitCode !== undefined) ??
		events.find((e) => e.failsTask && e.message) ??
		null
	);
}

/** One line for a failure: "Driver Failure: <message> (exit code 1)". */
export function failureText(event: TaskEvent): string {
	const parts = [event.message ? `${event.type}: ${event.message}` : event.type];
	if (event.exitCode !== undefined) parts.push(`(exit code ${event.exitCode})`);
	return parts.join(' ');
}
