import cors from 'cors';
import { createHash } from 'node:crypto';
import express from 'express';
import sql from 'mssql';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import database, { connectionFailure } from './database.js';
import { mountAuthentication } from './auth.js';
import { mountUserAdministration } from './users.js';
import { mountCompanyAdministration } from './companies.js';
import { mountAuditLog } from './audit.js';
import { mountLotInventory } from './lot-inventory.js';
import { isFinishedGoodsType, isPackagingComponent } from '../src/lib/product-type.js';

const productSelect = `
  SELECT p.id, p.product_type_id AS productTypeId, pt.name AS productType,
         p.name, p.item_code AS itemCode, p.mak_item_code AS makItemCode, p.unit, p.comment,
         COALESCE(r.total_received, 0) AS totalReceived,
         COALESCE(u.total_used, 0) AS totalUsed,
         COALESCE(r.total_received, 0) + COALESCE(ti.total_transferred, 0)
           - COALESCE(u.total_used, 0) - COALESCE(tox.total_transferred, 0) AS availableBalance
  FROM dbo.products p JOIN dbo.product_types pt ON pt.id = p.product_type_id AND pt.company_id = p.company_id
  LEFT JOIN (SELECT product_id, SUM(quantity) AS total_received FROM dbo.receiving_transactions GROUP BY product_id) r ON r.product_id = p.id
  LEFT JOIN (SELECT product_id, SUM(quantity) AS total_used FROM dbo.usage_transactions GROUP BY product_id) u ON u.product_id = p.id
  LEFT JOIN (SELECT destination_product_id AS product_id, SUM(quantity) AS total_transferred
             FROM dbo.inventory_transfers GROUP BY destination_product_id) ti ON ti.product_id = p.id
  LEFT JOIN (SELECT source_product_id AS product_id, SUM(quantity) AS total_transferred
             FROM dbo.inventory_transfers GROUP BY source_product_id) tox ON tox.product_id = p.id
`;
// Match String.trim() for older ledger values as well as newly normalized API inputs.
const lotWhitespace = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const materialLotsSelect = `
  WITH received AS (
    SELECT materialLotNumber, SUM(quantity) AS quantity
    FROM (
      SELECT TRIM(@lotWhitespace FROM material_lot_number) COLLATE Latin1_General_100_BIN2 AS materialLotNumber, quantity
      FROM dbo.receiving_transactions
      WHERE product_id = @productId AND material_lot_number IS NOT NULL
      UNION ALL
      SELECT TRIM(@lotWhitespace FROM destination_material_lot_number) COLLATE Latin1_General_100_BIN2, quantity
      FROM dbo.inventory_transfers
      WHERE destination_product_id = @productId AND destination_material_lot_number IS NOT NULL
    ) receiptsAndTransfers
    GROUP BY materialLotNumber
  ), used AS (
    SELECT materialLotNumber, SUM(quantity) AS quantity
    FROM (
      SELECT TRIM(@lotWhitespace FROM material_lot_number) COLLATE Latin1_General_100_BIN2 AS materialLotNumber, quantity
      FROM dbo.usage_transactions
      WHERE product_id = @productId AND material_lot_number IS NOT NULL
      UNION ALL
      SELECT TRIM(@lotWhitespace FROM source_material_lot_number) COLLATE Latin1_General_100_BIN2 AS materialLotNumber, quantity
      FROM dbo.inventory_transfers
      WHERE source_product_id = @productId AND source_material_lot_number IS NOT NULL
    ) usageAndTransfers
    GROUP BY materialLotNumber
  )
  SELECT r.materialLotNumber, r.quantity - COALESCE(u.quantity, 0) AS availableQuantity
  FROM received r LEFT JOIN used u ON u.materialLotNumber = r.materialLotNumber
  WHERE r.materialLotNumber <> N'' AND r.quantity - COALESCE(u.quantity, 0) > 0
  ORDER BY r.materialLotNumber
`;
const transferLotsSelect = (positiveOnly = true) => `
  WITH movements AS (
    SELECT TRIM(@lotWhitespace FROM material_lot_number) COLLATE Latin1_General_100_BIN2 AS materialLotNumber,
           quantity AS received, CAST(0 AS float) AS used
    FROM dbo.receiving_transactions WHERE product_id = @productId
    UNION ALL
    SELECT destination_material_lot_number, quantity, CAST(0 AS float)
    FROM dbo.inventory_transfers WHERE destination_product_id = @productId
    UNION ALL
    SELECT TRIM(@lotWhitespace FROM material_lot_number) COLLATE Latin1_General_100_BIN2,
           CAST(0 AS float), quantity
    FROM dbo.usage_transactions WHERE product_id = @productId
    UNION ALL
    SELECT TRIM(@lotWhitespace FROM source_material_lot_number) COLLATE Latin1_General_100_BIN2,
           CAST(0 AS float), quantity
    FROM dbo.inventory_transfers WHERE source_product_id = @productId
  )
  SELECT materialLotNumber COLLATE Latin1_General_100_BIN2 AS materialLotNumber, SUM(received) - SUM(used) AS availableQuantity
  FROM movements
  GROUP BY materialLotNumber COLLATE Latin1_General_100_BIN2
  ${positiveOnly ? 'HAVING SUM(received) - SUM(used) > 0' : ''}
  ORDER BY materialLotNumber COLLATE Latin1_General_100_BIN2
`;
const requiredText = (value) => typeof value === 'string' && value.trim().length > 0;
const optionalText = (value) => value == null || typeof value === 'string';
const validId = (value) => Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 2147483647;
const tooLong = (value, length) => typeof value === 'string' && value.trim().length > length;
const duplicate = (error) => [2601, 2627].includes(error.number);
function productError(body) {
  if (!requiredText(body.name) || !requiredText(body.itemCode) || !requiredText(body.unit)) return 'Product name, item code, and unit are required.';
  if (!validId(body.productTypeId)) return 'Select a valid product type.';
  if (!optionalText(body.makItemCode) || !optionalText(body.comment)) return 'MAK item code and comment must be text.';
  if (tooLong(body.itemCode, 255) || tooLong(body.makItemCode, 255)) return 'Item codes must be 255 characters or fewer.';
  if (tooLong(body.unit, 50)) return 'Unit must be 50 characters or fewer.';
  return null;
}
function productInputs(body) {
  return {
    productTypeId: [sql.Int, Number(body.productTypeId)], name: [sql.NVarChar(sql.MAX), body.name.trim()],
    itemCode: [sql.NVarChar(255), body.itemCode.trim()], makItemCode: [sql.NVarChar(255), body.makItemCode?.trim() || ''],
    unit: [sql.NVarChar(50), body.unit.trim()], comment: [sql.NVarChar(sql.MAX), body.comment?.trim() || ''],
  };
}
function transactionError(body, kind) {
  if (!validId(body.productId)) return 'Select a valid product.';
  const date = body[kind === 'receiving' ? 'receivingDate' : 'usageDate'];
  if (!requiredText(date) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
      || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return 'Enter a valid transaction date.';
  if (typeof body.quantity !== 'number' || !Number.isFinite(body.quantity) || body.quantity <= 0) return 'Quantity must be greater than zero.';
  if (kind === 'usage' && !requiredText(body.makLotNumber)) return 'MAK lot number is required.';
  if (kind === 'receiving' && !requiredText(body.location)) return 'Location is required for receiving.';
  if (!optionalText(body.materialLotNumber) || !optionalText(body.remarks)) return 'Material lot number and remarks must be text.';
  if (kind === 'receiving' && !optionalText(body.makReleaseNumber)) return 'MAK Release Number must be text.';
  if (tooLong(body.materialLotNumber, 255) || tooLong(body.makLotNumber, 255)) return 'Lot numbers must be 255 characters or fewer.';
  if (kind === 'receiving' && tooLong(body.location, 50)) return 'Location must be 50 characters or fewer.';
  if (kind === 'receiving' && tooLong(body.makReleaseNumber, 255)) return 'MAK Release Number must be 255 characters or fewer.'
  return null;
}
function transactionInputs(body, kind) {
  return {
    productId: [sql.Int, Number(body.productId)],
    date: [sql.Date, new Date(`${body[kind === 'receiving' ? 'receivingDate' : 'usageDate']}T00:00:00Z`)],
    quantity: [sql.Float, body.quantity], materialLotNumber: [sql.NVarChar(255), body.materialLotNumber?.trim() || null],
    remarks: [sql.NVarChar(sql.MAX), body.remarks?.trim() || null],
    ...(kind === 'usage' ? { makLotNumber: [sql.NVarChar(255), body.makLotNumber.trim()] }
      : { location: [sql.NVarChar(50), body.location.trim()], makReleaseNumber: [sql.NVarChar(255), body.makReleaseNumber?.trim() || null] }),
  };
}

export function createApp(db = database, {
  serveClient = true,
  clientDirectory = fileURLToPath(new URL('../dist/', import.meta.url)),
  auditEnabled = db === database,
} = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json());
  const route = (handler) => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);
  const fail = (res, status, message) => res.status(status).json({ error: message });
  const getProduct = async (id, companyId, executor) => {
    const result = await db.query(`${productSelect} WHERE p.id = @id AND p.company_id = @companyId`, {
      id: [sql.Int, Number(id)], companyId: [sql.Int, Number(companyId)],
    }, executor);
    return result.recordset[0];
  };
  const lockProduct = async (productId, companyId, executor) => {
    const result = await db.query(`SELECT id FROM dbo.products WITH (UPDLOCK, HOLDLOCK)
      WHERE id = @productId AND company_id = @companyId`, {
      productId: [sql.Int, Number(productId)], companyId: [sql.Int, Number(companyId)],
    }, executor);
    return result.recordset.length > 0;
  };
  const lotInputs = (productId) => ({
    productId: [sql.Int, Number(productId)], lotWhitespace: [sql.NVarChar(25), lotWhitespace],
  });
  const getMaterialLots = async (productId, executor) => {
    const result = await db.query(materialLotsSelect, lotInputs(productId), executor);
    return result.recordset;
  };
  const getTransferLots = async (productId, executor, positiveOnly = true) => {
    const result = await db.query(transferLotsSelect(positiveOnly), lotInputs(productId), executor);
    return result.recordset;
  };

  app.get('/api/health', route(async (_req, res) => {
    await db.getPool();
    await db.query('SELECT TOP (0) id FROM dbo.products');
    res.json({ status: 'ok', database: 'sqlserver' });
  }));
  mountAuthentication(app, db, { auditEnabled });
  mountAuditLog(app, db);
  mountUserAdministration(app, db);
  mountCompanyAdministration(app, db);
  mountLotInventory(app, db);

  app.get('/api/product-types', route(async (req, res) => {
    res.json((await db.query('SELECT id, name FROM dbo.product_types WHERE company_id = @companyId ORDER BY name', {
      companyId: [sql.Int, req.company.id],
    })).recordset);
  }));
  app.post('/api/product-types', route(async (req, res) => {
    if (!requiredText(req.body.name)) return fail(res, 400, 'Product type name is required.');
    if (tooLong(req.body.name, 255)) return fail(res, 400, 'Product type name must be 255 characters or fewer.');
    try {
      const result = await db.query(`
        INSERT INTO dbo.product_types (name, company_id, created_at) VALUES (@name, @companyId, SYSUTCDATETIME());
        SELECT id, name FROM dbo.product_types WHERE id = CAST(SCOPE_IDENTITY() AS int);
      `, { name: [sql.NVarChar(255), req.body.name.trim()], companyId: [sql.Int, req.company.id] });
      res.status(201).json(result.recordset[0]);
    } catch (error) {
      if (duplicate(error)) return fail(res, 409, 'That product type already exists.');
      throw error;
    }
  }));
  app.get('/api/product-types/:id/history', route(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 404, 'Product type not found.');
    const inputs = { typeId: [sql.Int, Number(req.params.id)], companyId: [sql.Int, req.company.id] };
    const typeResult = await db.query('SELECT id, name FROM dbo.product_types WHERE id = @typeId AND company_id = @companyId', inputs);
    const type = typeResult.recordset[0];
    if (!type) return fail(res, 404, 'Product type not found.');
    const products = await db.query(`${productSelect} WHERE p.product_type_id = @typeId AND p.company_id = @companyId ORDER BY p.mak_item_code, p.id`, inputs);
    if (!products.recordset.length) return res.json({ type, histories: [] });
    const receiving = await db.query(`
      SELECT t.id, t.product_id AS productId, CONVERT(char(10), t.receiving_date, 23) AS [date], t.quantity,
             t.location, t.material_lot_number AS materialLotNumber, t.mak_release_number AS makReleaseNumber, t.remarks
      FROM dbo.receiving_transactions t JOIN dbo.products p ON p.id = t.product_id
      WHERE p.product_type_id = @typeId AND p.company_id = @companyId ORDER BY t.receiving_date, t.id
    `, inputs);
    const usage = await db.query(`
      SELECT t.id, t.product_id AS productId, CONVERT(char(10), t.usage_date, 23) AS [date], t.quantity,
             t.material_lot_number AS materialLotNumber, t.mak_lot_number AS makLotNumber, t.remarks
      FROM dbo.usage_transactions t JOIN dbo.products p ON p.id = t.product_id
      WHERE p.product_type_id = @typeId AND p.company_id = @companyId ORDER BY t.usage_date, t.id
    `, inputs);
    const transfers = await db.query(`
      SELECT t.id, CONVERT(char(10), t.transfer_date, 23) AS [date], t.quantity,
             t.source_material_lot_number AS sourceMaterialLotNumber,
             t.destination_material_lot_number AS destinationMaterialLotNumber,
             t.destination_mak_lot_number AS destinationMakItemCode,
             t.destination_mak_lot_code AS destinationMakLotNumber,
             t.source_product_id AS sourceProductId, sp.name AS sourceProductName, sp.item_code AS sourceItemCode, sp.mak_item_code AS sourceMakItemCode,
             t.destination_product_id AS destinationProductId, dp.name AS destinationProductName, dp.item_code AS destinationItemCode, dp.mak_item_code AS destinationMakItemCode,
             u.display_name AS addedBy
      FROM dbo.inventory_transfers t
      JOIN dbo.products sp ON sp.id = t.source_product_id AND sp.company_id = t.company_id
      JOIN dbo.products dp ON dp.id = t.destination_product_id AND dp.company_id = t.company_id
      LEFT JOIN dbo.app_users u ON u.id = t.added_by_user_id
      WHERE t.company_id = @companyId AND (sp.product_type_id = @typeId OR dp.product_type_id = @typeId)
      ORDER BY t.transfer_date, t.id
    `, inputs);
    const histories = products.recordset.map((product) => ({ product, receiving: [], usage: [], transfers: [] }));
    const byProduct = new Map(histories.map((history) => [String(history.product.id), history]));
    for (const row of receiving.recordset) byProduct.get(String(row.productId))?.receiving.push(row);
    for (const row of usage.recordset) byProduct.get(String(row.productId))?.usage.push(row);
    for (const row of transfers.recordset) {
      if (byProduct.has(String(row.sourceProductId))) byProduct.get(String(row.sourceProductId)).transfers.push({ ...row, direction: 'out' });
      if (byProduct.has(String(row.destinationProductId))) {
        const destinationHistory = byProduct.get(String(row.destinationProductId));
        destinationHistory.transfers.push({ ...row, direction: 'in' });
        destinationHistory.receiving.push({
          id: -Math.abs(Number(row.id)), date: row.date, quantity: row.quantity,
          materialLotNumber: row.destinationMaterialLotNumber, makReleaseNumber: null,
          transferMakLotNumber: row.destinationMakLotNumber, isTransfer: true,
          location: null, remarks: `Transfer from ${row.sourceProductName} (${row.sourceMakItemCode || row.sourceItemCode})`,
        });
      }
    }
    res.json({ type, histories });
  }));
  app.get('/api/products', route(async (req, res) => {
    const search = String(req.query.search || '').trim();
    const typeId = req.query.typeId ? Number(req.query.typeId) : null;
    if (typeId !== null && !validId(typeId)) return fail(res, 400, 'Select a valid product type.');
    const result = await db.query(`
      ${productSelect}
      WHERE p.company_id = @companyId
        AND (@search = N'' OR p.name LIKE N'%' + @search + N'%'
             OR p.item_code LIKE N'%' + @search + N'%' OR p.mak_item_code LIKE N'%' + @search + N'%')
        AND (@typeId IS NULL OR p.product_type_id = @typeId)
      ORDER BY p.name
    `, { search: [sql.NVarChar(sql.MAX), search], typeId: [sql.Int, typeId], companyId: [sql.Int, req.company.id] });
    res.json(result.recordset);
  }));
  app.post('/api/products', route(async (req, res) => {
    const errorMessage = productError(req.body);
    if (errorMessage) return fail(res, 400, errorMessage);
    try {
      const result = await db.query(`
        INSERT INTO dbo.products (product_type_id, company_id, name, item_code, mak_item_code, unit, comment, created_at, updated_at)
        VALUES (@productTypeId, @companyId, @name, @itemCode, @makItemCode, @unit, @comment, SYSUTCDATETIME(), SYSUTCDATETIME());
        SELECT CAST(SCOPE_IDENTITY() AS int) AS id;
      `, { ...productInputs(req.body), companyId: [sql.Int, req.company.id] });
      res.status(201).json(await getProduct(result.recordset[0].id, req.company.id));
    } catch (error) {
      if (duplicate(error)) return fail(res, 409, 'That MAK Item Code already exists for the selected product type.');
      if (error.number === 547) return fail(res, 400, 'Select a valid product type.');
      throw error;
    }
  }));
  app.put('/api/products/:id', route(async (req, res) => {
    const errorMessage = productError(req.body);
    if (errorMessage) return fail(res, 400, errorMessage);
    if (!validId(req.params.id)) return fail(res, 404, 'Product not found.');
    try {
      const result = await db.query(`
        UPDATE dbo.products SET product_type_id = @productTypeId, name = @name, item_code = @itemCode,
          mak_item_code = @makItemCode, unit = @unit, comment = @comment, updated_at = SYSUTCDATETIME()
        WHERE id = @id AND company_id = @companyId;
        SELECT @@ROWCOUNT AS matched;
      `, { ...productInputs(req.body), id: [sql.Int, Number(req.params.id)], companyId: [sql.Int, req.company.id] });
      if (!result.recordset[0].matched) return fail(res, 404, 'Product not found.');
      res.json(await getProduct(req.params.id, req.company.id));
    } catch (error) {
      if (duplicate(error)) return fail(res, 409, 'That MAK Item Code already exists for the selected product type.');
      if (error.number === 547) return fail(res, 400, 'Select a valid product type.');
      throw error;
    }
  }));
  app.get('/api/transactions/:kind', route(async (req, res) => {
    const { kind } = req.params;
    if (!['receiving', 'usage'].includes(kind)) return fail(res, 404, 'Transaction type not found.');
    const table = kind === 'receiving' ? 'receiving_transactions' : 'usage_transactions';
    const dateColumn = kind === 'receiving' ? 'receiving_date' : 'usage_date';
    const transferQuery = kind === 'receiving' ? `
      SELECT -tr.id AS id, tr.destination_product_id AS productId,
             CONVERT(char(10), tr.transfer_date, 23) AS [date], tr.quantity,
             tr.destination_material_lot_number AS materialLotNumber, CAST(NULL AS NVARCHAR(50)) AS location,
             tr.destination_mak_lot_code AS makReleaseNumber,
             tr.destination_mak_lot_code AS transferMakLotNumber, CAST(1 AS bit) AS isTransfer,
             CONCAT(N'Transfer from ', sp.name, N' (', COALESCE(NULLIF(sp.mak_item_code, N''), sp.item_code), N')') AS remarks,
             dp.name AS productName, dp.item_code AS itemCode, dpt.name AS productType, dp.unit
      FROM dbo.inventory_transfers tr JOIN dbo.products dp ON dp.id = tr.destination_product_id
      JOIN dbo.product_types dpt ON dpt.id = dp.product_type_id AND dpt.company_id = dp.company_id
      JOIN dbo.products sp ON sp.id = tr.source_product_id
      WHERE tr.company_id = @companyId
    ` : `
      SELECT -tr.id AS id, tr.source_product_id AS productId,
             CONVERT(char(10), tr.transfer_date, 23) AS [date], tr.quantity,
             tr.source_material_lot_number AS materialLotNumber, tr.destination_mak_lot_code AS makLotNumber,
             CONCAT(N'Transfer to ', dp.name, N' (', COALESCE(NULLIF(dp.mak_item_code, N''), dp.item_code), N')') AS remarks,
             sp.name AS productName, sp.item_code AS itemCode, spt.name AS productType, sp.unit
      FROM dbo.inventory_transfers tr JOIN dbo.products sp ON sp.id = tr.source_product_id
      JOIN dbo.product_types spt ON spt.id = sp.product_type_id AND spt.company_id = sp.company_id
      JOIN dbo.products dp ON dp.id = tr.destination_product_id
      WHERE tr.company_id = @companyId
    `;
    const inputs = { companyId: [sql.Int, req.company.id] };
    const result = await db.query(`
      SELECT t.id, t.product_id AS productId, CONVERT(char(10), t.${dateColumn}, 23) AS [date],
             t.quantity, t.material_lot_number AS materialLotNumber,
             ${kind === 'usage' ? 't.mak_lot_number AS makLotNumber,' : 't.location, t.mak_release_number AS makReleaseNumber, CAST(NULL AS NVARCHAR(255)) AS transferMakLotNumber, CAST(0 AS bit) AS isTransfer,'}
             t.remarks, p.name AS productName, p.item_code AS itemCode, pt.name AS productType, p.unit
      FROM dbo.${table} t JOIN dbo.products p ON p.id = t.product_id
      JOIN dbo.product_types pt ON pt.id = p.product_type_id AND pt.company_id = p.company_id
      WHERE p.company_id = @companyId
      ORDER BY [date] DESC, id DESC
    `, inputs);
    const transfers = await db.query(transferQuery, inputs);
    const rows = [...result.recordset, ...transfers.recordset]
      .sort((left, right) => right.date.localeCompare(left.date) || Number(right.id) - Number(left.id));
    res.json(rows);
  }));
  app.post('/api/transactions/receiving', route(async (req, res) => {
    // Preserve submissions from forms cached before the release-number rename.
    const { makRnNumber, ...body } = req.body;
    if (!Object.hasOwn(body, 'makReleaseNumber')) body.makReleaseNumber = makRnNumber;
    const errorMessage = transactionError(body, 'receiving');
    if (errorMessage) return fail(res, 400, errorMessage);
    const result = await db.transaction(async (executor) => {
      if (!await lockProduct(body.productId, req.company.id, executor)) return { status: 404, error: 'Product not found.' };
      const inserted = await db.query(`
        INSERT INTO dbo.receiving_transactions (product_id, receiving_date, quantity, location, material_lot_number, mak_release_number, remarks, added_by_user_id, created_at)
        VALUES (@productId, @date, @quantity, @location, @materialLotNumber, @makReleaseNumber, @remarks, @addedByUserId, SYSUTCDATETIME());
        SELECT CAST(SCOPE_IDENTITY() AS int) AS id;
      `, { ...transactionInputs(body, 'receiving'), addedByUserId: [sql.Int, req.user.id] }, executor);
      return { id: inserted.recordset[0].id };
    });
    if (result.error) return fail(res, result.status, result.error);
    res.status(201).json({ ...body, location: body.location.trim(), makReleaseNumber: body.makReleaseNumber?.trim() || null, id: result.id });
  }));
  app.post('/api/transactions/usage', route(async (req, res) => {
    const errorMessage = transactionError(req.body, 'usage');
    if (errorMessage) return fail(res, 400, errorMessage);
    const result = await db.transaction(async (executor) => {
      if (!await lockProduct(req.body.productId, req.company.id, executor)) return { status: 404, error: 'Product not found.' };
      const product = await getProduct(req.body.productId, req.company.id, executor);
      const inputs = transactionInputs(req.body, 'usage');
      const balance = Number(product.availableBalance);
      if (req.body.quantity > balance) {
        return { status: 400, error: `Insufficient inventory. Available: ${balance} ${product.unit}.` };
      }
      const materialLotNumber = inputs.materialLotNumber[1];
      if (materialLotNumber !== null) {
        const lots = await getMaterialLots(req.body.productId, executor);
        const lot = lots.find((row) => row.materialLotNumber === materialLotNumber);
        if (!lot) return { status: 400, error: 'Select a material lot with available stock for this product, or select N/A.' };
        const lotBalance = Number(lot.availableQuantity);
        if (req.body.quantity > lotBalance) {
          return { status: 400, error: `Insufficient material lot inventory. Available for ${materialLotNumber}: ${lotBalance} ${product.unit}.` };
        }
      }
      const inserted = await db.query(`
        INSERT INTO dbo.usage_transactions (product_id, usage_date, quantity, material_lot_number, mak_lot_number, remarks, added_by_user_id, created_at)
        VALUES (@productId, @date, @quantity, @materialLotNumber, @makLotNumber, @remarks, @addedByUserId, SYSUTCDATETIME());
        SELECT CAST(SCOPE_IDENTITY() AS int) AS id;
      `, { ...inputs, addedByUserId: [sql.Int, req.user.id] }, executor);
      return { status: 201, id: inserted.recordset[0].id, product: await getProduct(req.body.productId, req.company.id, executor) };
    });
    if (result.error) return fail(res, result.status, result.error);
    res.status(201).json(result);
  }));
  const loadPackagingRun = async (runId, companyId, executor) => {
    const { recordset: rows } = await db.query(`SELECT r.product_id AS finishedId, r.quantity AS yieldQuantity,
      r.material_lot_number AS outputLot, r.location, CONVERT(char(10), r.receiving_date, 23) AS [date],
      u.id, u.product_id AS productId, u.material_lot_number AS materialLotNumber, u.quantity, u.mak_lot_number AS makLotNumber,
      pt.name AS productType
      FROM dbo.receiving_transactions r JOIN dbo.products f ON f.id = r.product_id AND f.company_id = @companyId
      JOIN dbo.usage_transactions u ON u.packaging_run_id = r.packaging_run_id
      JOIN dbo.products p ON p.id = u.product_id AND p.company_id = f.company_id
      JOIN dbo.product_types pt ON pt.id = p.product_type_id AND pt.company_id = p.company_id
      WHERE r.packaging_run_id = @runId ORDER BY u.id`, { runId: [sql.Char(32), runId], companyId: [sql.Int, companyId] }, executor);
    if (!rows.length) return null;
    const first = rows[0];
    return { runId, version: createHash('sha256').update(JSON.stringify(rows)).digest('hex'), date: first.date, makLotNumber: first.makLotNumber,
      finished: { productId: first.finishedId, quantity: first.yieldQuantity, materialLotNumber: first.outputLot, location: first.location },
      components: rows.map(({ id, productId, productType, materialLotNumber, quantity }) => ({ id, productId, productType, materialLotNumber, quantity })) };
  };
  app.get('/api/packaging-runs/:runId', route(async (req, res) => {
    if (!req.user?.isAdmin) return fail(res, 403, 'Administrator access is required to edit runs.');
    if (!/^[0-9a-f]{32}$/.test(req.params.runId)) return fail(res, 400, 'Invalid packaging run reference.');
    const run = await loadPackagingRun(req.params.runId, req.company.id);
    if (!run) return fail(res, 404, 'Packaging run not found.');
    res.json(run);
  }));
  const savePackagingRun = route(async (req, res) => {
    const editing = req.method === 'PUT';
    if (editing && !req.user?.isAdmin) return fail(res, 403, 'Administrator access is required to edit runs.');
    const { date, makLotNumber, finished, components } = req.body || {};
    const runId = editing ? req.params.runId : req.body?.runId;
    if (typeof runId !== 'string' || !/^[0-9a-f]{32}$/.test(runId)) return fail(res, 400, 'Invalid packaging run reference.');
    if (!Array.isArray(components) || !components.length || components.length > 100) return fail(res, 400, 'Enter between 1 and 100 component lots.');
    const remarks = `Packaging run ${runId} | MAK lot: ${typeof makLotNumber === 'string' ? makLotNumber.trim() : ''}`;
    const receipt = { productId: finished?.productId, receivingDate: date, quantity: finished?.quantity,
      materialLotNumber: finished?.materialLotNumber, location: finished?.location, remarks };
    const receiptError = transactionError(receipt, 'receiving');
    if (receiptError || !Number.isInteger(receipt.productId) || !requiredText(receipt.materialLotNumber)) return fail(res, 400, receiptError || 'Select a finished product and material lot.');
    const groups = new Map();
    for (const line of components) {
      const usage = { productId: line?.productId, quantity: line?.quantity, materialLotNumber: line?.materialLotNumber, usageDate: date, makLotNumber, remarks };
      if (editing) usage.id = line?.id;
      const error = transactionError(usage, 'usage');
      if (error || !Number.isInteger(usage.productId) || !requiredText(usage.materialLotNumber)) return fail(res, 400, error || 'Select a component and material lot.');
      usage.materialLotNumber = usage.materialLotNumber.trim();
      const lines = groups.get(usage.productId) || [];
      if (lines.some((row) => row.materialLotNumber === usage.materialLotNumber)) return fail(res, 400, 'Combine repeated entries for the same product and lot.');
      lines.push(usage);
      groups.set(usage.productId, lines);
    }
    if (groups.has(receipt.productId)) return fail(res, 400, 'The finished product cannot also be a component.');
    const run = { runId: [sql.Char(32), runId], addedByUserId: [sql.Int, req.user.id] };
    const result = await db.transaction(async (executor) => {
      for (const id of [...groups.keys(), receipt.productId].sort((a, b) => a - b)) {
        if (!await lockProduct(id, req.company.id, executor)) return { status: 404, error: 'Product not found in this company.' };
      }
      let original;
      if (editing) {
        original = await loadPackagingRun(runId, req.company.id, executor);
        if (!original) return { status: 404, error: 'Packaging run not found.' };
        if (original.version !== req.body.version) return { status: 409, error: 'The run has changed. Reload the page to review the latest version.' };
        if (receipt.productId !== original.finished.productId || components.length !== original.components.length ||
          original.components.some((old) => !components.some((line) => line.id === old.id && line.productId === old.productId))) {
          return { status: 400, error: 'Keep the original finished SKU and every linked component when editing a run.' };
        }
      } else {
        const prior = await db.query('SELECT id FROM dbo.receiving_transactions WHERE packaging_run_id = @runId', { runId: run.runId }, executor);
        if (prior.recordset.length) return { status: 409, error: 'This run was already posted. Check inventory history before starting another.' };
      }
      const output = await getProduct(receipt.productId, req.company.id, executor);
      if (!isFinishedGoodsType(output.productType)) return { status: 400, error: 'Select a Finished Goods or Finished Product item.' };
      if (editing) {
        const old = original.finished;
        const lots = await getTransferLots(receipt.productId, executor, false);
        const remaining = lots.find((lot) => lot.materialLotNumber === old.materialLotNumber)?.availableQuantity ?? 0;
        const removed = old.quantity - (old.materialLotNumber === receipt.materialLotNumber.trim() ? receipt.quantity : 0);
        if (remaining < removed || output.availableBalance < old.quantity - receipt.quantity) return { status: 409, error: 'The finished stock has been used, transferred or shipped. This change would leave insufficient inventory.' };
      }
      for (const [id, lines] of groups) {
        const product = await getProduct(id, req.company.id, executor);
        if (!isPackagingComponent(product.productType)) return { status: 400, error: 'Select a packaging component.' };
        const oldLines = original?.components.filter((line) => line.productId === id) || [];
        const capacity = product.availableBalance + oldLines.reduce((sum, line) => sum + line.quantity, 0);
        if (lines.reduce((sum, line) => sum + line.quantity, 0) > capacity) return { status: 409, error: `${product.name}: only ${capacity} ${product.unit} available for this run.` };
        const lots = editing ? await getTransferLots(id, executor, false) : await getMaterialLots(id, executor);
        for (const line of lines) {
          const available = (lots.find((lot) => lot.materialLotNumber === line.materialLotNumber)?.availableQuantity || 0)
            + (oldLines.find((old) => old.materialLotNumber === line.materialLotNumber)?.quantity || 0);
          if (line.quantity > available) return { status: 409, error: `${product.name}, lot ${line.materialLotNumber}: only ${available} ${product.unit} available.` };
        }
      }
      await db.query(editing ? `UPDATE dbo.receiving_transactions SET receiving_date = @date, quantity = @quantity, location = @location,
        material_lot_number = @materialLotNumber, remarks = @remarks WHERE product_id = @productId AND packaging_run_id = @runId`
        : `INSERT INTO dbo.receiving_transactions (product_id, receiving_date, quantity, location, material_lot_number, remarks, packaging_run_id, added_by_user_id, created_at)
        VALUES (@productId, @date, @quantity, @location, @materialLotNumber, @remarks, @runId, @addedByUserId, SYSUTCDATETIME())`, { ...transactionInputs(receipt, 'receiving'), ...run }, executor);
      for (const lines of groups.values()) {
        for (const usage of lines) {
          await db.query(editing ? `UPDATE dbo.usage_transactions SET usage_date = @date, quantity = @quantity, material_lot_number = @materialLotNumber,
            mak_lot_number = @makLotNumber, remarks = @remarks WHERE product_id = @productId AND id = @id AND packaging_run_id = @runId`
            : `INSERT INTO dbo.usage_transactions (product_id, usage_date, quantity, material_lot_number, mak_lot_number, remarks, packaging_run_id, added_by_user_id, created_at)
            VALUES (@productId, @date, @quantity, @materialLotNumber, @makLotNumber, @remarks, @runId, @addedByUserId, SYSUTCDATETIME())`, { ...transactionInputs(usage, 'usage'), ...run, ...(editing ? { id: [sql.Int, usage.id] } : {}) }, executor);
        }
      }
      return { runId };
    });
    if (result.error) return fail(res, result.status, result.error);
    res.status(editing ? 200 : 201).json(result);
  });
  app.post('/api/packaging-runs', savePackagingRun);
  app.put('/api/packaging-runs/:runId', savePackagingRun);
  app.post('/api/transactions/shipping', route(async (req, res) => {
    const body = req.body || {};
    if (!validId(body.productId)) return fail(res, 400, 'Select a valid Finished Product.');
    if (!Object.hasOwn(body, 'sourceMaterialLotNumber') || !optionalText(body.sourceMaterialLotNumber)
        || (body.sourceMaterialLotNumber !== null && !requiredText(body.sourceMaterialLotNumber))
        || tooLong(body.sourceMaterialLotNumber, 255)) return fail(res, 400, 'Select a valid material lot.');
    if (!requiredText(body.shipmentDate) || !/^\d{4}-\d{2}-\d{2}$/.test(body.shipmentDate)
        || !Number.isFinite(Date.parse(`${body.shipmentDate}T00:00:00Z`))
        || new Date(`${body.shipmentDate}T00:00:00Z`).toISOString().slice(0, 10) !== body.shipmentDate) return fail(res, 400, 'Enter a valid shipment date.');
    if (typeof body.quantity !== 'number' || !Number.isFinite(body.quantity) || body.quantity <= 0) return fail(res, 400, 'Quantity must be greater than zero.');

    const result = await db.transaction(async (executor) => {
      if (!await lockProduct(body.productId, req.company.id, executor)) return { status: 404, error: 'Product not found in the selected company.' };
      const product = await getProduct(body.productId, req.company.id, executor);
      if (!isFinishedGoodsType(product.productType)) {
        return { status: 400, error: 'Only Finished Goods or Finished Product items can be shipped.' };
      }

      if (body.quantity > Number(product.availableBalance)) {
        return { status: 400, error: `Insufficient inventory. Available: ${product.availableBalance} ${product.unit}.` };
      }
      const lots = await getTransferLots(body.productId, executor);
      const lotTotal = lots.reduce((total, lot) => total + Number(lot.availableQuantity), 0);
      if (Math.abs(lotTotal - Number(product.availableBalance)) > Math.max(1, lotTotal) * 1e-9) {
        return { status: 400, error: 'The finished-goods lot balances do not match the available product balance. Refresh inventory before shipping.' };
      }
      const sourceLot = body.sourceMaterialLotNumber?.trim() || null;
      const selectedLot = lots.find((lot) => (lot.materialLotNumber?.trim() || null) === sourceLot);
      const lotBalance = Number(selectedLot?.availableQuantity || 0);
      if (!selectedLot) {
        return { status: 400, error: 'Select a lot with available inventory for this SKU.' };
      }
      if (body.quantity > lotBalance) {
        return { status: 400, error: `Insufficient inventory in selected lot. Available: ${lotBalance} ${product.unit}.` };
      }

      const shippedTypeResult = await db.query(`
        SELECT TOP (1) id FROM dbo.product_types WITH (UPDLOCK, HOLDLOCK)
        WHERE company_id = @companyId AND LOWER(LTRIM(RTRIM(name))) = N'shipped products'
      `, { companyId: [sql.Int, req.company.id] }, executor);
      let shippedTypeId = shippedTypeResult.recordset[0]?.id;
      if (!shippedTypeId) {
        const insertedType = await db.query(`
          INSERT INTO dbo.product_types (name, company_id, created_at)
          OUTPUT INSERTED.id
          VALUES (N'Shipped Products', @companyId, SYSUTCDATETIME())
        `, { companyId: [sql.Int, req.company.id] }, executor);
        shippedTypeId = insertedType.recordset[0].id;
      }

      const makItemCode = product.makItemCode?.trim() || '';
      const shippedProductInputs = {
        productTypeId: [sql.Int, shippedTypeId], companyId: [sql.Int, req.company.id],
        makItemCode: [sql.NVarChar(255), makItemCode], itemCode: [sql.NVarChar(255), product.itemCode],
        name: [sql.NVarChar(sql.MAX), product.name], unit: [sql.NVarChar(50), product.unit],
        comment: [sql.NVarChar(sql.MAX), product.comment || ''],
      };
      const shippedProductResult = await db.query(`
        SELECT TOP (1) id FROM dbo.products WITH (UPDLOCK, HOLDLOCK)
        WHERE company_id = @companyId AND product_type_id = @productTypeId
          AND ${makItemCode ? 'mak_item_code = @makItemCode' : 'item_code = @itemCode AND name = @name'}
        ORDER BY id
      `, shippedProductInputs, executor);
      let shippedProductId = shippedProductResult.recordset[0]?.id;
      const shippedProductCreated = !shippedProductId;
      if (!shippedProductId) {
        const insertedProduct = await db.query(`
          INSERT INTO dbo.products
            (product_type_id, company_id, name, item_code, mak_item_code, unit, comment, created_at, updated_at)
          OUTPUT INSERTED.id
          VALUES (@productTypeId, @companyId, @name, @itemCode, @makItemCode, @unit, @comment, SYSUTCDATETIME(), SYSUTCDATETIME())
        `, shippedProductInputs, executor);
        shippedProductId = insertedProduct.recordset[0].id;
      }
      const usage = await db.query(`
        INSERT INTO dbo.usage_transactions
          (product_id, usage_date, quantity, material_lot_number, mak_lot_number, remarks, added_by_user_id, created_at)
        OUTPUT INSERTED.id
        VALUES (@productId, @date, @quantity, @materialLotNumber, N'SHIPPED', N'Shipped', @addedByUserId, SYSUTCDATETIME())
      `, {
        productId: [sql.Int, Number(body.productId)], date: [sql.Date, new Date(`${body.shipmentDate}T00:00:00Z`)],
        quantity: [sql.Float, body.quantity], materialLotNumber: [sql.NVarChar(255), sourceLot],
        addedByUserId: [sql.Int, req.user.id],
      }, executor);
      const shipment = await db.query(`
        INSERT INTO dbo.inventory_shipments
          (company_id, finished_product_id, shipped_product_id, shipment_date, quantity, source_material_lot_number, added_by_user_id)
        OUTPUT INSERTED.id
        VALUES (@companyId, @finishedProductId, @shippedProductId, @shipmentDate, @quantity, @sourceMaterialLotNumber, @addedByUserId)
      `, {
        companyId: [sql.Int, req.company.id], finishedProductId: [sql.Int, Number(body.productId)],
        shippedProductId: [sql.Int, Number(shippedProductId)], shipmentDate: [sql.Date, new Date(`${body.shipmentDate}T00:00:00Z`)],
        quantity: [sql.Float, body.quantity], sourceMaterialLotNumber: [sql.NVarChar(255), sourceLot], addedByUserId: [sql.Int, req.user.id],
      }, executor);
      return { status: 201, id: shipment.recordset[0].id, usageIds: [usage.recordset[0].id],
        sourceMaterialLotNumber: sourceLot,
        shippedProductId: Number(shippedProductId), shippedProductCreated,
        product: await getProduct(body.productId, req.company.id, executor) };
    });
    if (result.error) return fail(res, result.status, result.error);
    res.status(201).json(result);
  }));
  app.get('/api/shipments', route(async (req, res) => {
    let result;
    try {
      result = await db.query(`
      SELECT s.id, CONVERT(char(10), s.shipment_date, 23) AS [date], s.quantity,
             s.source_material_lot_number AS sourceMaterialLotNumber,
             fp.id AS finishedProductId, fp.name AS finishedProductName, fp.item_code AS finishedItemCode, fp.mak_item_code AS finishedMakItemCode,
             sp.id AS shippedProductId, sp.name AS shippedProductName, sp.item_code AS shippedItemCode, sp.mak_item_code AS shippedMakItemCode, sp.unit AS shippedUnit,
             u.display_name AS addedBy
      FROM dbo.inventory_shipments s
      JOIN dbo.products fp ON fp.id = s.finished_product_id AND fp.company_id = s.company_id
      JOIN dbo.products sp ON sp.id = s.shipped_product_id AND sp.company_id = s.company_id
      LEFT JOIN dbo.app_users u ON u.id = s.added_by_user_id
      WHERE s.company_id = @companyId
      ORDER BY s.shipment_date DESC, s.id DESC
      `, { companyId: [sql.Int, req.company.id] });
    } catch (error) {
      if ([207, 208].includes(error.number)) {
        return fail(res, 503, 'Shipment database schema is incomplete. Run scripts/inventory-shipments.sql, then restart the app.');
      }
      throw error;
    }
    res.json(result.recordset);
  }));
  app.put('/api/transactions/:kind/:id', route(async (req, res) => {
    if (!req.user?.isAdmin) return fail(res, 403, 'Administrator access is required to edit transactions.');
    const { kind } = req.params;
    if (!['receiving', 'usage'].includes(kind)) return fail(res, 404, 'Transaction type not found.');
    if (!validId(req.params.id)) return fail(res, 404, 'Transaction not found.');
    const body = req.body || {};
    const errorMessage = transactionError(body, kind);
    if (errorMessage) return fail(res, 400, errorMessage);

    const table = kind === 'receiving' ? 'receiving_transactions' : 'usage_transactions';
    const dateColumn = kind === 'receiving' ? 'receiving_date' : 'usage_date';
    const result = await db.transaction(async (executor) => {
      if (!await lockProduct(body.productId, req.company.id, executor)) return { status: 404, error: 'Product not found.' };
      const existingResult = await db.query(`
        SELECT quantity, material_lot_number AS materialLotNumber, packaging_run_id AS packagingRunId
        FROM dbo.${table} WITH (UPDLOCK, HOLDLOCK) WHERE id = @id AND product_id = @productId
      `, { id: [sql.Int, Number(req.params.id)], productId: [sql.Int, Number(body.productId)] }, executor);
      const existing = existingResult.recordset[0];
      if (!existing) return { status: 404, error: 'Transaction not found.' };
      if (existing.packagingRunId) return { status: 409, error: 'A posted packaging run cannot be edited one transaction at a time.' };
      const product = await getProduct(body.productId, req.company.id, executor);
      if (kind === 'usage') {
        const availableBalance = Number(product.availableBalance) + Number(existing.quantity);
        if (body.quantity > availableBalance) {
          return { status: 400, error: `Insufficient inventory. Available: ${availableBalance} ${product.unit}.` };
        }
        const materialLotNumber = body.materialLotNumber?.trim() || null;
        if (materialLotNumber !== null) {
          const lots = await getMaterialLots(body.productId, executor);
          const lot = lots.find((row) => row.materialLotNumber === materialLotNumber);
          const lotBalance = Number(lot?.availableQuantity || 0)
            + (existing.materialLotNumber?.trim() === materialLotNumber ? Number(existing.quantity) : 0);
          if (body.quantity > lotBalance) {
            return { status: 400, error: `Insufficient material lot inventory for ${materialLotNumber}.` };
          }
        }
      } else {
        if (Number(product.availableBalance) - Number(existing.quantity) + body.quantity < 0) {
          return { status: 400, error: 'This edit would make available inventory negative.' };
        }
        const oldLot = existing.materialLotNumber?.trim() || null;
        const newLot = body.materialLotNumber?.trim() || null;
        for (const lotNumber of new Set([oldLot, newLot].filter(Boolean))) {
          const lotResult = await db.query(`
            SELECT
              COALESCE((SELECT SUM(quantity) FROM dbo.receiving_transactions
                WHERE product_id = @productId AND TRIM(@lotWhitespace FROM material_lot_number) COLLATE Latin1_General_100_BIN2 = @lot COLLATE Latin1_General_100_BIN2), 0) AS received,
              COALESCE((SELECT SUM(quantity) FROM dbo.usage_transactions
                WHERE product_id = @productId AND TRIM(@lotWhitespace FROM material_lot_number) COLLATE Latin1_General_100_BIN2 = @lot COLLATE Latin1_General_100_BIN2), 0) AS used
          `, {
            productId: [sql.Int, Number(body.productId)], lot: [sql.NVarChar(255), lotNumber],
            lotWhitespace: [sql.NVarChar(25), lotWhitespace],
          }, executor);
          const lot = lotResult.recordset[0];
          const proposedReceived = Number(lot.received)
            - (oldLot === lotNumber ? Number(existing.quantity) : 0)
            + (newLot === lotNumber ? body.quantity : 0);
          if (proposedReceived < Number(lot.used)) {
            return { status: 400, error: `This edit would leave insufficient stock in material lot ${lotNumber}.` };
          }
        }
      }
      const inputs = transactionInputs(body, kind);
      await db.query(`
        UPDATE dbo.${table} SET ${dateColumn} = @date, quantity = @quantity,
          material_lot_number = @materialLotNumber, ${kind === 'receiving' ? 'location = @location,' : ''}
          ${kind === 'usage' ? 'mak_lot_number = @makLotNumber' : 'mak_release_number = @makReleaseNumber'},
          remarks = @remarks
        WHERE id = @id AND product_id = @productId
      `, { ...inputs, id: [sql.Int, Number(req.params.id)] }, executor);
      return { id: Number(req.params.id) };
    });
    if (result.error) return fail(res, result.status, result.error);
    res.json({ id: result.id });
  }));
  app.get('/api/products/:id/material-lots', route(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 404, 'Product not found.');
    if (!await getProduct(req.params.id, req.company.id)) return fail(res, 404, 'Product not found.');
    res.json(await getMaterialLots(req.params.id));
  }));
  app.get('/api/products/:id/transfer-lots', route(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 404, 'Product not found.');
    if (!await getProduct(req.params.id, req.company.id)) return fail(res, 404, 'Product not found.');
    res.json(await getTransferLots(req.params.id));
  }));
  app.post('/api/transfers', route(async (req, res) => {
    const body = req.body || {};
    if (!validId(body.sourceProductId) || !validId(body.destinationProductId)) return fail(res, 400, 'Select valid source and destination products.');
    if (Number(body.sourceProductId) === Number(body.destinationProductId)) return fail(res, 400, 'Source and destination products must be different.');
    if (!Object.hasOwn(body, 'sourceMaterialLotNumber') || !optionalText(body.sourceMaterialLotNumber)
        || (body.sourceMaterialLotNumber !== null && !requiredText(body.sourceMaterialLotNumber))
        || tooLong(body.sourceMaterialLotNumber, 255)) return fail(res, 400, 'Select a valid source material lot.');
    if (!requiredText(body.destinationMakLotNumber) || tooLong(body.destinationMakLotNumber, 255)) {
      return fail(res, 400, 'Destination MAK lot number is required and must be 255 characters or fewer.');
    }
    if (!requiredText(body.transferDate) || !/^\d{4}-\d{2}-\d{2}$/.test(body.transferDate)
        || !Number.isFinite(Date.parse(`${body.transferDate}T00:00:00Z`))
        || new Date(`${body.transferDate}T00:00:00Z`).toISOString().slice(0, 10) !== body.transferDate) return fail(res, 400, 'Enter a valid transfer date.');
    if (typeof body.quantity !== 'number' || !Number.isFinite(body.quantity) || body.quantity <= 0) return fail(res, 400, 'Quantity must be greater than zero.');

    const sourceProductId = Number(body.sourceProductId);
    const destinationProductId = Number(body.destinationProductId);
    const result = await db.transaction(async (executor) => {
      for (const productId of [sourceProductId, destinationProductId].sort((a, b) => a - b)) {
        if (!await lockProduct(productId, req.company.id, executor)) return { status: 404, error: 'Product not found in the selected company.' };
      }
      const source = await getProduct(sourceProductId, req.company.id, executor);
      const destination = await getProduct(destinationProductId, req.company.id, executor);
      if (String(source.productTypeId) !== String(destination.productTypeId)) {
        return { status: 400, error: 'Source and destination products must use the same product type.' };
      }
      const canonicalUnit = (value) => ['kg', 'kgs'].includes(String(value).trim().toLowerCase()) ? 'kg'
        : String(value).trim().toLowerCase() === 'pcs' ? 'pcs' : String(value).trim().toLowerCase();
      if (canonicalUnit(source.unit) !== canonicalUnit(destination.unit)) {
        return { status: 400, error: 'Source and destination products must use compatible units.' };
      }
      const lots = await getTransferLots(sourceProductId, executor);
      const lotTotal = lots.reduce((total, lot) => total + Number(lot.availableQuantity), 0);
      if (Math.abs(lotTotal - Number(source.availableBalance)) > Math.max(1, lotTotal) * 1e-9) {
        return { status: 400, error: 'The source lot balances do not match the available product balance. Refresh inventory before transferring.' };
      }
      const sourceLot = body.sourceMaterialLotNumber?.trim() || null;
      const selectedLot = lots.find((lot) => (lot.materialLotNumber?.trim() || null) === sourceLot);
      const lotBalance = Number(selectedLot?.availableQuantity || 0);
      if (!selectedLot) return { status: 400, error: 'Select a lot with available inventory for this product.' };
      if (body.quantity > lotBalance) {
        return { status: 400, error: `Insufficient inventory in selected lot. Available: ${lotBalance} ${source.unit}.` };
      }
      const inserted = await db.query(`
        INSERT INTO dbo.inventory_transfers
          (company_id, source_product_id, destination_product_id, source_material_lot_number,
           destination_material_lot_number, destination_mak_lot_number, destination_mak_lot_code,
           transfer_date, quantity, added_by_user_id)
        OUTPUT INSERTED.id
        VALUES (@companyId, @sourceProductId, @destinationProductId, @sourceMaterialLotNumber,
                @destinationMaterialLotNumber, @destinationMakItemCode, @destinationMakLotNumber,
                @transferDate, @quantity, @addedByUserId)
      `, {
        companyId: [sql.Int, req.company.id], sourceProductId: [sql.Int, sourceProductId],
        destinationProductId: [sql.Int, destinationProductId], sourceMaterialLotNumber: [sql.NVarChar(255), sourceLot],
        destinationMaterialLotNumber: [sql.NVarChar(255), sourceLot],
        destinationMakItemCode: [sql.NVarChar(255), destination.makItemCode || destination.itemCode],
        destinationMakLotNumber: [sql.NVarChar(255), body.destinationMakLotNumber.trim()],
        transferDate: [sql.Date, new Date(`${body.transferDate}T00:00:00Z`)], quantity: [sql.Float, body.quantity],
        addedByUserId: [sql.Int, req.user.id],
      }, executor);
      return { id: inserted.recordset[0].id, sourceProductId, destinationProductId, sourceLot,
        destinationMakItemCode: destination.makItemCode || destination.itemCode,
        destinationMakLotNumber: body.destinationMakLotNumber.trim(), quantity: body.quantity };
    });
    if (result.error) return fail(res, result.status, result.error);
    res.status(201).json(result);
  }));
  app.get('/api/products/:id/transfers', route(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 404, 'Product not found.');
    const productId = Number(req.params.id);
    if (!await getProduct(productId, req.company.id)) return fail(res, 404, 'Product not found.');
    const result = await db.query(`
      SELECT t.id, CONVERT(char(10), t.transfer_date, 23) AS [date], t.quantity,
             t.source_material_lot_number AS sourceMaterialLotNumber,
             t.destination_material_lot_number AS destinationMaterialLotNumber,
             t.destination_mak_lot_number AS destinationMakItemCode,
             t.destination_mak_lot_code AS destinationMakLotNumber,
             sp.id AS sourceProductId, sp.name AS sourceProductName, sp.item_code AS sourceItemCode, sp.mak_item_code AS sourceMakItemCode,
             dp.id AS destinationProductId, dp.name AS destinationProductName, dp.item_code AS destinationItemCode, dp.mak_item_code AS destinationMakItemCode,
             u.display_name AS addedBy,
             CASE WHEN t.source_product_id = @productId THEN N'out' ELSE N'in' END AS direction
      FROM dbo.inventory_transfers t
      JOIN dbo.products sp ON sp.id = t.source_product_id AND sp.company_id = t.company_id
      JOIN dbo.products dp ON dp.id = t.destination_product_id AND dp.company_id = t.company_id
      LEFT JOIN dbo.app_users u ON u.id = t.added_by_user_id
      WHERE t.company_id = @companyId AND (t.source_product_id = @productId OR t.destination_product_id = @productId)
      ORDER BY t.transfer_date DESC, t.id DESC
    `, { productId: [sql.Int, productId], companyId: [sql.Int, req.company.id] });
    res.json(result.recordset);
  }));
  app.get('/api/products/:id/history', route(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 404, 'Product not found.');
    const product = await getProduct(req.params.id, req.company.id);
    if (!product) return fail(res, 404, 'Product not found.');
    const inputs = { productId: [sql.Int, Number(req.params.id)] };
    const receiving = await db.query(`
      SELECT id, CONVERT(char(10), receiving_date, 23) AS [date], location,
             material_lot_number AS materialLotNumber, mak_release_number AS makReleaseNumber, quantity, remarks, packaging_run_id AS packagingRunId
      FROM dbo.receiving_transactions WHERE product_id = @productId ORDER BY receiving_date DESC, id DESC
    `, inputs);
    const usage = await db.query(`
      SELECT id, CONVERT(char(10), usage_date, 23) AS [date], material_lot_number AS materialLotNumber,
             mak_lot_number AS makLotNumber, quantity, remarks, packaging_run_id AS packagingRunId
      FROM dbo.usage_transactions WHERE product_id = @productId ORDER BY usage_date DESC, id DESC
    `, inputs);
    const transfers = await db.query(`
      SELECT t.id, CONVERT(char(10), t.transfer_date, 23) AS [date], t.quantity,
             t.source_material_lot_number AS sourceMaterialLotNumber,
             t.destination_material_lot_number AS destinationMaterialLotNumber,
             t.destination_mak_lot_number AS destinationMakItemCode,
             t.destination_mak_lot_code AS destinationMakLotNumber,
             t.source_product_id AS sourceProductId, sp.name AS sourceProductName, sp.item_code AS sourceItemCode, sp.mak_item_code AS sourceMakItemCode,
             t.destination_product_id AS destinationProductId, dp.name AS destinationProductName, dp.item_code AS destinationItemCode, dp.mak_item_code AS destinationMakItemCode,
             u.display_name AS addedBy,
             CASE WHEN t.source_product_id = @productId THEN N'out' ELSE N'in' END AS direction
      FROM dbo.inventory_transfers t
      JOIN dbo.products sp ON sp.id = t.source_product_id AND sp.company_id = t.company_id
      JOIN dbo.products dp ON dp.id = t.destination_product_id AND dp.company_id = t.company_id
      LEFT JOIN dbo.app_users u ON u.id = t.added_by_user_id
      WHERE t.company_id = @companyId AND (t.source_product_id = @productId OR t.destination_product_id = @productId)
      ORDER BY t.transfer_date DESC, t.id DESC
    `, { ...inputs, companyId: [sql.Int, req.company.id] });
    const incomingTransfers = transfers.recordset.filter((row) => String(row.destinationProductId) === String(product.id))
      .map((row) => ({
        id: -Math.abs(Number(row.id)), date: row.date, quantity: row.quantity,
        materialLotNumber: row.destinationMaterialLotNumber, makReleaseNumber: null,
        transferMakLotNumber: row.destinationMakLotNumber, isTransfer: true,
        location: null, remarks: `Transfer from ${row.sourceProductName} (${row.sourceMakItemCode || row.sourceItemCode})`,
      }));
    const receivingRows = [...receiving.recordset, ...incomingTransfers]
      .sort((left, right) => right.date.localeCompare(left.date) || Number(right.id) - Number(left.id));
    res.json({ product, receiving: receivingRows, usage: usage.recordset, transfers: transfers.recordset });
  }));
  app.use('/api', (_req, res) => fail(res, 404, 'API endpoint not found.'));
  if (serveClient) {
    if (process.env.NODE_ENV === 'production' || process.argv.includes('--production')) {
      app.use(express.static(clientDirectory));
      app.get('*', (_req, res) => res.sendFile(path.join(clientDirectory, 'index.html')));
    } else app.get('/', (_req, res) => res.redirect('http://localhost:5173/'));
  }
  app.use((error, req, res, _next) => {
    console.error('Inventory API error:', req.method, req.path, error.code || error.name,
      error.number ? `SQL ${error.number}` : '');
    if (error.status === 503) return fail(res, 503, error.message);
    if (error.code === 'ETIMEOUT') return fail(res, 503, connectionFailure(error).message);
    if ([207, 208].includes(error.number)) return fail(res, 503, 'The database is missing a required table or column. Apply the latest SQL migrations and restart the app.');
    if (error.type === 'entity.parse.failed') return fail(res, 400, 'Invalid JSON request.');
    if ([2628, 8152].includes(error.number)) return fail(res, 400, 'A value exceeds the configured database field length.');
    return fail(res, 500, 'An unexpected server error occurred.');
  });
  return app;
}
