import { m } from '#lib/paraglide/messages.js';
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

export const outcomeTone = {
	succeeded: 'ok',
	failed: 'fail',
	uncertain: 'warn'
} as const;

const outcomes: Record<DeploymentEvent['outcome'], () => string> = {
	succeeded: m.event_outcome_succeeded,
	failed: m.event_outcome_failed,
	uncertain: m.event_outcome_uncertain
};

export function eventOutcomeLabel(event: Pick<DeploymentEvent, 'outcome' | 'code'>): string {
	return outcomes[event.outcome]();
}
