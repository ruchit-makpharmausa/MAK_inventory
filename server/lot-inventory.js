import sql from 'mssql';
import { lotIdentity } from '../src/lib/lot-inventory.js';

// Match String.trim(), including historical whitespace-only ledger values.
const lotWhitespace = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const normalizedLot = `NULLIF(TRIM(@lotWhitespace COLLATE Latin1_General_100_BIN2 FROM material_lot_number COLLATE Latin1_General_100_BIN2) COLLATE Latin1_General_100_BIN2, N'' COLLATE Latin1_General_100_BIN2)`;
const inventorySelect = `
  WITH movements AS (
    SELECT t.product_id AS productId, ${normalizedLot} AS materialLotNumber,
           t.quantity AS received, CAST(0 AS float) AS used
    FROM dbo.receiving_transactions t JOIN dbo.products rp ON rp.id = t.product_id
    WHERE rp.company_id = @companyId
    UNION ALL
    SELECT t.product_id AS productId, ${normalizedLot} AS materialLotNumber,
           CAST(0 AS float) AS received, t.quantity AS used
    FROM dbo.usage_transactions t JOIN dbo.products up ON up.id = t.product_id
    WHERE up.company_id = @companyId
    UNION ALL
    SELECT t.source_product_id AS productId,
           NULLIF(TRIM(@lotWhitespace COLLATE Latin1_General_100_BIN2 FROM t.source_material_lot_number COLLATE Latin1_General_100_BIN2) COLLATE Latin1_General_100_BIN2, N'' COLLATE Latin1_General_100_BIN2),
           CAST(0 AS float), t.quantity
    FROM dbo.inventory_transfers t WHERE t.company_id = @companyId
    UNION ALL
    SELECT t.destination_product_id AS productId, t.destination_material_lot_number,
           t.quantity, CAST(0 AS float)
    FROM dbo.inventory_transfers t WHERE t.company_id = @companyId
  ), buckets AS (
    SELECT productId, materialLotNumber COLLATE Latin1_General_100_BIN2 AS materialLotNumber,
           SUM(received) AS totalReceived, SUM(used) AS totalUsed
    FROM movements
    GROUP BY productId, materialLotNumber COLLATE Latin1_General_100_BIN2
  )
  SELECT p.id AS productId, p.name AS productName, p.item_code AS itemCode,
         p.mak_item_code AS makItemCode, p.product_type_id AS productTypeId,
         pt.name AS productType, p.unit, b.materialLotNumber,
         b.totalReceived, b.totalUsed, b.totalReceived - b.totalUsed AS availableBalance,
         SUM(b.totalReceived - b.totalUsed) OVER (PARTITION BY b.productId) AS productBalance
  FROM buckets b JOIN dbo.products p ON p.id = b.productId
  JOIN dbo.product_types pt ON pt.id = p.product_type_id AND pt.company_id = p.company_id
  WHERE p.company_id = @companyId
  ORDER BY p.id, b.materialLotNumber COLLATE Latin1_General_100_BIN2
`;

