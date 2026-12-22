'use client';
// Master aset dan threshold berbagi satu pilihan area di heading (audit M-01), agar threshold tidak
// ditambahkan untuk area lain dari yang sedang dilihat.
import { useState } from 'react';
import { Heading, Select } from '@plant/ui';
import { useUrlState } from '../cas-ui';
import { MasterList } from './master-list';
import { ThresholdPanel } from './threshold-panel';

type Area = { id: string; label: string; hasDryers: boolean };
export function MasterView({ areas, initialArea }: { areas: Area[]; initialArea: string }) {
  const [id, setId] = useState(areas.some((a) => a.id === initialArea) ? initialArea : areas[0]?.id);
  useUrlState({ area: id === areas[0]?.id ? '' : (id ?? '') });
  const area = areas.find((a) => a.id === id);
  return (
    <>
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        breadcrumbs={[{ label: 'Compressed Air Supply', href: '/compressed-air' }, { label: 'Master aset' }]}
        title="Master aset"
        description="Kompresor, air dryer, pressure vessel, dan batas parameter per area. Setelah masa pakai aset diakhiri, riwayat inspeksinya tetap tersedia."
      >
        <div className="heading-actions">
          <label className="cas-heading-field">
            Area
            <Select value={id} onChange={(e) => setId(e.target.value)}>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </Select>
          </label>
        </div>
      </Heading>
      {area && (
        <div className="cas-board">
          <MasterList area={area.id} />
          <ThresholdPanel area={area} />
        </div>
      )}
    </>
  );
}
