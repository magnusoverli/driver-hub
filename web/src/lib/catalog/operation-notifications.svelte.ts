import { createContext } from 'svelte';
import { toast } from 'svelte-sonner';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { m } from '#lib/paraglide/messages.js';
import { operationOutcome, type Operation } from '#lib/operations/operations.js';

export const [getOperationNotifier, setOperationNotifier] =
	createContext<(op: Operation) => void>();

/** Follow operations started by this operator across navigation, using the shell's existing poll. */
export function followOperations(read: () => readonly Operation[] | undefined) {
	// Only a new poll should advance a notification, not a write to this bookkeeping map.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const running = new Map<string, string>();
	function report(op: Operation) {
		const phase = `${op.state}:${op.buildPhase ?? ''}`;
		if (running.get(op.id) === phase) return;
		if (op.state === 'running') running.set(op.id, phase);
		else running.delete(op.id);

		const { title, body, tone } = operationOutcome(op);
		const show = { info: toast.info, warn: toast.warning, fail: toast.error }[tone];
		show(title, {
			id: `operation:${op.id}`,
			description: body,
			important: tone === 'fail',
			action: {
				label: m.catalog_all_activity(),
				// eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved route with tab
				onClick: () => void goto(`${resolve('/(app)/activity')}?tab=downloads`)
			}
		});
	}
	$effect(() => {
		for (const op of read() ?? []) if (running.has(op.id)) report(op);
	});
	return report;
}
