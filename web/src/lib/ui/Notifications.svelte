<script lang="ts">
	import { Toaster } from 'svelte-sonner';
	import { m } from '#lib/paraglide/messages.js';
</script>

<Toaster
	class="hub-toasts"
	position="bottom-right"
	duration={5000}
	offset="var(--space-5)"
	mobileOffset="var(--space-3)"
	gap={8}
	expand
	closeButton
	pauseWhenPageIsHidden
	swipeDirections={['right']}
	containerAriaLabel={m.notifications_label()}
	closeButtonAriaLabel={m.notifications_dismiss()}
/>

<style>
	:global(.hub-toasts[data-sonner-toaster][data-sonner-theme]) {
		font-family: var(--font-sans);
		--normal-bg: var(--surface-raised);
		--normal-border: var(--border-strong);
		--normal-text: var(--text);
		--gray2: var(--hover);
		--gray5: var(--border-strong);
		--border-radius: var(--radius-md);
	}
	:global(.hub-toasts [data-sonner-toast][data-styled='true']) {
		box-shadow: var(--elevated);
		padding: var(--space-3) var(--space-4);
		gap: var(--space-3);
		font-size: var(--text-md);
	}
	:global(.hub-toasts [data-sonner-toast][data-styled='true'] [data-description]) {
		color: var(--text-2);
	}
	:global(.hub-toasts [data-icon]) {
		color: var(--accent-text);
	}
	:global(.hub-toasts [data-type='success'] [data-icon]) {
		color: var(--ok);
	}
	:global(.hub-toasts [data-type='warning'] [data-icon]) {
		color: var(--warn);
	}
	:global(.hub-toasts [data-type='error'] [data-icon]) {
		color: var(--fail);
	}
	:global(.hub-toasts [data-styled='true'] [data-close-button]) {
		position: static;
		transform: none;
		order: 1;
		flex: none;
		width: 1.5rem;
		height: 1.5rem;
		background: var(--surface);
		border-color: var(--border);
		color: var(--text-2);
	}
	/* Keep Sonner's vertical stack offsets, but enter and leave through the right edge. */
	@media (prefers-reduced-motion: no-preference) {
		:global(.hub-toasts [data-sonner-toast][data-mounted='true'][data-removed='false']) {
			animation: hub-toast-in var(--duration) var(--ease);
		}
		:global(.hub-toasts [data-sonner-toast][data-removed='true'][data-swipe-out='false']) {
			transform: translate(calc(100% + 2rem), calc(-1 * var(--offset, 0px)));
		}
	}
	@keyframes -global-hub-toast-in {
		from {
			translate: calc(100% + 2rem) 0;
			opacity: 0;
		}
	}
</style>
