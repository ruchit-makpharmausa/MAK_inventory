import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer as createHttpServer } from 'node:http';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

let vite;
let TransactionFields;
let UsageMaterialLotSelect;
let loadUsageMaterialLots;
let getSearchableOptions;
before(async () => {
  vite = await createServer({ optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: { server: createHttpServer() }, watch: null }, appType: 'custom' });
  ({ default: TransactionFields } = await vite.ssrLoadModule('/src/components/TransactionFields.jsx'));
  ({ default: UsageMaterialLotSelect, loadUsageMaterialLots } = await vite.ssrLoadModule('/src/components/UsageMaterialLotSelect.jsx'));
  ({ getSearchableOptions } = await vite.ssrLoadModule('/src/components/SearchableSelect.jsx'));
});
after(async () => { await vite?.close(); });

test('receiving material lot stays optional free text and independent of the release reference', () => {
  const html = renderToStaticMarkup(createElement(TransactionFields, { kind: 'receiving', productId: '17', unit: 'Pcs' }));
  const lot = html.match(/<input[^>]*name="materialLotNumber"[^>]*>/)?.[0];
  assert.ok(lot);
  assert.match(lot, /maxLength="255"/);
  assert.doesNotMatch(lot, /required/);
  assert.match(html, /name="makReleaseNumber"/);
  assert.doesNotMatch(html, /<select|name="makLotNumber"/);
});

test('usage offers N/A by default rather than an arbitrary material-lot text input', () => {
  const html = renderToStaticMarkup(createElement(TransactionFields, { kind: 'usage', productId: '17', unit: 'Pcs' }));
  const lot = html.match(/<select[^>]*name="materialLotNumber"[^>]*>[\s\S]*?<\/select>/)?.[0];
  assert.ok(lot);
  assert.match(lot, /<option value="" selected="">N\/A<\/option>/);
  assert.doesNotMatch(lot, /required|disabled/);
  assert.match(html, /Loading available material lots/);
  assert.match(html, /name="makLotNumber" required=""/);
  assert.doesNotMatch(html, /<input name="materialLotNumber"|name="makReleaseNumber"/);
});

test('editing usage keeps its existing lot selected while available lots load', () => {
  const html = renderToStaticMarkup(createElement(UsageMaterialLotSelect, {
    productId: '17', unit: 'Pcs', selectedValue: 'EDIT-LOT-17',
  }));
  assert.match(html, /<option value="EDIT-LOT-17" selected="">EDIT-LOT-17 \(current transaction\)<\/option>/);
});

test('no product keeps only N/A and prompts for a product before loading lots', () => {
  const html = renderToStaticMarkup(createElement(UsageMaterialLotSelect, { productId: '', unit: 'kgs' }));
  assert.match(html, /<select name="materialLotNumber"[^>]*disabled=""/);
  assert.match(html, /Select a product to see its available lots/);
  assert.match(html, /N\/A/);
  assert.doesNotMatch(html, /Loading available/);
});

test('usage rejects malformed lot responses before they reach the form', async (t) => {
  let response;
  t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  for (const invalid of [null, {}, [null], [{ materialLotNumber: 'LOT-17', availableQuantity: null }]]) {
    response = invalid;
    await assert.rejects(loadUsageMaterialLots('17'), /invalid material lot list/);
  }
  for (const valid of [[], [{ materialLotNumber: 'LOT-17', availableQuantity: 4.5 }]]) {
    response = valid;
    assert.deepEqual(await loadUsageMaterialLots('17'), valid);
  }
});

test('opening the usage lot picker skips the empty current-transaction child', () => {
  const na = createElement('option', { value: '' }, 'N/A');
  const lot = createElement('option', { value: 'LOT-17' }, 'LOT-17', ' (12 Pcs available)');
  assert.deepEqual(getSearchableOptions([na, '', []], '').map(({ value }) => value), ['']);
  const options = [na, '', [lot]];
  assert.deepEqual(getSearchableOptions(options, '').map(({ value }) => value), ['', 'LOT-17']);
  assert.deepEqual(getSearchableOptions(options, ' lot-17 ').map(({ text }) => text), ['LOT-17 (12 Pcs available)']);
});
