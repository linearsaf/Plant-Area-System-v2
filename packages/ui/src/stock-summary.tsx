'use client';
import { useEffect, useState } from 'react';
import { canConsume, type Identity, type StockDashboard } from '@plant/contracts';
import { Select } from './fields';
import { Button } from './button';
import { Icon } from './icon';
import { AnimatedNumber } from './dashboard';
import { QuarterlyChart, type ChartSeries } from './quarterly-chart';
import { StockActivity, movementLabels } from './stock-activity';
const kinds = ['opening', 'picklist', 'consume', 'return', 'adjustment'] as const;
const labels = {
  opening: 'Saldo awal',
  picklist: 'Penerimaan Picklist',
  consume: 'Consume Order',
  return: 'Return Order',
  adjustment: 'Koreksi',
};
const colors = kinds.map((_, i) => `var(--series-${i + 1})`);
const series: ChartSeries[] = kinds.map((key, i) => ({
  key,
  label: labels[key],
  direction: key === 'consume' ? 'out' : key === 'adjustment' ? 'mixed' : 'in',
  color: colors[i],
  hatch: key === 'opening',
}));
const n = (value: number) => value.toLocaleString('id-ID');

type QuickAction = {
  label: string;
  sub: string;
  href: string;
  icon: 'receipt' | 'issue' | 'box' | 'clock';
};

function quickActionsFor(identity?: Identity): QuickAction[] {
  if (identity && canConsume(identity, 'receive')) {
    return [
      {
        label: 'Penerimaan Picklist',
        sub: 'Catat barang masuk dari gudang',
        href: '/consumables/picklist',
        icon: 'receipt',
      },
      {
        label: 'Consume Order',
        sub: 'Catat pengambilan material R22',
        href: '/consumables/consume',
        icon: 'issue',
      },
      {
        label: 'Cari material',
        sub: 'Periksa ketersediaan stok R22',
        href: '/consumables/stock',
        icon: 'box',
      },
    ];
  }
  if (identity && canConsume(identity, 'issue')) {
    return [
      {
        label: 'Consume Order',
        sub: 'Catat pengambilan material R22',
        href: '/consumables/consume',
        icon: 'issue',
      },
      {
        label: 'Cari material',
        sub: 'Periksa ketersediaan stok R22',
        href: '/consumables/stock',
        icon: 'box',
      },
      {
        label: 'Riwayat material',
        sub: 'Telusuri dokumen dan transaksi',
        href: '/consumables/history',
        icon: 'clock',
      },
    ];
  }
  return [
    {
      label: 'Cari material',
      sub: 'Periksa ketersediaan stok R22',
      href: '/consumables/stock',
      icon: 'box',
    },
    {
      label: 'Riwayat material',
      sub: 'Telusuri dokumen dan transaksi',
      href: '/consumables/history',
      icon: 'clock',
    },
  ];
}

