import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
	applyPostBuild,
	loadBuildVariables,
	prepareLocalBuild,
	writeFluxKustomization
} from '../lib/server/flux/use-cases/kustomize-source.js';
import { AliasLimitError, dumpManifest, loadManifest } from '../lib/utils/manifest-yaml.js';

let directory = '';

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), 'gyre-kustomize-test-'));
});

afterEach(() => rm(directory, { recursive: true, force: true }));

async function generate(spec: Record<string, unknown>) {
	await writeFluxKustomization(directory, spec);
	return loadManifest(await readFile(join(directory, 'kustomization.yaml'), 'utf8'));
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
			dumpManifest({
				resources: ['app.yaml'],
				patches: [{ path: 'own.yaml' }],
				images: [{ name: 'app', newName: 'registry/app', digest: 'sha256:old' }],
				namePrefix: '0X1F'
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
			namePrefix: '0X1F',
			patches: [{ path: 'own.yaml' }, { patch: 'from: flux' }],
			images: [{ name: 'app', newName: 'registry/app', newTag: 'v2' }]
		});
	});

	test('reads merge keys as Kustomize does', async () => {
		await writeFile(
			join(directory, 'kustomization.yaml'),
			`configMapGenerator:
  - &app { name: app, literals: [a=1] }
  - <<: *app
    name: worker
`
		);
		expect(await generate({})).toEqual({
			configMapGenerator: [
				{ name: 'app', literals: ['a=1'] },
				{ name: 'worker', literals: ['a=1'] }
			]
		});
	});
});

