import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { PageLoad } from './$types';

// Site status is part of the dashboard; the settings pages are listed in the side navigation.
export const load: PageLoad = () => {
	redirect(308, resolve('/(app)'));
};
