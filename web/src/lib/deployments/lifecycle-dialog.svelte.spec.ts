import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createApiClient } from '#lib/api/client.js';
import type { Preview } from './lifecycle.js';
import type { Deployment } from './queries.js';
import LifecycleHarness from './testing/LifecycleHarness.svelte';

const nodeId = '11111111-1111-4111-8111-111111111111';
const digest = (char: string) => `sha256:${char.repeat(64)}`;

const stopped: Deployment = {
	nodeId,
	asOf: '2026-01-01T00:00:00.000Z',
	driverId: 'meter',
	version: '1.4.0',
	label: 'Edit suite meter',
	settings: {},
	revision: 7,
	image: `images.test/driverhub/k@${digest('a')}`,
	requiresOriginalStopped: false,
	inheritsSite: false,
	previousVersion: null,
	communication: 'unknown',
	approval: 'unknown',
	approvalEvidence: { reason: 'reader_not_configured' },
	communicationEvidence: { state: 'unknown', reason: 'stopped' },
	requested: 'stopped',
	allocations: []
};

const plan = (overrides: Partial<Preview> = {}): Preview => ({
	preview: true,
	requested: 'running',
	image: stopped.image,
	currentRevision: 7,
	schedulable: true,
	placementFailures: [],
	...overrides
});

type Route = (request: Request, body: Record<string, unknown>) => Response;

/** A manager that answers previews and submissions through the given handlers. */
function fakeManager(handlers: { preview?: Route; apply?: Route }) {
	const calls: { dryRun: boolean; body: Record<string, unknown> }[] = [];
	const fetch = vi.fn(async (request: Request) => {
		const body = (await request.json()) as Record<string, unknown>;
		const dryRun = new URL(request.url).searchParams.get('dryRun') === 'true';
		calls.push({ dryRun, body });
		const handler = dryRun ? handlers.preview : handlers.apply;
		return handler?.(request, body) ?? Response.json(plan());
	});
	const api = createApiClient({
		fetch: fetch as typeof globalThis.fetch,
		baseUrl: 'http://hub.test/api/v1'
	});
	return { api, calls };
}

const failure = {
	group: 'device',
	nodesEvaluated: 3,
	nodesFiltered: 3,
	nodesExhausted: 0,
	constraints: { '${attr.cpu.arch}': 3 },
	resources: {}
};

const error = (status: number, code: string, details?: unknown) =>
	Response.json({ error: code, code, details }, { status });

