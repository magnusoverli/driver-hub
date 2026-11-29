import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { PageLoad } from './$types';

// The Nomad connection moved from Settings to Environment.
export const load: PageLoad = () => {
	redirect(308, resolve('/(app)/environment/nomad'));
};
