import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import {
  AppError,
  costCenterLabel,
  formatDate,
  formatMaterialDisplay,
  formatQuantity,
  type DocumentResult,
  type StockDocumentType,
} from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { DownloadPdfButton, PrintButton } from './print-button';
export const dynamic = 'force-dynamic';
const titles: Record<StockDocumentType, string> = {
  consume: 'R22 Consume Receipt',
  return: 'R22 Return Receipt',
  picklist: 'Bukti Penerimaan Picklist',
};
function rustPdfEnabled(): boolean {
  const raw = process.env.CONSUMABLES_RUST_PDF?.trim().toLowerCase();
  return !raw || !['off', '0', 'false', 'no'].includes(raw);
}
async function fetchDocumentDetail(id: string): Promise<DocumentResult> {
  const base = (process.env.PLANT_WORKER_URL || process.env.AUTH_INTERNAL_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (!base) {
    throw AppError.technical(503, 'Layanan dokumen tidak tersedia.', 'WORKER_UNAVAILABLE');
  }
  const cookie = (await headers()).get('cookie') ?? '';
  let response: Response;
  try {
    response = await fetch(`${base}/consumables/api/documents/${encodeURIComponent(id)}`, {
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw AppError.technical(503, 'Layanan dokumen tidak tersedia.', 'WORKER_UNAVAILABLE');
  }
  if (response.status === 404) notFound();
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new AppError(response.status, body.error || 'Gagal memuat bukti transaksi.', body.code);
  }
  try {
    return (await response.json()) as DocumentResult;
  } catch {
    throw AppError.technical(503, 'Layanan dokumen tidak tersedia.', 'WORKER_UNAVAILABLE');
  }
}
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params,
    identity = await pageIdentity('/consumables/documents/' + id);
  const result = await fetchDocumentDetail(id);
  const { document: d, lines } = result;
  return (
    <Shell identity={identity} active="consumables" activePath="/consumables/history">
      <div className="r22-print-actions">
        <Heading
          eyebrow="R22 · Bukti transaksi"
          breadcrumbs={[
            { label: 'Consumable Room', href: '/consumables' },
            { label: 'Riwayat material', href: `/consumables/history?document=${d.id}` },
            { label: d.number, code: true },
          ]}
          title={titles[d.type]}
          description="Dokumen final · jumlah dan identitas sesuai saat pencatatan"
        />
        <div className="form-actions">
          <DownloadPdfButton documentId={d.id} documentNumber={d.number} enabled={rustPdfEnabled()} />
          <PrintButton />
        </div>
      </div>
      <article className="panel r22-receipt">
        <header>
          <p className="fine">TQ-CMMS / Consumable Room</p>
          <h1>{titles[d.type]}</h1>
          <strong className="r22-document-number code-text">{d.number}</strong>
          <p>{formatDate(d.createdAt)}</p>
        </header>
        <dl className="stock-detail-grid">
          {[
            ['HAC/SAC / Lokasi fungsional', d.hec || d.functionalLocation || 'Belum tercatat', true],
            ['Nomor WO', d.wo || 'Tanpa WO', true],
            ['Keterangan', d.note || 'Belum tercatat', false],
            ['Peminta', d.requesterName + (d.requesterNik ? ' · ' + d.requesterNik : ''), false],
            ['Pencatat', d.actorName, false],
            ['Kanal', d.channel === 'cashier' ? 'R22 Cashier' : 'Mandiri', false],
            ...(d.sourceRef ? ([['Consume Order asal', d.sourceRef, true]] as const) : []),
            ...(d.type === 'picklist'
              ? ([
                  ...(d.reservationNo ? ([['Nomor reservasi', d.reservationNo, true]] as const) : []),
                  ...(d.equipmentNo ? ([['Nomor equipment', d.equipmentNo, true]] as const) : []),
                  ['Cost Center', costCenterLabel(d.costCenter) || 'Belum tercatat', false],
                  ['Lokasi fungsional SAP', d.functionalLocation || 'Belum tercatat', true],
                  ['Tanggal kebutuhan', d.requiredDate || 'Belum tercatat', false],
                ] as const)
              : []),
          ].map(([label, value, code]) => (
            <div key={String(label)}>
              <dt>{label}</dt>
              <dd className={code ? 'code-text' : undefined}>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="r22-receipt-table">
          <table>
            <thead>
              <tr>
                <th>No.</th>
                <th>MMID / Material</th>
                {d.type === 'picklist' && <th>Jumlah SAP</th>}
                <th>Jumlah R22</th>
                <th>Satuan</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const display = formatMaterialDisplay(l);
                return (
                  <tr key={l.id}>
                    <td>{l.lineNo}</td>
                    <td>
                      <strong>
                        <span className="code-text">{l.mmid}</span> · {display.title}
                      </strong>
                      {display.spec && <small>{display.spec}</small>}
                    </td>
                    {d.type === 'picklist' && (
                      <td>
                        {l.sapQuantity && l.sapUnit ? (
                          <>
                            {formatQuantity(l.sapQuantity)} {l.sapUnit}
                            {l.packSize && (
                              <small>
                                1 {l.sapUnit} = {formatQuantity(l.packSize)} {l.unit}
                              </small>
                            )}
                          </>
                        ) : (
                          'Input R22'
                        )}
                      </td>
                    )}
                    <td>{formatQuantity(l.quantity.replace('-', ''))}</td>
                    <td>{l.unit}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="fine">{lines.length} item tercatat pada dokumen ini.</p>
        <div className="r22-signatures">
          <div>
            Peminta<span>{d.requesterName}</span>
          </div>
          <div>
            Dicatat oleh<span>{d.actorName}</span>
          </div>
        </div>
      </article>
    </Shell>
  );
}
