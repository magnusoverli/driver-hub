import { describe, expect, it } from 'vitest';
import { failureReason, failureText } from './failure';

describe('failure reason', () => {
	it('prefers the event that failed the task and says why over generic follow-ups', () => {
		const reason = failureReason({
			events: [
				{ type: 'Received', message: 'Task received by client' },
				{
					type: 'Driver Failure',
					message: 'Failed to pull image: manifest unknown',
					failsTask: true
				},
				{ type: 'Not Restarting', message: 'Error was unrecoverable', failsTask: true }
			]
		});
		expect(reason?.type).toBe('Driver Failure');
		expect(failureText(reason!)).toBe('Driver Failure: Failed to pull image: manifest unknown');
	});

	it('falls back to an exit code, and reports nothing without evidence', () => {
		const reason = failureReason({
			events: [{ type: 'Terminated', message: 'Exit Code: 2', exitCode: 2 }]
		});
		expect(failureText(reason!)).toBe('Terminated: Exit Code: 2 (exit code 2)');
		expect(failureReason({ events: [{ type: 'Started' }] })).toBeNull();
		expect(failureReason(null)).toBeNull();
	});
});
