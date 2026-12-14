import SearchableSelect from '../../components/SearchableSelect.jsx';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import PageHeading from '../../components/PageHeading.jsx';
import HistoryTable from '../../components/HistoryTable.jsx';
import TransactionDialog from '../../components/TransactionDialog.jsx';
import TransferDialog from '../../components/TransferDialog.jsx';
import ShipmentDialog from '../../components/ShipmentDialog.jsx';
import TransferHistoryTable from '../../components/TransferHistoryTable.jsx';
import { quantity } from '../../lib/format.js';
import { sortProducts } from '../../lib/product-sort.js';
import { exportProductHistoryWorkbook } from '../../lib/product-history-workbook.js';
import { exportProductHistoryPdf } from '../../lib/product-history-pdf.js';
import { filterTransactionHistory } from '../../lib/history-search.js';
import { isFinishedGoodsType } from '../../lib/product-type.js';
import api from '../../lib/api.js';

export default function InventoryHistoryPage({ products, types = [], onSaved, user }) {
  const [params, setParams] = useSearchParams();
  const typeFilter = params.get('typeId') || '';
  const requestedProductId = params.get('productId') || '';
  const selectedProduct = products.find((product) => String(product.id) === requestedProductId);
  const selectedProductId = typeFilter && selectedProduct && String(selectedProduct.productTypeId) !== typeFilter
    ? '' : requestedProductId;
  const matchingProducts = sortProducts(products.filter((product) => !typeFilter || String(product.productTypeId) === typeFilter));
  const [history, setHistory] = useState(null);
  const [historySearch, setHistorySearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(null);
  const [transaction, setTransaction] = useState(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [shipmentOpen, setShipmentOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [success, setSuccess] = useState('');
  const [refreshWarning, setRefreshWarning] = useState('');
  const receivingRows = filterTransactionHistory(history?.receiving || [], historySearch);
  const usageRows = filterTransactionHistory(history?.usage || [], historySearch);
  const transferRows = filterTransactionHistory(history?.transfers || [], historySearch);

  useEffect(() => {
    setTransaction(null);
    setTransferOpen(false);
    setShipmentOpen(false);
    setHistorySearch('');
    setSuccess('');
    setRefreshWarning('');
  }, [selectedProductId]);

  useEffect(() => {
    let active = true;
    setHistory(null);
    setError('');
    setLoading(Boolean(selectedProductId));
    if (selectedProductId) {
      api(`/api/products/${encodeURIComponent(selectedProductId)}/history`)
        .then((data) => { if (active) setHistory(data); })
        .catch((requestError) => { if (active) setError(requestError.message); })
        .finally(() => { if (active) setLoading(false); });
    }
    return () => { active = false; };
  }, [selectedProductId, refreshKey]);

  const refreshHistory = async (kind, message) => {
    setTransaction(null);
    setTransferOpen(false);
    setShipmentOpen(false);
    setSuccess(message);
    setRefreshWarning('');
    setHistory(null);
    setLoading(true);
    setRefreshKey((key) => key + 1);
    try {
      await onSaved?.(kind);
    } catch {
      setRefreshWarning('Saved successfully, but the product catalog could not be refreshed. Refresh the page; do not repeat the operation.');
    }
  };
  const onTransactionSaved = (kind, edited = false) => refreshHistory(kind,
    `${kind === 'receiving' ? 'Receiving' : 'Usage'} transaction ${edited ? 'updated' : 'saved'}.`);
  const onTransferSaved = () => refreshHistory('transfer', 'Inventory transfer saved.');
  const onShipmentSaved = (result) => refreshHistory('shipment', result?.shippedProductCreated
    ? 'Shipment saved and a zero-stock Shipped Products item was created.'
    : 'Shipment saved to the Shipped Products log.');

  const onSelect = (id) => {
    const next = new URLSearchParams(params);
    if (id) next.set('productId', id);
    else next.delete('productId');
    setParams(next);
  };

  const onTypeSelect = (typeId) => {
    const next = new URLSearchParams(params);
    if (typeId) next.set('typeId', typeId);
    else next.delete('typeId');
    if (typeId && String(selectedProduct?.productTypeId) !== typeId) {
      next.delete('productId');
      setHistory(null);
      setError('');
      setLoading(false);
    }
    setParams(next);
  };

  const onExport = async (format) => {
    if (!history || exporting) return;
    setExporting(format);
    setError('');
    try {
      if (format === 'pdf') await exportProductHistoryPdf(history);
      else await exportProductHistoryWorkbook(history);
    } catch {
      setError('Unable to export this product’s history. Please try again.');
    } finally {
      setExporting(null);
    }
  };

  return <>
    <PageHeading eyebrow="AUDIT TRAIL" title="Inventory history"
      subtitle="Review receiving, usage, transfers, and shipments for an individual product."
      action={history && <div className="heading-actions">
        <button className="button secondary" onClick={() => onExport('xlsx')} disabled={Boolean(exporting)}>
          ⇩ {exporting === 'xlsx' ? 'Exporting…' : 'Export Excel'}</button>
        <button className="button secondary" onClick={() => onExport('pdf')} disabled={Boolean(exporting)}>
          ⇩ {exporting === 'pdf' ? 'Exporting…' : 'Export PDF'}</button>
      </div>} />
    <section className="panel history-picker" style={{ display: 'grid', gap: 12 }}>
      <label>Product type
        <SearchableSelect value={typeFilter} onChange={(event) => onTypeSelect(event.target.value)}>
          <option value="">All product types</option>{types.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
        </SearchableSelect>
      </label>
      <label>Select product
        <SearchableSelect value={selectedProductId} onChange={(event) => onSelect(event.target.value)}>
          <option value="">Choose a product</option>
          {matchingProducts.map((p) => <option key={p.id} value={p.id}>{p.makItemCode || '—'} · {p.itemCode} — {p.name} ({p.productType})</option>)}
        </SearchableSelect>
      </label>
      {selectedProductId && selectedProduct && <div className="heading-actions">
        <button type="button" className="button primary" onClick={() => setTransaction({ kind: 'receiving', productId: selectedProductId })}>Receiving</button>
        <button type="button" className="button secondary" onClick={() => setTransaction({ kind: 'usage', productId: selectedProductId })}>Usage</button>
        <button type="button" className="button secondary" onClick={() => setTransferOpen(true)}>Transfer</button>
        {isFinishedGoodsType(selectedProduct.productType) && <button type="button" className="button secondary" onClick={() => setShipmentOpen(true)}>Ship</button>}
      </div>}
    </section>
    {success && <div className="notice success" role="status">{success}</div>}
    {refreshWarning && <div className="notice error" role="alert">{refreshWarning}</div>}
    {error && <div className="notice error" role="alert">{error}</div>}
    {transaction && transaction.productId === selectedProductId && selectedProduct && <TransactionDialog
      key={`${transaction.kind}-${selectedProductId}-${transaction.row?.id || 'new'}`} kind={transaction.kind}
      product={history?.product && String(history.product.id) === selectedProductId ? history.product : selectedProduct}
      transaction={transaction.row} onClose={() => setTransaction(null)} onSaved={onTransactionSaved} />}
    {transferOpen && selectedProduct && <TransferDialog key={selectedProductId} sourceProduct={selectedProduct}
      products={products} onClose={() => setTransferOpen(false)} onSaved={onTransferSaved} />}
    {shipmentOpen && selectedProduct && <ShipmentDialog key={selectedProductId} product={selectedProduct}
      onClose={() => setShipmentOpen(false)} onSaved={onShipmentSaved} />}
    {loading ? <div className="panel empty-state" role="status">Loading inventory history…</div>
      : !history ? <div className="panel empty-state"><div className="empty-icon">◷</div>
      <strong>Select a product to view its history</strong><span>Inventory movement history will appear here.</span></div>
      : <>
        <div className="balance-banner"><div><span>Current available balance</span><strong>
          {quantity(history.product.availableBalance)} <small>{history.product.unit}</small></strong></div>
          <span className="balance-product">{history.product.productType} · {history.product.itemCode} · {history.product.name}</span></div>
        <label className="history-search">Search this product’s transactions
          <input type="search" value={historySearch} onChange={(event) => setHistorySearch(event.target.value)}
            placeholder="Material Lot number, MAK lot, location, or remarks" />
        </label>
        <HistoryTable title="Receiving history" subtitle="Materials added to inventory"
          rows={receivingRows} emptyMessage={historySearch.trim() ? 'No receiving transactions match this search.' : undefined}
          receiving isAdmin={user?.isAdmin} onEdit={(row) => setTransaction({ kind: 'receiving', productId: selectedProductId, row })} />
        <HistoryTable title="Usage history" subtitle="Materials used in production"
          rows={usageRows} emptyMessage={historySearch.trim() ? 'No usage transactions match this search.' : undefined}
          isAdmin={user?.isAdmin} onEdit={(row) => setTransaction({ kind: 'usage', productId: selectedProductId, row })} />
        <TransferHistoryTable rows={transferRows}
          emptyMessage={historySearch.trim() ? 'No transfers match this search.' : undefined} />
      </>}
  </>;
}
