import { getLocale } from '#lib/paraglide/runtime.js';

/** A date and time to the second in the active locale, for observations and events. */
export function formatTimestamp(iso: string, locale = getLocale()): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(date);
}

/** A duration such as "45 s", "3 min 20 s" or "1 h 5 min", in the active locale. */
export function formatDuration(milliseconds: number, locale = getLocale()): string {
	const unit = (value: number, name: 'hour' | 'minute' | 'second') =>
		new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'narrow' }).format(
			value
		);
	const seconds = Math.floor(milliseconds / 1000);
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	if (hours)
		return minutes ? `${unit(hours, 'hour')} ${unit(minutes, 'minute')}` : unit(hours, 'hour');
	if (minutes) {
		const rest = seconds % 60;
		return rest ? `${unit(minutes, 'minute')} ${unit(rest, 'second')}` : unit(minutes, 'minute');
	}
	return unit(seconds, 'second');
}

/** The same window used for the relative "now" label, also used to hide redundant fresh checks. */
export function isJustNow(iso: string, now: number): boolean {
	return Math.abs(Math.round((Date.parse(iso) - now) / 1000)) < 45;
}

/** How long ago a moment was, such as "5 min ago" or "2 days ago", in the active locale. */
export function formatRelative(iso: string, now = Date.now(), locale = getLocale()): string {
	const time = Date.parse(iso);
	if (Number.isNaN(time)) return iso;
	const seconds = Math.round((time - now) / 1000);
	const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
	const abs = Math.abs(seconds);
	if (isJustNow(iso, now)) return format.format(0, 'second');
	if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
	if (abs < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
	return format.format(Math.round(seconds / 86_400), 'day');
}

/** A compact duration for uptime columns: "45 s", "12 min", "3 h", "4 d". */
export function formatAge(iso: string, now = Date.now(), locale = getLocale()): string {
	const time = Date.parse(iso);
	if (Number.isNaN(time)) return iso;
	const seconds = Math.max(0, Math.floor((now - time) / 1000));
	const unit = (value: number, name: 'day' | 'hour' | 'minute' | 'second') =>
		new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'narrow' }).format(
			value
		);
	if (seconds < 60) return unit(seconds, 'second');
	if (seconds < 3600) return unit(Math.floor(seconds / 60), 'minute');
	if (seconds < 86_400) return unit(Math.floor(seconds / 3600), 'hour');
	return unit(Math.floor(seconds / 86_400), 'day');
}
