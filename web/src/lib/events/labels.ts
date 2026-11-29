import { m } from '#lib/paraglide/messages.js';
import type { IndicatorTone } from '#lib/ui/indicator.js';
import type { DeploymentEvent } from './queries';

const actions: Record<DeploymentEvent['action'], () => string> = {
	stage: m.event_action_stage,
	start: m.event_action_start,
	stop: m.event_action_stop,
	restart: m.event_action_restart,
	update: m.event_action_update,
	rollback: m.event_action_rollback,
	rename: m.event_action_rename,
	delete: m.event_action_delete,
	recreate: m.runtime_recreate,
	secret: m.device_save_secret
};

export function eventActionLabel(event: Pick<DeploymentEvent, 'action' | 'version'>): string {
	if (event.action === 'update' && event.version)
		return m.event_action_update_to({ version: event.version });
	if (event.action === 'stage' && event.version)
		return m.event_action_stage_version({ version: event.version });
	return actions[event.action]();
}

export function eventActor(actor: DeploymentEvent['actor']): string {
	switch (actor.kind) {
		case 'operator':
			return actor.name ?? m.event_actor_operator();
		case 'token':
			return m.event_actor_token({ name: actor.name ?? '?' });
		case 'admin-token':
			return m.event_actor_admin_token();
		default:
			return m.event_actor_local();
	}
}

/** Actions whose effect Hub verifies in Nomad after it accepted them. */
const verified = new Set<DeploymentEvent['action']>([
	'stage',
	'start',
	'stop',
	'restart',
	'update',
	'rollback',
	'recreate'
]);

export type EventResult = { tone: IndicatorTone; label: string; detail?: string };

/**
 * What became of a change: refused, accepted and still in progress, or what Nomad then did with
 * it. Changes recorded before Hub verified results only say that they were submitted.
 */
export function eventResult(event: DeploymentEvent): EventResult {
	if (event.outcome === 'failed') return { tone: 'fail', label: m.event_outcome_failed() };
	if (event.outcome === 'uncertain') return { tone: 'warn', label: m.event_outcome_uncertain() };
	const result = event.result;
	if (!result) {
		return verified.has(event.action)
			? { tone: 'neutral', label: m.event_outcome_succeeded() }
			: { tone: 'ok', label: m.event_result_done() };
	}
	switch (result.state) {
		case 'pending':
			return { tone: 'progress', label: m.event_result_pending() };
		case 'applied':
			return {
				tone: 'ok',
				label: m.event_result_applied(),
				detail: result.detail ? m.event_result_on({ host: result.detail }) : undefined
			};
		case 'failed':
			return {
				tone: 'fail',
				label: m.event_result_failed(),
				detail: result.detail === 'timeout' ? m.event_result_timeout() : result.detail
			};
		case 'superseded':
			return {
				tone: 'muted',
				label: m.event_result_superseded(),
				detail: result.detail === 'job_missing' ? m.event_result_job_missing() : undefined
			};
	}
}

/** Changes someone should look at: refused, without a definite answer, or failed in Nomad. */
export function eventNeedsAttention(event: DeploymentEvent): boolean {
	return event.outcome !== 'succeeded' || event.result?.state === 'failed';
}
