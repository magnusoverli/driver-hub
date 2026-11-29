import type { IndicatorTone } from '#lib/ui/indicator.js';
import type { CheckState, InventoryState, RunState } from './view';

export const runTone: Record<RunState, IndicatorTone> = {
	running: 'ok',
	starting: 'progress',
	failed: 'fail',
	stopped: 'muted',
	unknown: 'warn'
};

export const checkTone: Record<CheckState, IndicatorTone> = {
	passing: 'ok',
	failing: 'fail',
	none: 'neutral',
	unknown: 'warn',
	inactive: 'muted'
};

export const inventoryTone: Record<InventoryState, IndicatorTone> = {
	listed: 'ok',
	missing: 'progress',
	unknown: 'warn'
};
