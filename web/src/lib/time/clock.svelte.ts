import { createSubscriber } from 'svelte/reactivity';

const TICK_MS = 15_000;

/**
 * A shared clock for relative times such as "5 min ago" and uptimes. It ticks slowly, so pages
 * that show many rows do not re-render every second. Reading `now` in a template or effect
 * subscribes to the ticks; the timer runs only while something is subscribed.
 */
class Clock {
	#now = Date.now();
	#subscribe = createSubscriber((update) => {
		const timer = setInterval(() => {
			this.#now = Date.now();
			update();
		}, TICK_MS);
		return () => clearInterval(timer);
	});

	get now(): number {
		this.#subscribe();
		// After a quiet spell without subscribers, start from the current time, not a stale one.
		// A plain field, so reading the clock never writes reactive state.
		if (Date.now() - this.#now >= TICK_MS) this.#now = Date.now();
		return this.#now;
	}
}

export const clock = new Clock();
