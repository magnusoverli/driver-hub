import type { LucideIcon } from '@lucide/svelte';
import Activity from '@lucide/svelte/icons/activity';
import Info from '@lucide/svelte/icons/info';
import KeyRound from '@lucide/svelte/icons/key-round';
import Layers from '@lucide/svelte/icons/layers';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Link2 from '@lucide/svelte/icons/link-2';
import Package from '@lucide/svelte/icons/package';
import Server from '@lucide/svelte/icons/server';
import Settings from '@lucide/svelte/icons/settings';
import Users from '@lucide/svelte/icons/users';
import type { RouteId } from '$app/types';
import { m } from '#lib/paraglide/messages.js';
import type { Role } from '#lib/session/auth-service.js';

/**
 * Where an item is listed in the side navigation: the resources operators manage, the systems
 * Hub runs on, then administration of Hub itself.
 */
export type NavSection = 'main' | 'environment' | 'admin';

export const NAV_SECTIONS: readonly { id: NavSection; label?: () => string }[] = [
	{ id: 'main' },
	{ id: 'environment', label: m.nav_section_environment },
	{ id: 'admin', label: m.nav_section_admin }
];

/** Routes that can be linked without parameters, such as every top-level section. */
export type StaticRouteId = Exclude<RouteId, `${string}[${string}`>;

export interface NavItem {
	id: string;
	/** A SvelteKit route ID, so links are checked against the routes that exist. */
	route: StaticRouteId;
	label: () => string;
	icon: LucideIcon;
	section: NavSection;
	/** Routes whose API requires the admin role are hidden from viewers. */
	adminOnly?: boolean;
	/** Extra words the command palette matches on. */
	keywords?: string[];
}

const HOME: StaticRouteId = '/(app)';

export const NAVIGATION: readonly NavItem[] = [
	{
		id: 'dashboard',
		route: HOME,
		label: m.nav_dashboard,
		icon: LayoutDashboard,
		section: 'main',
		keywords: ['home', 'overview', 'status', 'health', 'site']
	},
	{
		id: 'devices',
		route: '/(app)/devices',
		label: m.nav_devices,
		icon: Layers,
		section: 'main',
		keywords: ['deployments', 'jobs', 'updates']
	},
	{
		id: 'drivers',
		route: '/(app)/drivers',
		label: m.nav_drivers,
		icon: Package,
		section: 'main',
		keywords: ['catalog', 'releases', 'versions', 'download', 'builds', 'import']
	},
	{
		id: 'activity',
		route: '/(app)/activity',
		label: m.nav_activity,
		icon: Activity,
		section: 'main',
		keywords: ['operations', 'events', 'audit', 'changes', 'downloads', 'builds', 'history']
	},
	{
		id: 'nomad',
		route: '/(app)/environment/nomad',
		label: m.nav_nomad,
		icon: Server,
		section: 'environment',
		keywords: ['cluster', 'scheduler', 'clients', 'image distribution', 'connection']
	},
	{
		id: 'videoipath',
		route: '/(app)/environment/videoipath',
		label: m.nav_videoipath,
		icon: Link2,
		section: 'environment',
		keywords: ['tokens', 'target', 'inventory', 'reader', 'connection']
	},
	{
		id: 'users',
		route: '/(app)/settings/users',
		label: m.nav_users,
		icon: Users,
		section: 'admin',
		adminOnly: true,
		keywords: ['accounts', 'operators']
	},
	{
		id: 'api-tokens',
		route: '/(app)/settings/api-tokens',
		label: m.nav_api_tokens,
		icon: KeyRound,
		section: 'admin',
		adminOnly: true,
		keywords: ['scripts', 'automation', 'bearer']
	},
	{
		id: 'settings',
		route: '/(app)/settings/advanced',
		label: m.nav_settings,
		icon: Settings,
		section: 'admin',
		adminOnly: true,
		keywords: ['advanced', 'manager', 'source builds', 'timings', 'environment', 'jobs']
	},
	{
		id: 'about',
		route: '/(app)/about',
		label: m.nav_about,
		icon: Info,
		section: 'admin',
		keywords: ['release', 'version', 'build', 'updates', 'documentation']
	}
];

/** The side navigation's sections, each with the items the operator may open. */
export function sidebarSections(items: readonly NavItem[]) {
	return NAV_SECTIONS.map((section) => ({
		...section,
		items: items.filter((item) => item.section === section.id)
	})).filter((section) => section.items.length > 0);
}

export function visibleNavigation(
	role: Role | undefined,
	items: readonly NavItem[] = NAVIGATION
): NavItem[] {
	return items.filter((item) => !item.adminOnly || role === 'admin');
}

/** The home page matches only itself; other items also match their sub-routes. */
export function isActive(item: Pick<NavItem, 'route'>, routeId: string | null): boolean {
	if (!routeId) return false;
	if (item.route === HOME) return routeId === item.route;
	return routeId === item.route || routeId.startsWith(`${item.route}/`);
}

/** The navigation item a route belongs to, used for admin-only route guards. */
export function navItemFor(
	routeId: string | null,
	items: readonly NavItem[] = NAVIGATION
): NavItem | undefined {
	return items.find((item) => item.route !== HOME && isActive(item, routeId));
}
