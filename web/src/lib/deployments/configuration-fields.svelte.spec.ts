import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import ConfigurationFields from './ConfigurationFields.svelte';
import { settingsFromValues, type DeployForm, type SettingValues } from './configuration-form';

it('leaves replicas unset by default and submits the chosen count as an integer', async () => {
	const form: DeployForm = {
		inheritsSite: false,
		standby: 'nomad-cas-v2',
		fields: [
			{ name: 'replicas', type: 'integer', source: 'operator', required: false, default: 1 }
		],
		validation: { valid: true, errors: [] }
	};
	const values: SettingValues = {};
	await render(ConfigurationFields, {
		form,
		values,
		problems: new Map(),
		showProblems: false,
		variable: ''
	});
	await expect.element(page.getByRole('radio', { name: /single instance/ })).toBeChecked();
	expect(settingsFromValues(form, values)).toEqual({});
	await page.getByRole('radio', { name: /two standbys/ }).click();
	expect(settingsFromValues(form, values)).toEqual({ replicas: 3 });
});
