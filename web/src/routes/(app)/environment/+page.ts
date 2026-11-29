import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { PageLoad } from './$types';

// Environment has no page of its own; its health is on the dashboard.
export const load: PageLoad = () => {
	redirect(308, resolve('/(app)'));
};
