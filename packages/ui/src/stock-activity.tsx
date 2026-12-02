import { formatDate, stockDocumentLabels, type StockDocument } from '@plant/contracts';
import { Icon } from './icon';
export const movementLabels = {
  opening: 'Saldo awal',
  receipt: 'Penerimaan',
  issue: 'Pemakaian',
  return: 'Return Order',
  adjustment: 'Koreksi',
} as const;
export function StockActivity({ items }: { items: StockDocument[] }) {
  return (
    <section className="panel recent-card stock-activity">
      <div className="section-head">
        <h2>Aktivitas terbaru</h2>
        <Icon name="clock" />
      </div>
      <div className="activity-scroll" tabIndex={0} role="region" aria-label="Aktivitas material terbaru">
        {!items.length ? (
          <div className="empty">
            <Icon name="clock" />
            <p>Belum ada dokumen Picklist, Consume, atau Return.</p>
          </div>
        ) : (
          items.slice(0, 8).map((d) => (
            <a
              key={d.id}
              className="activity-row stock-activity-row"
              href={`/consumables/history?document=${encodeURIComponent(d.id)}`}
            >
              <span className={`app-icon movement-icon ${d.type}`}>
                <Icon name={d.type === 'consume' ? 'issue' : 'receipt'} />
              </span>
              <span className="stock-activity-description">
                <strong className="code-text">{d.number}</strong>
                <small>
                  {stockDocumentLabels[d.type]} · <span className="code-text">{d.hec || 'R22'}</span>
                </small>
                <small title={d.requesterName}>{d.requesterName}</small>
                <small>
                  {d.actorName} · {formatDate(d.createdAt)} WIB
                </small>
              </span>
              <span className="stock-activity-value">
                <strong>
                  {d.lineCount} <small>item</small>
                </strong>
              </span>
            </a>
          ))
        )}
      </div>
      <a className="stock-history-link" href="/consumables/history">
        Lihat riwayat <Icon name="arrow" />
      </a>
    </section>
  );
}