export function StockSummary({ identity }: { identity?: Identity }) {
  const [year, setYear] = useState(new Date(Date.now() + 7 * 3600000).getUTCFullYear()),
    [data, setData] = useState<StockDashboard | null>(null),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0),
    [busy, setBusy] = useState(true),
    [active, setActive] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    setError('');
    setBusy(true);
    fetch(`/consumables/api/dashboard?year=${year}`, { cache: 'no-store', signal: c.signal })
      .then(async (r) => {
        if (!r.headers.get('content-type')?.includes('application/json'))
          throw Error('Ringkasan belum dapat dimuat. Silakan coba lagi.');
        const d = await r.json();
        if (!r.ok) throw Error(d.error || 'Ringkasan belum dapat dimuat.');
        if (c.signal.aborted) return;
        setData(d);
        setActive(
          d.year === d.currentYear ? Math.floor(new Date(Date.now() + 7 * 3600000).getUTCMonth() / 3) : 3,
        );
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [year, reload]);
  if (!data)
    return (
      <section className="stock-summary" aria-label="Ringkasan Consumable Room">
        {error ? (
          <div className="panel dashboard-error" role="alert">
            <Icon name="info" />
            <h2>Ringkasan belum tersedia</h2>
            <p>{error}</p>
            <Button className="secondary" onClick={() => setReload((v) => v + 1)}>
              Coba lagi
            </Button>
          </div>
        ) : (
          <div
            className="stock-loading dashboard-grid"
            role="status"
            aria-label="Memuat ringkasan Consumable Room"
          >
            <div className="dashboard-main">
              <div className="panel skeleton stock-loading-hero" />
              <div className="dashboard-row two-columns stock-loading-followups">
                <div className="panel skeleton" />
                <div className="panel skeleton" />
              </div>
            </div>
            <div className="dashboard-rail stock-rail">
              <div className="panel skeleton stock-loading-action" />
              <div className="panel skeleton stock-loading-activity" />
            </div>
            <span className="sr-only">Memuat ringkasan Consumable Room…</span>
          </div>
        )}
      </section>
    );
  const total = data.series.reduce((sum, q) => sum + kinds.reduce((v, key) => v + q[key], 0), 0);
  const counted = data.operational - data.uncounted,
    percent = data.operational ? (counted / data.operational) * 100 : 0;
  const quickActions = quickActionsFor(identity);
  const metrics = [
    {
      label: 'Material dikelola',
      value: data.operational,
      href: '/consumables/stock',
      note: 'Aktif di ruang R22',
      warn: false,
    },
    {
      label: 'Tersedia',
      value: data.available,
      href: '/consumables/stock?availability=available',
      note: 'Saldo di atas nol',
      warn: false,
    },
    {
      label: 'Stok nol',
      value: data.empty,
      href: '/consumables/stock?availability=empty',
      note: 'Saldo nol terkonfirmasi',
      warn: data.empty > 0,
    },
  ];
  const emptyNote =
    data.operational === 0
      ? 'Belum ada material di stok R22.'
      : counted === 0
        ? 'Belum ada saldo awal terkonfirmasi.'
        : data.empty === 0
          ? 'Saldo semua material yang sudah dihitung berada di atas nol.'
          : data.criticalEmpty > 0
            ? `Termasuk ${n(data.criticalEmpty)} material kritis dengan saldo nol.`
            : 'Saldo nol terkonfirmasi, perlu penerimaan atau pengadaan.';
  return (
    <section className="stock-summary" aria-label="Ringkasan Consumable Room" aria-busy={busy}>
      {error && (
        <div className="notice error stock-refresh-error" role="alert">
          <span>{error}</span>
          <Button className="secondary" onClick={() => setReload((v) => v + 1)}>
            Coba lagi
          </Button>
        </div>
      )}
      <div className="dashboard-grid stock-dashboard">
        <div className="dashboard-main">
          <section className="panel hero-chart-card">
            <div className="chart-panel">
              <div className="section-head">
                <div>
                  <h2 className="stock-chart-title">
                    Aktivitas material{' '}
                    <span className="chart-info" tabIndex={0} aria-label="Cara menghitung transaksi">
                      <Icon name="info" />
                      <span role="tooltip">
                        Order dihitung per dokumen; saldo awal dan koreksi per pencatatan. Jumlah dengan
                        satuan berbeda tidak dijumlahkan. KPI stok menunjukkan kondisi saat ini.
                        {data.legacyMovementCount > 0
                          ? ` ${n(data.legacyMovementCount)} transaksi v1 tersedia di Pergerakan stok.`
                          : ''}
                      </span>
                    </span>
                  </h2>
                  <span className="display-xl">
                    <AnimatedNumber value={total} />
                    <small> transaksi</small>
                  </span>
                </div>
                <label className="sr-label">
                  Tahun
                  <Select
                    searchable={false}
                    aria-label="Tahun transaksi stok"
                    value={year}
                    onChange={(e) => setYear(Number(e.target.value))}
                  >
                    {Array.from({ length: data.currentYear - 1999 }, (_, i) => data.currentYear - i).map(
                      (y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ),
                    )}
                  </Select>
                </label>
              </div>
              <p className="muted">Per kuartal berdasarkan waktu pencatatan (WIB).</p>
              <QuarterlyChart
                year={data.year}
                quarters={data.series.map((q) => ({
                  quarter: q.quarter,
                  values: kinds.map((key) => q[key]),
                }))}
                series={series}
                active={active}
                onSelect={setActive}
              />
              <p className="fine">
                {busy
                  ? `Memuat tahun ${year}…`
                  : data.year === data.currentYear
                    ? 'Tahun berjalan: data sampai saat ini.'
                    : `Data tahun kalender ${data.year}.`}
              </p>
            </div>
            <div className="kpi-rail">
              <p className="fine">Kondisi saat ini</p>
              {metrics.map((m) => (
                <a className="metric-block metric-block-link" key={m.label} href={m.href}>
                  <span>{m.label}</span>
                  <strong className={m.warn ? 'warning-text' : undefined}>
                    <AnimatedNumber value={m.value} />
                  </strong>
                  <small>{m.note}</small>
                </a>
              ))}
            </div>
          </section>
          <div className="dashboard-row two-columns stock-followups">
            <section className="panel">
              <div className="section-head">
                <h2>Saldo awal belum dihitung</h2>
                <Icon name="box" />
              </div>
              <p className="stock-counted">
                <strong>{n(data.uncounted)}</strong>
                <span>material menunggu hitung fisik</span>
              </p>
              <div
                className="progress-track"
                role="progressbar"
                aria-label="Saldo awal telah dihitung"
                aria-valuenow={counted}
                aria-valuemin={0}
                aria-valuemax={data.operational || 1}
                aria-valuetext={
                  data.operational
                    ? `${n(counted)} dari ${n(data.operational)} material dikelola`
                    : 'Belum ada material operasional'
                }
              >
                <i className="hatched" style={{ transform: `scaleX(${percent / 100})` }} />
              </div>
              <p className="fine">
                {data.operational
                  ? `${percent.toLocaleString('id-ID', { maximumFractionDigits: 1 })}% material dikelola telah dikonfirmasi.`
                  : 'Daftarkan material ke stok R22 untuk mulai menghitung stok.'}
              </p>
              <a
                className="stock-inline-link"
                href={
                  identity && canConsume(identity, 'manage')
                    ? '/consumables/manage?tab=inventory&availability=uncounted'
                    : '/consumables/stock?availability=uncounted'
                }
              >
                Lihat yang belum dihitung <Icon name="arrow" />
              </a>
            </section>
            <section className="panel">
              <div className="section-head">
                <h2>Perlu perhatian</h2>
                <Icon name="info" />
              </div>
              <div className="stock-attention">
                <span className="stock-attention-label">Stok nol</span>
                {counted > 0 && (
                  <p className="stock-counted stock-attention-metric">
                    <strong className={data.empty > 0 ? 'stock-warning-value' : ''}>{n(data.empty)}</strong>
                    <span>material bersaldo nol</span>
                  </p>
                )}
                <p className="fine">{emptyNote}</p>
              </div>
              <a className="stock-inline-link" href="/consumables/stock?availability=empty">
                Lihat stok nol <Icon name="arrow" />
              </a>
            </section>
          </div>
        </div>
        <aside className="dashboard-rail stock-rail" aria-label="Aksi dan aktivitas material">
          <section className="feature-widget stock-action-card stock-quick-actions">
            <div className="feature-contours" aria-hidden="true" />
            <p className="eyebrow">Aksi cepat</p>
            <div className="stock-quick-list">
              {quickActions.map((item, idx) => (
                <a
                  key={item.href}
                  className={idx === 0 ? 'primary stock-quick-row' : 'stock-quick-row'}
                  href={item.href}
                >
                  <span className="stock-quick-icon" aria-hidden="true">
                    <Icon name={item.icon} />
                  </span>
                  <span className="stock-quick-text">
                    <span className="stock-quick-label">{item.label}</span>
                    <span className="stock-quick-sub">{item.sub}</span>
                  </span>
                  <span className="stock-quick-arrow" aria-hidden="true">
                    <Icon name="arrow" />
                  </span>
                </a>
              ))}
            </div>
          </section>
          <StockActivity items={data.recent} />
        </aside>
      </div>
    </section>
  );
}
