import { describe, expect, test } from 'vitest';
import { getAllResourceTypes } from '../lib/config/resources.js';
import { templates } from '../lib/templates/index.js';
import { getResourceCreateAction } from '../routes/resources/[type]/resource-create-action.js';

describe('resource list create action', () => {
	test.each(getAllResourceTypes())('links %s to its own create template', (resourceType) => {
		const action = getResourceCreateAction(resourceType, 'editor');

		expect(action).not.toBeNull();
		const templateId = action?.href.replace('/create/', '');
		expect(templates.find((template) => template.id === templateId)?.plural).toBe(resourceType);
	});

	test('labels the button with the kind', () => {
		expect(getResourceCreateAction('gitrepositories', 'admin')).toEqual({
			href: '/create/git-repository-base',
			label: 'Create GitRepository'
		});
	});

	test.each(['viewer', undefined, null])('is hidden for role %s', (role) => {
		expect(getResourceCreateAction('kustomizations', role)).toBeNull();
	});

	test('is hidden for a type without a template', () => {
		expect(getResourceCreateAction('widgets', 'admin')).toBeNull();
	});
});
