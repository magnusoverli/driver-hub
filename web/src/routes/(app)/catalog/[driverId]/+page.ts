import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import type { PageLoad } from './$types';

// The catalog is now Drivers.
export const load: PageLoad = ({ params, url }) => {
	redirect(308, `${resolve('/(app)/drivers/[driverId]', params)}${url.search}`);
};
