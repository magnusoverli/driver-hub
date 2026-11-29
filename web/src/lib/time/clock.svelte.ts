/**
 * A shared clock for relative times such as "5 min ago" and uptimes. It ticks slowly, so pages
 * that show many rows do not re-render every second.
 */
class Clock {
	#now = $state(Date.now());
	#subscribers = 0;
	#timer: ReturnType<typeof setInterval> | undefined;

	get now(): number {
		if ($effect.tracking()) {
			$effect(() => {
				if (this.#subscribers++ === 0) {
					this.#now = Date.now();
					this.#timer = setInterval(() => (this.#now = Date.now()), 15_000);
				}
				return () => {
					if (--this.#subscribers === 0) clearInterval(this.#timer);
				};
			});
		}
		return this.#now;
	}
}

export const clock = new Clock();
