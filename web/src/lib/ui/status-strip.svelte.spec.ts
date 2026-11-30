import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import StatusStrip, { type StatusCell } from './StatusStrip.svelte';

it('hides a standalone fresh check but preserves older observations and supporting details', async () => {
	const now = Date.now();
	const fresh: StatusCell = {
		id: 'inventory',
		label: 'VideoIPath status',
		state: 'Integrated',
		tone: 'neutral',
		at: new Date(now).toISOString()
	};
	const { container } = await render(StatusStrip, {
		cells: [
			fresh,
			{ ...fresh, id: 'control', at: new Date(now - 300_000).toISOString() },
			{ ...fresh, id: 'connection', sub: 'Last device exchange: 10:24' }
		]
	});
	expect(container.querySelector('[data-condition="inventory"] time')).toBeNull();
	expect(container.querySelector('[data-condition="control"] time')?.textContent).toContain(
		'checked 5 min'
	);
	expect(container.querySelector('[data-condition="connection"]')?.textContent).toContain(
		'Last device exchange: 10:24'
	);
});
