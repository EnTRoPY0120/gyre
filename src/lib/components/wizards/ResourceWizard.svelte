<script lang="ts">
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import WizardContent from '#lib/components/wizards/WizardContent.svelte';
	import WizardHeader from '#lib/components/wizards/WizardHeader.svelte';
	import WizardPreview from '#lib/components/wizards/WizardPreview.svelte';
	import type { ResourceTemplate, TemplateField } from '#lib/templates/index.js';
	import { logger } from '#lib/utils/logger.js';
	import { getInexactIntegerError, toComparableJson } from '#lib/utils/exact-integers.js';
	import { MANIFEST_YAML_OPTIONS, TEXT_YAML_OPTIONS } from '#lib/utils/manifest-yaml.js';
	import { parse, parseDocument } from 'yaml';
	import { getCsrfToken } from '#lib/utils/csrf.js';
	import { validateWizardField } from './field-validation';
	import { validateHelmReleaseResourceValues as validateWizardHelmReleaseResourceValues } from './helm-release-validation';
	import { createResourceFromWizard, getWizardResourceRedirect } from './resource-submit';
	import {
		buildWizardFormValues,
		coerceWizardFieldValue,
		isInsideYamlField,
		mergeWizardFormValues,
		toManifestValue,
		withInnerFieldValues
	} from './wizard-values';
import {
		deleteWizardYamlPath,
		getWizardYamlError,
		removeEmptyWizardFieldValue,
		replaceYamlAliases,
		setWizardYamlValue
	} from './wizard-yaml';
