<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import Button from '#lib/ui/Button.svelte';
	import Callout from '#lib/ui/Callout.svelte';
	import SelectField from '#lib/ui/SelectField.svelte';
	import TextArea from '#lib/ui/TextArea.svelte';
	import TextField from '#lib/ui/TextField.svelte';
	import type { BuildInput } from './queries';
	import { driverIdProblem, parseDeclaration } from './validation';

	let {
		busy,
		fixedDriverId,
		submit
	}: { busy: boolean; fixedDriverId?: string; submit: (input: BuildInput) => Promise<void> } =
		$props();

	const PLATFORMS = [
		{ value: 'linux/amd64', label: 'linux/amd64' },
		{ value: 'linux/arm64', label: 'linux/arm64' }
	] as const;

	let driverId = $derived(fixedDriverId ?? '');
	let files = $state<FileList>();
	let readError = $state(false);
	let reading = $state(false);
	let platform = $state<(typeof PLATFORMS)[number]['value']>('linux/amd64');
	let declaration = $state('');
	let attempted = $state(false);

	const driverError = $derived(attempted ? driverIdProblem(driverId) : null);
	const declarationError = $derived(attempted ? parseDeclaration(declaration).problem : null);

	function build(event: SubmitEvent) {
		event.preventDefault();
		attempted = true;
		const file = files?.[0];
		const parsed = parseDeclaration(declaration);
		if (
			driverIdProblem(driverId) ||
			!file ||
			file.size === 0 ||
			file.size > 9 * 1024 * 1024 ||
			reading ||
			parsed.problem
		) {
			return;
		}
		reading = true;
		const reader = new FileReader();
		reader.onerror = () => {
			readError = true;
			reading = false;
		};
		reader.onload = async () => {
			try {
				if (typeof reader.result !== 'string') {
					readError = true;
					return;
				}
				await submit({
					driverId: driverId.trim(),
					sourceZip: reader.result.split(',')[1],
					platform,
					...(parsed.declaration && { configuration: parsed.declaration })
				});
			} finally {
				reading = false;
			}
		};
		readError = false;
		reader.readAsDataURL(file);
	}
</script>

<form class="form" onsubmit={build} novalidate>
	<Callout tone="warn" title={m.catalog_build_trust_title()}>
		{m.catalog_build_trust_body()}
	</Callout>
	<div class="pair">
		<TextField
			label={m.catalog_driver()}
			bind:value={driverId}
			readonly={fixedDriverId !== undefined}
			placeholder="exampleco-meter"
			autocomplete="off"
			spellcheck={false}
			error={driverError}
		/>
		<SelectField label={m.catalog_platform()} options={[...PLATFORMS]} bind:value={platform} />
	</div>
	<label>
		{m.catalog_source_zip()}
		<input type="file" accept=".zip,application/zip" bind:files />
	</label>
	{#if readError || (attempted && (!files?.[0]?.size || files[0].size > 9 * 1024 * 1024))}
		<p role="alert">{m.catalog_source_zip_error()}</p>
	{/if}
	<TextArea
		label={m.catalog_declaration()}
		bind:value={declaration}
		code
		rows={5}
		spellcheck={false}
		placeholder={'{"schemaVersion": 1, "inputs": []}'}
		hint={m.catalog_declaration_hint()}
		error={declarationError}
	/>
	<div><Button type="submit" variant="primary" {busy}>{m.catalog_build_action()}</Button></div>
</form>

<style>
	.form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		max-width: 46rem;
	}

	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
		gap: var(--space-4);
	}
</style>
