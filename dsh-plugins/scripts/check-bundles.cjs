// Run with DSH's own Node runtime. Resolve each bundle from its directory without installing it.
const assert = require('node:assert/strict');
const { existsSync, readFileSync, readdirSync, statSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const runtime = createRequire(resolve(process.argv[2], 'package.json'));
const {
  bundlePatchPaths, composeEntries, evaluatePluginCompatibility, getDshRuntimeVersion,
  loadOptionalPatches, readPluginMeta, resolvePluginResource,
} = runtime('@deepseek-ai/dsh-app-boot');
const root = resolve(__dirname, '..');
const version = getDshRuntimeVersion();
const bundles = process.argv.length > 3 ? process.argv.slice(3) :
  readdirSync(root).filter(dir => existsSync(join(root, dir, 'package.json')));
assert.ok(bundles.length, 'No DSH bundles found');

for (const dir of bundles) {
  const base = join(root, dir);
  const file = join(base, 'package.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const { name, version: pluginVersion, peerDependencies } = manifest;
  assert.equal(evaluatePluginCompatibility(manifest), undefined);
  // DSH ignores peer ranges when engines.dsh is present. Check those declarations separately.
  if (peerDependencies) {
    assert.equal(evaluatePluginCompatibility({ name, version: pluginVersion, peerDependencies }), undefined);
  }

  const layers = bundlePatchPaths(base, manifest.dsh.bundle).map(path => {
    const patches = loadOptionalPatches('dsh', path);
    assert.ok(patches, path);
    return patches;
  });
  assert.ok(composeEntries(layers).some(entry => entry.name === name), name + ' missing from bundle patch');

  const parent = pathToFileURL(file).href;
  for (const entry of [name, name + '/client']) {
    assert.ok(statSync(resolvePluginResource(entry, parent)).isFile(), entry);
  }
  const meta = readPluginMeta(name, parent);
  assert.ok(meta, name);
  assert.equal(meta.error, undefined);
  assert.ok(meta.icon, name + '/icon');
  for (const language of ['en', 'zh']) {
    assert.ok(meta.title[language] && meta.description[language], name + '/locale/' + language);
  }
  console.log(`DSH ${version}: ${name}@${pluginVersion} passed`);
}
