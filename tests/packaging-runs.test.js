import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server/app.js';

const body = { runId: 'ab'.repeat(16), date: '2026-12-11', makLotNumber: 'MAK-01',
  finished: { productId: 4, quantity: 3, materialLotNumber: 'OUT', location: 'A2A' },
  components: [{ productId: 7, materialLotNumber: 'B', quantity: 4 }, { productId: 2, materialLotNumber: 'A', quantity: 2 },
    { productId: 2, materialLotNumber: 'a', quantity: 1 }] };

async function fixture(t, { failWrite = false, balance = 5, isAdmin = false } = {}) {
  const committed = [], locks = [];
  const db = {
    async transaction(work) {
      const pending = [];
      const result = await work(pending);
      committed.push(...pending);
      return result;
    },
    async query(sql, params, pending) {
      if (sql.includes('FROM dbo.user_sessions s JOIN dbo.app_users u')) return { recordset: [{ id: 9, companyId: 3, companyName: 'Test', isAdmin }] };
      if (sql.includes('WHERE r.packaging_run_id = @runId')) {
        assert.equal(params.companyId[1], 3);
        return { recordset: body.components.map((c, i) => ({ ...c, id: i + 1, productType: c.productId === 2 ? 'Bulk' : 'Label', finishedId: 4,
          outputLot: 'OUT', yieldQuantity: 3, date: body.date, location: 'A2A', makLotNumber: body.makLotNumber })) };
      }
      assert.ok(Array.isArray(pending), 'all inventory reads and writes must use the transaction');
      const id = params.productId?.[1] ?? params.id?.[1];
      if (sql.includes('FROM dbo.products WITH (UPDLOCK, HOLDLOCK)')) {
        assert.equal(params.companyId[1], 3);
        locks.push(id);
        return { recordset: [2, 4, 7].includes(id) ? [{ id }] : [] };
      }
      if (sql.includes('WHERE packaging_run_id = @runId')) return { recordset: committed.filter((r) => r.params.runId[1] === params.runId[1]) };
      if (sql.includes('p.product_type_id AS productTypeId')) return { recordset: [{ id, name: `Product ${id}`, unit: 'Pcs', availableBalance: balance,
        productType: id === 4 ? 'Finished Product' : id === 7 ? 'Label' : 'Bulk' }] };
      if (sql.includes('WITH received AS')) return { recordset: (id === 7 ? [['B', 4]] : [['A', 2], ['a', 1]])
        .map(([materialLotNumber, availableQuantity]) => ({ materialLotNumber, availableQuantity })) };
      if (sql.includes('WITH movements AS')) return { recordset: id === 4 ? [{ materialLotNumber: 'OUT', availableQuantity: 1 }] : [] };
      assert.match(sql, /(?:INSERT INTO|UPDATE) dbo\.(usage|receiving)_transactions/);
      if (failWrite && pending.length === 2) throw Error('simulated write failure');
      pending.push({ sql, params });
      return { recordset: [] };
    },
  };
  const server = createApp(db, { serveClient: false }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (method, suffix, data) => fetch(`http://127.0.0.1:${server.address().port}/api/packaging-runs${suffix}`, {
    method, headers: { Cookie: `mak_inventory_session=${'a'.repeat(64)}`, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  return { committed, locks, post: (data) => request('POST', '', data), get: () => request('GET', `/${body.runId}`), put: (data) => request('PUT', `/${body.runId}`, data) };
}

test('only administrators can load or correct a linked run', async (t) => {
  const { get, put } = await fixture(t);
  assert.equal((await get()).status, 403);
  assert.equal((await put(body)).status, 403);
});

test('run corrections validate the original snapshot, consumed finished stock and component capacity before updating', async (t) => {
  const { get, put, committed } = await fixture(t, { isAdmin: true });
  const run = await (await get()).json();
  for (const [changes, status] of [[{ version: 'stale' }, 409], [{ components: run.components.slice(1) }, 400],
    [{ finished: { ...run.finished, materialLotNumber: 'OTHER' } }, 409],
    [{ components: run.components.map((c) => ({ ...c, quantity: c.quantity + 1 })) }, 409]]) {
    assert.equal((await put({ ...run, ...changes })).status, status);
    assert.equal(committed.length, 0);
  }
  assert.equal((await put({ ...run, makLotNumber: 'CORRECTED', finished: { ...run.finished, quantity: 2 } })).status, 200);
  assert.deepEqual(committed.map((c) => c.params.quantity[1]), [2, 4, 2, 1]);
  assert.ok(committed.every((c) => c.sql.startsWith('UPDATE') && c.params.runId[1] === body.runId));
  assert.deepEqual(committed.slice(1).map((c) => [c.params.id[1], c.params.makLotNumber[1]]), [[1, 'CORRECTED'], [2, 'CORRECTED'], [3, 'CORRECTED']]);
});

test('split lots post one distinct finished yield, and replay cannot consume twice', async (t) => {
  const { post, locks, committed } = await fixture(t);
  assert.equal((await post(body)).status, 201);
  assert.deepEqual(locks, [2, 4, 7]);
  assert.deepEqual(committed.map(({ params: p }) => [p.productId[1], p.materialLotNumber[1], p.quantity[1], p.makLotNumber?.[1]]),
    [[4, 'OUT', 3, undefined], [7, 'B', 4, 'MAK-01'], [2, 'A', 2, 'MAK-01'], [2, 'a', 1, 'MAK-01']]);
  assert.ok(committed.every(({ params: p }) => p.runId[1] === body.runId && p.addedByUserId[1] === 9));
  assert.equal((await post(body)).status, 409);
  assert.equal(committed.length, 4);
});

test('reject stale lots, duplicate lots, wrong destination type and foreign products without movements', async (t) => {
  const { post, committed } = await fixture(t);
  const line = body.components[0];
  for (const [changes, status] of [
    [{ components: [line, { ...body.components[1], quantity: 3 }] }, 409],
    [{ components: [line, { ...line, materialLotNumber: ' B ' }] }, 400],
    [{ components: [line], finished: { ...body.finished, productId: 2 } }, 400],
    [{ components: [{ ...line, productId: 99 }] }, 404],
  ]) assert.equal((await post({ ...body, ...changes })).status, status);
  assert.equal(committed.length, 0);
});

test('combined split-lot quantity cannot exceed product balance', async (t) => {
  const { post, committed } = await fixture(t, { balance: 2 });
  assert.equal((await post({ ...body, components: body.components.slice(1) })).status, 409);
  assert.equal(committed.length, 0);
});

test('a late usage write failure aborts the entire run', async (t) => {
  const { post, committed } = await fixture(t, { failWrite: true });
  assert.equal((await post(body)).status, 500);
  assert.equal(committed.length, 0);
});