describe('prepareLocalBuild', () => {
	async function check(files: Record<string, string>) {
		for (const [name, content] of Object.entries(files)) {
			await mkdir(dirname(join(directory, name)), { recursive: true });
			await writeFile(join(directory, name), content);
		}
		await prepareLocalBuild(directory, join(directory, 'app'));
	}
	const generator = 'apiVersion: builtin\nkind: ConfigMapGenerator\nfiles: [a=http://host/a]\n';

	test('accepts local files, text with URLs, and remote files that other apps use', async () => {
		await check({
			'app/kustomization.yaml': dumpManifest({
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

	test('brings in files from outside the folder, which Flux also loads', async () => {
		await check({
			'app/kustomization.yaml': dumpManifest({
				resources: ['../common/app.yaml', '../base', 'own.yaml', '../common/a=b.yaml'],
				configMapGenerator: [{ files: ['../common/app.conf', 'x=../common/app.conf'] }],
				patches: [{ patch: '../common/app.yaml', options: { note: '../common/app.yaml' } }]
			}),
			'app/own.yaml': '',
			'base/kustomization.yaml': 'resources: []',
			'common/app.yaml': 'kind: ConfigMap',
			'common/a=b.yaml': '',
			'common/app.conf': 'a=b'
		});
		const built = await readFile(join(directory, 'app', 'kustomization.yaml'), 'utf8');
		const { resources, configMapGenerator, patches } = loadManifest(built) as Record<
			string,
			never[]
		>;
		const [{ files }] = configMapGenerator as Array<{ files: string[] }>;
		expect(resources).toEqual([
			expect.stringMatching(/^\.gyre-\w+\/app\.yaml$/),
			'../base',
			'own.yaml',
			expect.stringMatching(/^\.gyre-\w+\/a=b\.yaml$/)
		]);
		expect(files).toEqual([
			expect.stringMatching(/^\.gyre-\w+\/app\.conf$/),
			expect.stringMatching(/^x=\.gyre-\w+\/app\.conf$/)
		]);
		expect(patches).toEqual([
			{ patch: '../common/app.yaml', options: { note: '../common/app.yaml' } }
		]);
		expect(await readFile(join(directory, 'app', resources[0]), 'utf8')).toBe('kind: ConfigMap');
	});

	test('brings a file in once for all aliases, and leaves content alone', async () => {
		await check({
			'app/kustomization.yaml': `
configMapGenerator:
  - { name: a, files: &files [../common/app.conf] }
  - { name: b, files: *files }
  - { name: c, literals: *files }`,
			'common/app.conf': 'a=b'
		});
		const built = await readFile(join(directory, 'app', 'kustomization.yaml'), 'utf8');
		expect(built.match(/\S+\.conf/g)).toEqual([
			expect.stringMatching(/^\.gyre-\w+\/app\.conf$/),
			'../common/app.conf'
		]);
		const { configMapGenerator } = loadManifest(built) as Record<string, Array<{ files: unknown }>>;
		expect(configMapGenerator[1].files).toEqual(configMapGenerator[0].files);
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
		[
			'an inline generator',
			{ 'app/kustomization.yaml': dumpManifest({ generators: [generator] }) }
		],
		['a folder outside the source', { 'app/kustomization.yaml': 'resources: [../..]' }],
		['a file outside the source', { 'app/kustomization.yaml': 'resources: [../../a.yaml]' }]
	])('refuses %s that is not in the source', async (_label, files) => {
		await expect(check(files)).rejects.toMatchObject({ status: 400 });
	});

	test('refuses files that need too much memory', async () => {
		const aliases = `a: &a [${'1, '.repeat(300)}]\nuse: [${'*a, '.repeat(300)}]`;
		const files = {
			'app/kustomization.yaml': 'resources: [app.yaml]',
			'app/app.yaml': aliases
		};
		await expect(check(files)).rejects.toThrow(AliasLimitError);

		files['app/app.yaml'] = 'a,'.repeat(500_000);
		await expect(check(files)).rejects.toMatchObject({ status: 400 });

		const base = {
			'app/kustomization.yaml': 'resources: [../base]',
			'base/kustomization.yml': '#'.repeat(600_000)
		};
		await expect(check(base)).rejects.toMatchObject({ status: 400 });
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

	const configMaps: Record<string, Record<string, string>> = {
		defaults: { CLUSTER: 'staging', REGION: 'us' },
		cluster: { CLUSTER: 'prod\n' },
		broken: { 'not.a.name': 'x' }
	};
	const from = (...names: string[]) =>
		names.map((name) => ({ kind: name.startsWith('secret') ? 'Secret' : 'ConfigMap', name }));

	async function build(postBuild: object, text = output) {
		const spec = { postBuild, commonMetadata: { labels: { team: 'web' } } };
		const variables = await loadBuildVariables(spec, async (name) => configMaps[name] ?? null);
		return applyPostBuild(text, spec, variables);
	}

	test('substitutes variables and adds common metadata', async () => {
		const [app, untouched] = await build({ substitute: { CLUSTER: 'prod' } });
		expect(app).toMatchObject({
			resource: {
				metadata: { name: 'app', labels: { team: 'web' } },
				data: { set: 'prod', fallback: 'eu', unset: '[]', escaped: '${CLUSTER}' }
			},
			uncertain: []
		});
		expect(untouched.resource).toMatchObject({ data: { set: '${CLUSTER}' } });
	});

	test('reads the filled in values as Flux does', async () => {
		const open = '${'.repeat(200_000);
		const text = `kind: Pod\nmode: \${MODE}\npaused: \${PAUSED}\ntext: "0X1F"\nopen: ${open}\n`;
		const [{ resource }] = await build({ substitute: { MODE: '0644', PAUSED: 'yes' } }, text);
		expect(resource).toMatchObject({ mode: 420, paused: true, text: '0X1F', open });

		const address = '0x52908400098527886e0f7030069857d2e4169ee7';
		const [plain] = await build({}, `kind: Pod\nmode: 0644\naddress: ${address}\n`);
		expect(plain.resource).toMatchObject({ mode: 420, address });
	});

	test('takes variables from ConfigMaps, where the last definition wins', async () => {
		const data = async (postBuild: object) => (await build(postBuild))[0].resource.data;
		const substituteFrom = from('defaults', 'cluster');
		await expect(data({ substituteFrom })).resolves.toMatchObject({ set: 'prod', fallback: 'us' });
		await expect(
			data({ substituteFrom, substitute: { CLUSTER: 'inline' } })
		).resolves.toMatchObject({ set: 'inline' });

		const missing = { kind: 'ConfigMap', name: 'missing' };
		await expect(data({ substituteFrom: [missing] })).rejects.toMatchObject({ status: 400 });
		await expect(
			data({ substituteFrom: [{ ...missing, optional: true }, ...substituteFrom] })
		).resolves.toMatchObject({ set: 'prod' });
	});

	test('names the variables that a Secret can define or replace', async () => {
		const uncertain = async (postBuild: object) =>
			(await build(postBuild)).map((built) => built.uncertain);
		await expect(uncertain({ substituteFrom: from('defaults', 'secret') })).resolves.toEqual([
			['CLUSTER', 'REGION', 'NOPE'],
			[]
		]);
		await expect(
			uncertain({ substituteFrom: from('secret', 'defaults'), substitute: { NOPE: '1' } })
		).resolves.toEqual([[], []]);
	});

	test('refuses what it cannot reproduce instead of showing false drift', async () => {
		await expect(build({ substitute: { A: 'b' } }, 'data:\n  x: ${A^^}')).rejects.toBeDefined();
		await expect(build({ substituteFrom: from('broken') })).rejects.toMatchObject({ status: 400 });
		const text = 'data:\n  x: ${A}\n---\n'.repeat(2);
		const substitute = { A: 'b'.repeat(600_000) };
		await expect(build({ substitute }, text)).rejects.toMatchObject({ status: 400 });
	});
});
