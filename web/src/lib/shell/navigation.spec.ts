import { describe, expect, it } from 'vitest';
import {
	isActive,
	NAVIGATION,
	navItemFor,
	sidebarSections,
	visibleNavigation
} from './navigation.js';

const layout = (role: 'admin' | 'viewer') =>
	sidebarSections(visibleNavigation(role)).map((section) => [
		section.id,
		section.items.map((item) => item.id)
	]);

describe('navigation', () => {
	it('lists the resources, then the environment and administration for administrators', () => {
		expect(layout('admin')).toEqual([
			['main', ['dashboard', 'devices', 'drivers', 'activity']],
			['environment', ['nomad', 'videoipath']],
			['admin', ['users', 'api-tokens', 'settings', 'about']]
		]);
	});

	it('shows viewers the environment, and of administration only About', () => {
		expect(layout('viewer')).toEqual([
			['main', ['dashboard', 'devices', 'drivers', 'activity']],
			['environment', ['nomad', 'videoipath']],
			['admin', ['about']]
		]);
		expect(visibleNavigation(undefined).some((item) => item.adminOnly)).toBe(false);
	});

	it('marks home active only on itself, others also on sub-routes', () => {
		const home = { route: '/(app)' } as const;
		const drivers = { route: '/(app)/drivers' } as const;
		expect(isActive(home, '/(app)')).toBe(true);
		expect(isActive(home, '/(app)/drivers')).toBe(false);
		expect(isActive(drivers, '/(app)/drivers')).toBe(true);
		expect(isActive(drivers, '/(app)/drivers/[driverId]')).toBe(true);
		expect(isActive(drivers, '/(app)/drivers-archive')).toBe(false);
		expect(isActive(drivers, null)).toBe(false);
	});

	it('finds the item that guards a route', () => {
		expect(navItemFor('/(app)/settings/users')?.adminOnly).toBe(true);
		expect(navItemFor('/(app)/environment/nomad')?.adminOnly).toBeUndefined();
		expect(navItemFor('/(app)/drivers')?.adminOnly).toBeUndefined();
		expect(navItemFor('/(app)/devices/[nodeId]')?.id).toBe('devices');
		expect(navItemFor('/(app)')).toBeUndefined();
		expect(navItemFor('/login')).toBeUndefined();
	});

	it('gives every item a distinct id', () => {
		expect(new Set(NAVIGATION.map((item) => item.id)).size).toBe(NAVIGATION.length);
	});
});
