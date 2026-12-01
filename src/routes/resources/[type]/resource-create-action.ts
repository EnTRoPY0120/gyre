import { templates } from '#lib/templates/index.js';

export interface ResourceCreateAction {
	href: string;
	label: string;
}

/** Link to the create wizard for a list page, for the same roles that see "Create Resource". */
export function getResourceCreateAction(
	resourceType: string,
	role: string | null | undefined
): ResourceCreateAction | null {
	if (role !== 'admin' && role !== 'editor') return null;

	const template = templates.find((candidate) => candidate.plural === resourceType);
	if (!template) return null;

	return { href: `/create/${template.id}`, label: `Create ${template.kind}` };
}
