import SearchableSelect from '../../components/SearchableSelect.jsx';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import PageHeading from '../../components/PageHeading.jsx';
import api from '../../lib/api.js';
import { today } from '../../lib/format.js';
import { sortProducts } from '../../lib/product-sort.js';
import { isFinishedGoodsType, packagingType, packagingTypes } from '../../lib/product-type.js';

const blankLine = (key) => ({ key, type: '', productId: '', lot: '', amount: '' });
const label = (p) => `${p.productType}: ${p.name} (${[p.makItemCode, p.itemCode].filter(Boolean).join(' / ')})`;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');

export function EditPackagingPage(props) {
  const { runId } = useParams();
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    api(`/api/packaging-runs/${encodeURIComponent(runId)}`).then((run) => { if (active) setResult({ runId, run }); })
      .catch((error) => { if (active) setResult({ runId, error: error.message }); });
    return () => { active = false; };
  }, [runId]);
  if (result?.runId !== runId) return <p role="status">Loading linked packaging run...</p>;
  if (result.error) return <div className="form-error" role="alert">{result.error}</div>;
  return <PackagingPage key={runId} {...props} original={result.run} />;
}

export default function PackagingPage({ products, companyId, onSaved, original }) {
  const [version, setVersion] = useState(0);
  const [stock, setStock] = useState(null);
  const [error, setError] = useState('');
  const [mak, setMak] = useState(original?.makLotNumber || '');
  const [finishedLot, setFinishedLot] = useState(original?.finished.materialLotNumber ?? null);
  const [destination, setDestination] = useState(String(original?.finished.productId ?? ''));
  const [amount, setAmount] = useState(String(original?.finished.quantity ?? ''));
  const [lines, setLines] = useState(() => original ? original.components.map((c) => ({ key: c.id, type: packagingType(c.productType),
    productId: String(c.productId), lot: c.materialLotNumber, amount: String(c.quantity) })) : [blankLine(0)]);
  const nextKey = useRef(1);
  const addedLine = useRef(null);
  const addLine = () => {
    const line = blankLine(nextKey.current++);
    addedLine.current = line.key;
    setLines((rows) => [...rows, line]);
  };
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState('');
  const storageKey = `packaging-pending-${companyId}`;
  const [recovered, setRecovered] = useState(() => !original && sessionStorage.getItem(storageKey));
  useEffect(() => {
    let active = true;
    api('/api/lot-inventory').then((rows) => { if (active) setStock(rows); })
      .catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [version]);
  const refresh = () => { setStock(null); setError(''); setVersion((n) => n + 1); };
  const update = (key, values) => setLines((rows) => rows.map((r) => r.key === key ? { ...r, ...values } : r));
  const sorted = sortProducts(products);
  const output = products.find((p) => String(p.id) === destination);
  const lotChoices = (id) => (stock || []).filter((r) => String(r.productId) === id && r.materialLotNumber)
    .map((r) => ({ ...r, capacity: r.availableBalance + (original?.components.find((c) => c.productId === r.productId && c.materialLotNumber === r.materialLotNumber)?.quantity ?? 0) }))
    .filter((r) => r.capacity > 0);
  const post = async (event) => {
    event.preventDefault();
    if (busy || posted || !stock) return;
    const data = new FormData(event.currentTarget);
    const components = lines.map((r) => ({ ...(original && { id: r.key }), productId: Number(r.productId), materialLotNumber: r.lot, quantity: Number(r.amount) }));
    const deductions = lines.map((r) => {
      const product = products.find((p) => String(p.id) === r.productId);
      return `Use ${r.amount} ${product.unit}: ${label(product)}, lot ${r.lot}`;
    });
    if (!window.confirm([`${original ? 'Update the existing run for' : 'Post'} MAK lot ${mak.trim()} on ${data.get('date')}?`, ...deductions,
      `Receive ${amount} ${output.unit}: ${label(output)}, lot ${(finishedLot ?? mak).trim()}, at ${data.get('location')}.`].join('\n'))) return;
    setError(''); setBusy(true);
    try {
      const runId = original?.runId || sessionStorage.getItem(storageKey) || newId();
      if (!original) sessionStorage.setItem(storageKey, runId);
      await api(original ? `/api/packaging-runs/${runId}` : '/api/packaging-runs', { method: original ? 'PUT' : 'POST', body: JSON.stringify({ runId, version: original?.version, date: data.get('date'), makLotNumber: mak, components,
        finished: { productId: Number(destination), quantity: Number(amount), materialLotNumber: finishedLot ?? mak, location: data.get('location') } }) });
      setPosted(runId);
      if (!original) sessionStorage.removeItem(storageKey);
      await onSaved();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  return <>{original ? <Link to={`/inv_history?productId=${destination}`}>Back to inventory history</Link> : <Link to="/usage">Back to single-product usage</Link>}
    <PageHeading eyebrow="INVENTORY" title={original ? 'Edit packaging run' : 'Packaging run'} subtitle={original ? `Correct the receipt and usage together. Run: ${original.runId}` : 'Use component lots and receive the actual finished quantity in one posting.'} />
    {error && <div className="form-error" role="alert">{error}</div>}
    {posted ? <section className="panel"><h2>Packaging run {original ? 'updated' : 'posted'}</h2><p>Reference: {posted}. Find the receipt and component usage in Inventory History.</p>
      <Link to="/usage">Return to usage</Link></section> : recovered ? <section className="panel"><h2>Check the previous submission</h2>
      <p>Look for run {recovered} in Inventory History before starting another run. A lost connection does not mean it failed.</p>
      <button className="button secondary" onClick={() => { sessionStorage.removeItem(storageKey); setRecovered(null); }}>I checked history; start a new run</button></section> :
      <form className="panel transaction-form-panel" onSubmit={post}><fieldset disabled={busy}>
        <h2>Finished product</h2>
        <label>Packaging date<input name="date" type="date" required defaultValue={original?.date || today()} /></label>
        <label>Shared MAK lot<input required maxLength={255} value={mak} onChange={(e) => setMak(e.target.value)} /></label>
        <label>Finished product<SearchableSelect required disabled={!!original} value={destination} onChange={(e) => setDestination(e.target.value)}><option value="">Select finished product</option>
          {sorted.filter((p) => isFinishedGoodsType(p.productType)).map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}</SearchableSelect></label>
        <label>Finished material lot<input required maxLength={255} value={finishedLot ?? mak} onChange={(e) => setFinishedLot(e.target.value)} /></label>
        <label>Receiving location<input name="location" required maxLength={50} defaultValue={original?.finished.location} /></label>
        <label>Actual finished quantity ({output?.unit || 'select product'})<input type="number" required step="any" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        {output && stock && <p>Finished product on hand: {stock.find((r) => r.productId === output.id)?.productBalance ?? 0} {output.unit}.</p>}
        <h2>Components used</h2><p>{original ? 'Enter the corrected total for each original component, not the difference. Lot limits include the quantity already used by this run.' : 'Add only what was consumed. Add another line to split usage across lots.'}</p>
        <button type="button" className="button secondary" onClick={refresh}>Refresh balances</button>
        {lines.map((r, index) => {
          const choices = sorted.filter((item) => packagingType(item.productType) === r.type);
          const p = products.find((item) => String(item.id) === r.productId);
          const lots = lotChoices(r.productId);
          const selected = lots.find((l) => l.materialLotNumber === r.lot);
          return <fieldset key={r.key} tabIndex={-1} ref={(group) => {
            if (group && addedLine.current === r.key) {
              addedLine.current = null;
              group.focus();
            }
          }}><legend>Component {index + 1}</legend>
            <label>Component type<SearchableSelect required disabled={!!original} value={r.type} onChange={(e) => update(r.key, { ...blankLine(r.key), type: e.target.value })}>
              <option value="">Select component type</option>{packagingTypes.map((type) => <option key={type} value={type}>{type}</option>)}</SearchableSelect></label>
            <label>Product<SearchableSelect required disabled={!!original || !choices.length} value={r.productId} onChange={(e) => update(r.key, { productId: e.target.value, lot: '', amount: '' })}>
              <option value="">{!r.type ? 'Select component type first' : choices.length ? 'Select product' : `No ${r.type} products`}</option>{choices.map((v) => <option key={v.id} value={v.id}>{label(v)}</option>)}</SearchableSelect></label>
            <label>Material lot<SearchableSelect required value={selected ? r.lot : ''} onChange={(e) => update(r.key, { lot: e.target.value })}>
              <option value="">{p && stock && !lots.length ? 'No named lots with stock' : 'Select material lot'}</option>
              {lots.map((l) => <option key={l.materialLotNumber} value={l.materialLotNumber} disabled={lines.some((s) => s.key !== r.key && s.productId === r.productId && s.lot === l.materialLotNumber)}>{l.materialLotNumber} ({l.availableBalance} {p?.unit} on hand{original ? `; ${l.capacity} available for run` : ''})</option>)}
            </SearchableSelect></label>
            <label>Quantity used ({p?.unit || 'select product'})<input type="number" step="any" required min="0" max={selected?.capacity} value={r.amount} onChange={(e) => update(r.key, { amount: e.target.value })} /></label>
            {!original && lines.length > 1 && <button type="button" className="button secondary" onClick={() => setLines(lines.filter((s) => s.key !== r.key))}>Remove line</button>}
          </fieldset>;
        })}
        {!original && <button type="button" className="button secondary" disabled={lines.length >= 100} onClick={addLine}>Add component lot</button>}
        <button className="button primary" disabled={!stock || !output || !(Number(amount) > 0) || lines.some((r) => !(Number(r.amount) > 0))}>{busy ? 'Saving...' : original ? 'Review and save changes' : 'Review and post run'}</button>
      </fieldset></form>}
  </>;
}