import { getReferenceNamespaceUpdate } from './reference-namespace';

	let {
		template,
		clusterId,
		defaultNamespace = 'flux-system'
	}: {
		template: ResourceTemplate;
		/** The cluster that the header shows. */
		clusterId: string;
		defaultNamespace?: string;
	} = $props();

	// A form that is filled in stays with its cluster: a new selection only counts after a click, because
	// the form can refer to resources that the other cluster does not have.
	let filledInFor = $state<string | null>(null);
	const formClusterId = $derived(filledInFor ?? clusterId);

	let mode = $state<'wizard' | 'yaml'>('wizard');
	let isSubmitting = $state(false);
	let error = $state<string | null>(null);
	let success = $state(false);
	let copySuccess = $state(false);
	let validationErrors = $state<Record<string, string>>({});
	let yamlError = $state<string | null>(null);
	/** Why the YAML does not have what is in the form. */
	let writeError = $state<string | null>(null);

	// Track which sections are expanded
	let expandedSections = $state<Record<string, boolean>>({});

	// Initialize expanded sections from template
	$effect(() => {
		if (template.sections) {
			const initial: Record<string, boolean> = {};
			template.sections.forEach((section) => {
				initial[section.id] = section.defaultExpanded ?? true;
			});
			expandedSections = initial;
		}
	});

	let redirectTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(redirectTimer));

	// Current YAML - starts with template YAML and can be edited
	let currentYaml = $state('');

	// Form values derived from parsing the current YAML
	let formValues = $state<Record<string, unknown>>({});
	let hasInitializedFormValues = $state(false);

	// Update currentYaml when template changes
	$effect(() => {
		currentYaml = template.yaml;
		yamlError = null;
		hasInitializedFormValues = false;
	});

	// Validate YAML in real-time when in YAML mode
	$effect(() => {
		if (mode === 'yaml' && currentYaml) {
			writeError = null;
			try {
				parse(currentYaml, MANIFEST_YAML_OPTIONS);
				yamlError = null;
			} catch (err) {
				yamlError = getWizardYamlError(err);
			}
		}
	});

	// Initialize form values from initial YAML and defaults
	$effect(() => {
		try {
			const parsed = parse(template.yaml, MANIFEST_YAML_OPTIONS) as Record<string, unknown> & {
				metadata?: { namespace?: string; name?: string };
			};
			formValues = buildWizardFormValues(template, parsed, defaultNamespace);
			hasInitializedFormValues = true;
		} catch (err) {
			logger.error(err, 'Failed to parse initial YAML');
			formValues = {};
			yamlError = 'Failed to parse template YAML';
			hasInitializedFormValues = true;
		}
	});

	$effect(() => {
		if (mode !== 'wizard' || !currentYaml || !hasInitializedFormValues) return;

		toComparableJson(formValues);
		updateYamlFromForm();
	});

	// Synchronize YAML when form values change (Wizard -> YAML)
	function writeFormToYaml() {
		const source = currentYaml || template.yaml;
		const doc = parseDocument(source, MANIFEST_YAML_OPTIONS);
		if (doc.errors.length > 0) throw doc.errors[0];

		const before = toComparableJson(doc.toJS());
		replaceYamlAliases(doc);
		template.fields.forEach((field) => applyFieldToYaml(doc, field));
		currentYaml = toComparableJson(doc.toJS()) === before ? source : doc.toString();
	}

	/** Returns false, and shows why, when the YAML cannot take what is in the form. */
	function updateYamlFromForm(): boolean {
		try {
			writeFormToYaml();
			writeError = null;
			return true;
		} catch (err) {
			logger.error(err, 'Failed to update YAML from form');
			writeError = `The form could not be written as YAML: ${(err as Error).message}`;
			return false;
		}
	}

	function applyFieldToYaml(doc: ReturnType<typeof parseDocument>, field: TemplateField) {
		// A field inside another field's YAML is written with that one.
		if (field.virtual || isInsideYamlField(field, template.fields)) return;
		if (removeHiddenField(doc, field)) return;

		let value: unknown;
		try {
			value = toManifestValue(field, coerceFieldValue(field, formValues[field.name]));
		} catch (err) {
			throw new Error(validateField(field) ?? (err as Error).message, { cause: err });
		}
		if (field.format) value = withInnerFieldValues(field, template.fields, value, formValues);
		if (removeEmptyFieldValue(doc, field, value)) return;

		setWizardYamlValue(doc, field.path.split('.'), value);
	}

	function removeHiddenField(doc: ReturnType<typeof parseDocument>, field: TemplateField): boolean {
		if (shouldShowField(field)) return false;

		const visibleFieldWithSamePath = template.fields.some(
			(candidate) =>
				candidate !== field &&
				!candidate.virtual &&
				candidate.path === field.path &&
				shouldShowField(candidate)
		);
		if (!visibleFieldWithSamePath) deleteWizardYamlPath(doc, field.path.split('.'));
		return true;
	}

	function removeEmptyFieldValue(
		doc: ReturnType<typeof parseDocument>,
		field: TemplateField,
		value: unknown
	): boolean {
			return removeEmptyWizardFieldValue(doc, field, value);
	}

	// Synchronize form values when YAML changes (YAML -> Wizard)
	function updateFormFromYaml(): boolean {
		try {
			const parsed = parse(currentYaml, MANIFEST_YAML_OPTIONS) as Record<string, unknown>;
			yamlError = null;
			// A map of text, such as labels, keeps values like `yes` and `0644` as they were typed.
			// All keys are text here, so keys such as 1 and "1" are the same.
			const textSource = parse(currentYaml, {
				...TEXT_YAML_OPTIONS,
				uniqueKeys: false
			}) as Record<string, unknown>;
			formValues = mergeWizardFormValues(template, parsed, formValues, textSource);
			return true;
		} catch (err) {
			yamlError = getWizardYamlError(err);
			return false;
		}
	}

	function coerceFieldValue(field: TemplateField, value: unknown): unknown {
		return coerceWizardFieldValue(field, value);
	}

	function ensureTemplateField(field: TemplateField): TemplateField {
		const existingField = template.fields.find((candidate) => candidate.name === field.name);
		if (existingField) {
			return existingField;
		}

		template.fields = [...template.fields, field];
		return field;
	}

	function commitFieldValue(field: TemplateField) {
		const nextValue = coerceFieldValue(field, formValues[field.name]);
		formValues[field.name] = nextValue;
		handleFieldChange(field);
	}

	function setFieldValue(field: TemplateField, value: unknown) {
		formValues[field.name] =
			field.type === 'number' && typeof value === 'string' ? value : coerceFieldValue(field, value);
		handleFieldChange(field);
	}

	function setFieldValueByName(fieldName: string, value: unknown) {
		const targetField = template.fields.find((candidate) => candidate.name === fieldName);

		if (targetField) {
			setFieldValue(targetField, value);
			return;
		}

		logger.warn(
			`ResourceWizard: template field "${fieldName}" is missing from template.fields; using fallback validation flow`
		);
		const fallbackField = ensureTemplateField({
			name: fieldName,
			label: fieldName,
			path: fieldName,
			type: 'string'
		});
		setFieldValue(fallbackField, value);
	}

	function getSubmitValidationError(): string | null {
		if (yamlError) return yamlError;
		if (mode === 'wizard' && !validateForm()) {
			return 'Please fix validation errors before submitting';
		}
		return null;
	}

	function prepareWizardSubmission(): void {
		if (mode !== 'wizard') return;

		template.fields.forEach((field) => {
			if (field.type === 'number') commitFieldValue(field);
		});
		// Let a failure stop the submission rather than creating the last manifest that worked.
		writeFormToYaml();
	}

	async function createSubmittedResource(): Promise<Awaited<ReturnType<typeof createResourceFromWizard>>> {
		prepareWizardSubmission();
		const parsed = parse(currentYaml, MANIFEST_YAML_OPTIONS) as Record<string, unknown> & {
			metadata?: { namespace?: string; name?: string };
		};
		const inexactIntegerError = getInexactIntegerError(parsed);
		if (inexactIntegerError) throw new Error(inexactIntegerError);

		return createResourceFromWizard(formClusterId, template.plural, parsed, getCsrfToken());
	}

	function scheduleResourceRedirect(
		createdResource: Awaited<ReturnType<typeof createResourceFromWizard>>
	): void {
		redirectTimer = setTimeout(() => {
			void goto(getWizardResourceRedirect(template.plural, createdResource));
		}, 1500);
	}

	async function handleSubmit() {
		const validationError = getSubmitValidationError();
		if (validationError) {
			error = validationError;
			return;
		}

		isSubmitting = true;
		error = null;
		writeError = null;

		try {
			const createdResource = await createSubmittedResource();

			success = true;
			scheduleResourceRedirect(createdResource);
		} catch (err) {
			error = (err as Error).message;
		} finally {
			isSubmitting = false;
		}
	}

	// Validate field on change
	function handleFieldChange(field: (typeof template.fields)[0]) {
		filledInFor ??= clusterId;
		const error = validateField(field);
		if (error) {
			validationErrors[field.name] = error;
		} else {
			const rest = { ...validationErrors };
			delete rest[field.name];
			validationErrors = rest;
		}
	}

	function handleReferenceValueChange(
		field: (typeof template.fields)[0],
		nextValue: string,
		selection?: { namespace?: string }
	) {
		setFieldValue(field, nextValue);

		const namespaceUpdate = getReferenceNamespaceUpdate(field, selection, template.fields);
		if (!namespaceUpdate) return;

		if (namespaceUpdate.field) {
			setFieldValue(namespaceUpdate.field, namespaceUpdate.value);
		} else {
			setFieldValueByName(namespaceUpdate.fieldName, namespaceUpdate.value);
		}
	}

	function toggleMode(newMode: 'wizard' | 'yaml') {
		if (newMode === mode) return;
		// Stay when the other side cannot take over everything. The rest would be lost.
		if (newMode === 'wizard' && !updateFormFromYaml()) return;
		if (updateYamlFromForm()) mode = newMode;
		filledInFor ??= clusterId;
	}

	function toggleSection(sectionId: string) {
		expandedSections[sectionId] = !expandedSections[sectionId];
	}

	async function copyYaml() {
		try {
			if (mode === 'wizard' && !updateYamlFromForm()) return;
			await navigator.clipboard.writeText(currentYaml);
			copySuccess = true;
			setTimeout(() => {
				copySuccess = false;
			}, 2000);
		} catch (err) {
			logger.error(err, 'Failed to copy YAML:');
		}
	}

	// Check if a field should be visible based on its showIf condition
	function shouldShowField(field: (typeof template.fields)[0]): boolean {
		if (!field.showIf) return true;

		const dependentValue = formValues[field.showIf.field];
		const expectedValues = Array.isArray(field.showIf.value)
			? field.showIf.value
			: [field.showIf.value];

		return expectedValues.includes(String(dependentValue));
	}

	// Validate a single field
	function validateField(field: (typeof template.fields)[0]): string | null {
		return validateWizardField(field, formValues[field.name], shouldShowField(field));
	}

	// Validate all fields
	function validateForm(): boolean {
		const errors: Record<string, string> = {};

		template.fields.forEach((field) => {
			const error = validateField(field);
			if (error) {
				errors[field.name] = error;
			}
		});

		const resourceConflict = validateHelmReleaseResourceValues();
		if (resourceConflict) {
			for (const fieldName of [
				'resourceLimitsCpu',
				'resourceLimitsMemory',
				'resourceRequestsCpu',
				'resourceRequestsMemory'
			]) {
				if (formValues[fieldName]) {
					errors[fieldName] = resourceConflict;
				}
			}
		}

		validationErrors = errors;
		return Object.keys(errors).length === 0;
	}

	function validateHelmReleaseResourceValues(): string | null {
		return validateWizardHelmReleaseResourceValues(template, formValues);
	}

	// Check if form is valid (derived)
	const isFormValid = $derived.by(() => {
		if (yamlError) return false; // Invalid if YAML has syntax errors
		if (mode === 'yaml') return true; // Skip field validation in YAML mode
		return Object.keys(validationErrors).length === 0;
	});

	// Group fields by section
	const fieldsBySection = $derived.by(() => {
		if (!template.sections) {
			return { '': template.fields };
		}

		const grouped: Record<string, typeof template.fields> = {};
		template.sections.forEach((section) => {
			grouped[section.id] = template.fields.filter((f) => f.section === section.id);
		});

		// Add fields without section to default group
		const unsectioned = template.fields.filter((f) => !f.section);
		if (unsectioned.length > 0) {
			grouped[''] = unsectioned;
		}

		return grouped;
	});
</script>

<div class="flex flex-col gap-6">
	<WizardHeader {template} {mode} onToggleMode={toggleMode} />

	<!-- Content -->
	<div class="grid gap-8 lg:grid-cols-[1fr_400px]">
		<!-- Primary Content -->
		<WizardContent
			{mode}
			{template}
			{fieldsBySection}
			{expandedSections}
			{formValues}
			{validationErrors}
			{shouldShowField}
			bind:currentYaml
			{copySuccess}
			yamlError={yamlError}
			onCopy={copyYaml}
			onToggleSection={toggleSection}
			onSetFieldValue={setFieldValue}
			onReferenceValueChange={handleReferenceValueChange}
			onCommit={commitFieldValue}
		/>

		<!-- Sidebar / Preview -->
		<WizardPreview
			{template}
			{mode}
			{isSubmitting}
			{success}
			{isFormValid}
			error={writeError ?? error}
			{formClusterId}
			selectedClusterId={clusterId}
			onUseSelectedCluster={() => {
				filledInFor = clusterId;
				error = null;
			}}
			onSubmit={handleSubmit}
		/>
	</div>
</div>
