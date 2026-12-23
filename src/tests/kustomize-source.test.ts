import * as yaml from 'js-yaml';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
	applyPostBuild,
	assertLocalBuild,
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

describe('assertLocalBuild', () => {
	async function check(files: Record<string, string>) {
		for (const [name, content] of Object.entries(files)) {
			await mkdir(dirname(join(directory, name)), { recursive: true });
			await writeFile(join(directory, name), content);
		}
		await assertLocalBuild(directory, join(directory, 'app'));
	}
	const generator = 'apiVersion: builtin\nkind: ConfigMapGenerator\nfiles: [a=http://host/a]\n';

	test('accepts local files, text with URLs, and remote files that other apps use', async () => {
		await check({
			'app/kustomization.yaml': yaml.dump({
				resources: ['../base', 'app.yaml'],
				configMapGenerator: [{ files: ['a=local.txt'], literals: ['url=https://host'] }],
				commonAnnotations: { docs: 'https://host' },
				patches: [{ target: { kind: 'Ingress' }, patch: 'https://host' }],
				replacements: [{ sourceValue: 'https://host', targets: [{ options: { delimiter: '/' } }] }]
			}),
			'app/app.yaml': 'kind: ConfigMap\ndata:\n  url: https://host\n',
			'app/local.txt': 'https://host "\\x41',
			'base/kustomization.yaml': 'resources: []',
			'other/kustomization.yaml': 'resources: [https://host/install.yaml]'
		});
	});

	test.each<[string, Record<string, string>]>([
		['a resource', { 'app/kustomization.yaml': 'resources: [HTTPS://host/a.yaml]' }],
		[
			'a named file',
			{ 'app/kustomization.yaml': 'configMapGenerator: [{files: [a=http://host]}]' }
		],
		[
			'a base',
			{
				'app/kustomization.yaml': 'resources: [../base]',
				'base/kustomization.yml': 'components: [http://host/a]'
			}
		],
		[
			'a generator file',
			{ 'app/kustomization.yaml': 'generators: [gen.yaml]', 'app/gen.yaml': generator }
		],
		['an inline generator', { 'app/kustomization.yaml': yaml.dump({ generators: [generator] }) }],
		['a folder outside the source', { 'app/kustomization.yaml': 'resources: [../..]' }]
	])('refuses %s that is not in the source', async (_label, files) => {
		await expect(check(files)).rejects.toMatchObject({ status: 400 });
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
