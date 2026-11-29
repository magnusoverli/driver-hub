import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { PageLoad } from './$types';

// The catalog is now Drivers.
export const load: PageLoad = ({ params }) => {
	redirect(308, resolve('/(app)/drivers/[driverId]/[version]', params));
};
