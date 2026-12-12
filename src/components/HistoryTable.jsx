import { dateLabel, quantity } from '../lib/format.js';
import { Link } from 'react-router-dom';

function historyRemarks({ remarks, packagingRunId }) {
  const prefix = `Packaging run ${packagingRunId} | `;
  return packagingRunId && remarks?.startsWith(prefix) ? `Packaging run | ${remarks.slice(prefix.length)}` : remarks || '—';
}

export default function HistoryTable({ title, subtitle, rows, receiving = false, isAdmin = false, onEdit, emptyMessage }) {
  const isShipment = (row) => row.makLotNumber === 'SHIPPED' && row.remarks === 'Shipped';
  const hasShipments = !receiving && rows.some(isShipment);
  return <section className="panel history-panel">
    <div className="panel-heading"><div><h2>{title}</h2><p>{subtitle}</p></div>
      <span className="count-pill">{rows.length} entries</span></div>
    {!rows.length ? <div className="empty-state compact"><span>{emptyMessage || `No ${receiving ? 'receiving' : 'usage'} records for this product.`}</span></div>
      : <div className="table-scroll"><table className={`history-table${receiving ? ' receiving-history-table' : ''}`} aria-label={title}>
        <colgroup>
          <col className="history-date-column" />
          {receiving && <col className="history-location-column" />}
          <col className="history-reference-column" />
          <col className="history-quantity-column" />
          <col className="history-remarks-column" />
          {isAdmin && <col className="history-actions-column" />}
        </colgroup>
        <thead><tr>
          <th scope="col">Date</th>
          {receiving && <th scope="col">Location</th>}
          <th scope="col">{receiving ? 'MAK Release / Lot Number' : hasShipments ? 'MAK lot / action' : 'MAK lot number'}</th>
          <th scope="col" className="numeric">{receiving ? 'Received quantity' : hasShipments ? 'Quantity out' : 'Used quantity'}</th>
          <th scope="col">Remarks</th>
          {isAdmin && <th scope="col">Actions</th>}
        </tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}>
          <td>{dateLabel(row.date)}</td>
          {receiving && <td>{row.location || '—'}</td>}
          <td className={`history-reference${receiving ? '' : ' code-cell'}`}>
            {(receiving ? row.isTransfer ? row.transferMakLotNumber : row.makReleaseNumber : isShipment(row) ? 'Shipped' : row.makLotNumber) || '—'}
            {row.materialLotNumber && <div className="muted-label">Material lot number: {row.materialLotNumber}</div>}
          </td>
          <td className="numeric">{quantity(row.quantity)}</td>
          <td className="history-remarks">{historyRemarks(row)}</td>
          {isAdmin && <td>{row.packagingRunId ? <Link className="button secondary" aria-label="Edit packaging run" to={`/packaging/${row.packagingRunId}/edit`}>Edit</Link>
            : !isShipment(row) && !row.isTransfer && <button type="button" className="button secondary" onClick={() => onEdit(row)}>Edit</button>}</td>}
        </tr>)}</tbody>
      </table></div>}
  </section>;
}
