import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the standalone client embeds both complete panel dictionaries with matching placeholders', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const client = read('./client.js').replaceAll('\r\n', '\n');
  const dictionaries = ['zh', 'en'].map(language => {
    const { panel } = JSON.parse(read(`./locale/${language}.json`));
    const embedded = JSON.stringify(panel, null, 2).replaceAll('\n', '\n    ');
    assert.ok(client.includes(`    const ${language} = ${embedded};`), `Update the embedded ${language} dictionary`);
    return Object.fromEntries(Object.entries(panel).map(([key, value]) => [key, Array.from(value.matchAll(/\{\w+\}/g), m => m[0]).sort()]));
  });
  assert.deepEqual(dictionaries[0], dictionaries[1]);
});