describe('LifecycleDialog', () => {
	it('starts a device after a confirmation, without asking Nomad for a plan', async () => {
		const { api, calls } = fakeManager({ apply: () => Response.json({ nodeId, revision: 8 }) });
		await render(LifecycleHarness, { api, action: 'start', deployment: stopped });
		await expect
			.element(page.getByText('Nomad starts the driver on an eligible client.'))
			.toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Start', exact: true }));
		await expect.element(page.getByTestId('dialog-state')).toHaveTextContent('closed');
		expect(calls).toEqual([{ dryRun: false, body: { revision: 7 } }]);
	});

	it('starts a migrated device only after the original driver is confirmed stopped', async () => {
		const onApplied = vi.fn();
		const { api, calls } = fakeManager({
			apply: () => Response.json({ nodeId, revision: 8 })
		});
		await render(LifecycleHarness, {
			api,
			action: 'start',
			deployment: { ...stopped, requiresOriginalStopped: true },
			onApplied
		});
		const start = page.getByRole('button', { name: 'Start', exact: true });
		await expect.element(start).toBeDisabled();
		await userEvent.click(
			page.getByLabelText('The original external driver for this device is stopped')
		);
		await expect.element(start).toBeEnabled();
		await userEvent.click(start);
		await expect.element(page.getByTestId('dialog-state')).toHaveTextContent('closed');
		expect(calls.at(-1)).toEqual({
			dryRun: false,
			body: { revision: 7, originalStopped: true }
		});
		expect(onApplied).toHaveBeenCalledWith({
			action: 'start',
			version: '1.4.0',
			submission: { nodeId, revision: 8 }
		});
	});

	it('does not offer to apply a plan Nomad cannot place, and says why', async () => {
		const { api } = fakeManager({
			preview: () => Response.json(plan({ schedulable: false, placementFailures: [failure] }))
		});
		await render(LifecycleHarness, {
			api,
			action: 'rollback',
			deployment: { ...stopped, requested: 'running', previousVersion: '1.3.0' }
		});
		await expect.element(page.getByText('Nomad cannot place the driver')).toBeVisible();
		await expect.element(page.getByText('${attr.cpu.arch}')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Roll back to 1.3.0' })).toBeDisabled();
	});

	it('says why Nomad refused to place a start', async () => {
		const { api } = fakeManager({
			apply: () => error(409, 'placement_failed', { placementFailures: [failure] })
		});
		await render(LifecycleHarness, { api, action: 'start', deployment: stopped });
		await userEvent.click(page.getByRole('button', { name: 'Start', exact: true }));
		await expect.element(page.getByText('${attr.cpu.arch}')).toBeVisible();
		await expect.element(page.getByTestId('dialog-state')).toHaveTextContent('open');
	});

	it('applies again against the current state after someone else changed the deployment', async () => {
		let conflicted = false;
		const { api, calls } = fakeManager({
			apply: () => {
				if (conflicted) return Response.json({ nodeId, revision: 10 });
				conflicted = true;
				return error(409, 'revision_conflict', { currentRevision: 9 });
			}
		});
		await render(LifecycleHarness, {
			api,
			action: 'start',
			deployment: stopped,
			reloaded: { ...stopped, revision: 9 }
		});
		const start = page.getByRole('button', { name: 'Start', exact: true });
		await userEvent.click(start);
		// A warning, announced politely rather than as an alert.
		await expect.element(page.getByText(/changed after you opened/)).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Review current state' }));
		await userEvent.click(start);
		await expect.element(page.getByTestId('dialog-state')).toHaveTextContent('closed');
		expect(calls.map((call) => [call.dryRun, call.body.revision])).toEqual([
			[false, 7],
			[false, 9]
		]);
	});

	it('asks to check the state instead of retrying when the outcome is unknown', async () => {
		const { api, calls } = fakeManager({ apply: () => error(502, 'upstream_error') });
		await render(LifecycleHarness, { api, action: 'start', deployment: stopped });
		await userEvent.click(page.getByRole('button', { name: 'Start', exact: true }));
		await expect.element(page.getByText(/may have been applied/)).toBeVisible();
		expect(page.getByRole('button', { name: 'Start', exact: true }).elements()).toHaveLength(0);
		await userEvent.click(page.getByRole('button', { name: 'Close and reload' }));
		await expect.element(page.getByTestId('dialog-state')).toHaveTextContent('closed');
		expect(calls).toHaveLength(1);
	});

	it('lets the operator choose the version before planning an update', async () => {
		const { api, calls } = fakeManager({
			preview: () => Response.json(plan({ image: `images.test/driverhub/k@${digest('b')}` }))
		});
		await render(LifecycleHarness, {
			api,
			action: 'update',
			deployment: { ...stopped, requested: 'running' },
			targets: [
				{ version: '1.5.0', label: '1.5.0', origin: 'maintainer', newer: true, older: false },
				{
					version: '0.0.0-local.5a02ad22-355d-47fb-bcee-45731be2e9f5',
					label: '0.0.4-dev (build 5a02ad22)',
					origin: 'customer',
					newer: false,
					older: false
				}
			]
		});
		await expect.element(page.getByLabelText(/1\.5\.0/)).toBeChecked();
		await userEvent.click(page.getByLabelText(/0\.0\.4-dev \(build 5a02ad22\)/));
		await userEvent.click(page.getByRole('button', { name: 'Preview update' }));
		await expect.element(page.getByRole('button', { name: /Update to/ })).toBeEnabled();
		expect(calls).toEqual([
			{
				dryRun: true,
				body: { revision: 7, version: '0.0.0-local.5a02ad22-355d-47fb-bcee-45731be2e9f5' }
			}
		]);
	});
});