export function mountLotInventory(app, db) {
  const route = (handler) => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);
  const fail = (res, status, message) => res.status(status).json({ error: message });
  const queryInputs = (req) => ({ lotWhitespace: [sql.NVarChar(25), lotWhitespace], companyId: [sql.Int, req.company.id] });

  app.get('/api/lot-inventory', route(async (req, res) => {
    const inputs = queryInputs(req);
    const { recordset: rows } = await db.query(inventorySelect, inputs);
    if (req.query.includeMakLots !== '1' || !rows.length) return res.json(rows);
    const { recordset: links } = await db.query(`
      SELECT DISTINCT productId, ${normalizedLot} AS materialLotNumber, makLotNumber COLLATE Latin1_General_100_BIN2 AS makLotNumber
      FROM (
        SELECT u.product_id AS productId, u.material_lot_number COLLATE Latin1_General_100_BIN2 AS material_lot_number,
               u.mak_lot_number COLLATE Latin1_General_100_BIN2 AS makLotNumber
        FROM dbo.usage_transactions u JOIN dbo.products p ON p.id = u.product_id AND p.company_id = @companyId
        UNION ALL
        SELECT r.product_id, r.material_lot_number COLLATE Latin1_General_100_BIN2, u.mak_lot_number COLLATE Latin1_General_100_BIN2
        FROM dbo.receiving_transactions r JOIN dbo.products p ON p.id = r.product_id AND p.company_id = @companyId
        JOIN dbo.usage_transactions u ON u.packaging_run_id = r.packaging_run_id
        JOIN dbo.products c ON c.id = u.product_id AND c.company_id = p.company_id
        UNION ALL
        SELECT destination_product_id, destination_material_lot_number COLLATE Latin1_General_100_BIN2, destination_mak_lot_code COLLATE Latin1_General_100_BIN2
        FROM dbo.inventory_transfers WHERE company_id = @companyId
      ) links WHERE makLotNumber IS NOT NULL`, inputs);
    const byLot = new Map();
    for (const link of links) {
      const key = lotIdentity(link.productId, link.materialLotNumber);
      if (!byLot.has(key)) byLot.set(key, []);
      byLot.get(key).push(link.makLotNumber);
    }
    res.json(rows.map((row) => ({ ...row, makLotNumbers: byLot.get(lotIdentity(row.productId, row.materialLotNumber)) || [] })));
  }));

  app.get('/api/lot-inventory/:productId/history', route(async (req, res) => {
    const productId = Number(req.params.productId);
    if (!/^[1-9]\d*$/.test(req.params.productId) || !Number.isInteger(productId) || productId > 2147483647) {
      return fail(res, 400, 'Select a valid product.');
    }
    const keys = Object.keys(req.query);
    const unassigned = keys.length === 1 && keys[0] === 'unassigned' && req.query.unassigned === '1';
    const lot = keys.length === 1 && keys[0] === 'lot' && typeof req.query.lot === 'string'
      ? req.query.lot.trim() : null;
    if (!unassigned && (!lot || lot.length > 255)) {
      return fail(res, 400, 'Specify one material lot (255 characters or fewer) or unassigned=1.');
    }
    const materialLotNumber = unassigned ? null : lot;
    const productInput = { productId: [sql.Int, productId], companyId: [sql.Int, req.company.id] };
    const productResult = await db.query(`
      SELECT p.id, p.name, p.item_code AS itemCode, p.mak_item_code AS makItemCode,
             p.product_type_id AS productTypeId, pt.name AS productType, p.unit
      FROM dbo.products p JOIN dbo.product_types pt ON pt.id = p.product_type_id AND pt.company_id = p.company_id
      WHERE p.id = @productId AND p.company_id = @companyId
    `, productInput);
    const product = productResult.recordset[0];
    if (!product) return fail(res, 404, 'Product not found.');

    const inputs = { ...productInput, lotWhitespace: [sql.NVarChar(25), lotWhitespace],
      ...(unassigned ? {} : { materialLotNumber: [sql.NVarChar(255), materialLotNumber] }) };
    const lotScope = unassigned ? `${normalizedLot} IS NULL`
      : `${normalizedLot} = @materialLotNumber COLLATE Latin1_General_100_BIN2`;
    const receiving = await db.query(`
      SELECT id, CONVERT(char(10), receiving_date, 23) AS [date], quantity, location,
             ${normalizedLot} AS materialLotNumber, mak_release_number AS makReleaseNumber, remarks, packaging_run_id AS packagingRunId
      FROM dbo.receiving_transactions
      WHERE product_id = @productId AND ${lotScope}
      ORDER BY receiving_date ASC, id ASC
    `, inputs);
    const usage = await db.query(`
      SELECT id, CONVERT(char(10), usage_date, 23) AS [date], quantity,
             ${normalizedLot} AS materialLotNumber, mak_lot_number AS makLotNumber, remarks, packaging_run_id AS packagingRunId
      FROM dbo.usage_transactions
      WHERE product_id = @productId AND ${lotScope}
      ORDER BY usage_date ASC, id ASC
    `, inputs);
    if (!receiving.recordset.length && !usage.recordset.length) return fail(res, 404, 'Material lot not found.');
    res.json({ product, materialLotNumber, receiving: receiving.recordset, usage: usage.recordset });
  }));
}
