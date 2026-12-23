import * as yaml from 'js-yaml';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
	applyPostBuild,
	writeFluxKustomization
} from '../lib/server/flux/use-cases/kustomize-source.js';

let directory = '';

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), 'gyre-kustomize-test-'));
});

afterEach(() => rm(directory, { recursive: true, force: true }));

async function generate(spec: Record<string, unknown>) {
	await writeFluxKustomization(directory, spec);
	return yaml.load(await readFile(join(directory, 'kustomization.yaml'), 'utf8'));
}

describe('writeFluxKustomization', () => {
	test('lists the manifests of a folder without a kustomization', async () => {
		await mkdir(join(directory, 'nested', 'base'), { recursive: true });
		await writeFile(join(directory, 'app.yaml'), 'kind: ConfigMap');
		await writeFile(join(directory, 'README.md'), '# Not a manifest');
		await writeFile(join(directory, 'nested', 'extra.yml'), 'kind: ConfigMap');
		await writeFile(join(directory, 'nested', 'base', 'kustomization.yaml'), 'resources: []');
		await writeFile(join(directory, 'nested', 'base', 'only-through-base.yaml'), 'kind: ConfigMap');

		expect(await generate({})).toMatchObject({
			resources: ['app.yaml', 'nested/base', 'nested/extra.yml']
		});
	});

	test('adds the overrides of the Flux Kustomization to an existing one', async () => {
		await writeFile(
			join(directory, 'kustomization.yaml'),
			yaml.dump({
				resources: ['app.yaml'],
				patches: [{ path: 'own.yaml' }],
				images: [{ name: 'app', newName: 'registry/app', digest: 'sha256:old' }]
			})
		);
		expect(
			await generate({
				targetNamespace: 'apps',
				patches: [{ patch: 'from: flux' }],
				images: [{ name: 'app', newTag: 'v2' }],
				components: ['missing'],
				ignoreMissingComponents: true
			})
		).toEqual({
			resources: ['app.yaml'],
			namespace: 'apps',
			patches: [{ path: 'own.yaml' }, { patch: 'from: flux' }],
			images: [{ name: 'app', newName: 'registry/app', newTag: 'v2' }]
		});
	});
});

describe('applyPostBuild', () => {
	const output = `kind: ConfigMap
metadata:
  name: app
data:
  set: \${CLUSTER}
  fallback: \${REGION:=eu}
  unset: "[\${NOPE}]"
  escaped: $\${CLUSTER}
---
kind: ConfigMap
metadata:
  name: untouched
  annotations:
    kustomize.toolkit.fluxcd.io/substitute: disabled
data:
  set: \${CLUSTER}
`;

	test('substitutes variables and adds common metadata', () => {
		const [app, untouched] = applyPostBuild(output, {
			postBuild: { substitute: { CLUSTER: 'prod' } },
			commonMetadata: { labels: { team: 'web' } }
		});
		expect(app).toMatchObject({
			metadata: { name: 'app', labels: { team: 'web' } },
			data: { set: 'prod', fallback: 'eu', unset: '[]', escaped: '${CLUSTER}' }
		});
		expect(untouched).toMatchObject({ data: { set: '${CLUSTER}' } });
	});

	test('refuses what it cannot reproduce instead of showing false drift', () => {
		const build =
			(postBuild: object, text = output) =>
			() =>
				applyPostBuild(text, { postBuild });
		expect(build({ substituteFrom: [{ kind: 'Secret', name: 'vars' }] })).toThrow();
		expect(build({ substitute: { A: 'b' } }, 'data:\n  x: ${A^^}')).toThrow();
	});
});
