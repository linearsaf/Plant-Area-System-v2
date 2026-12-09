import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas, wibDate } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { EquipmentView } from './equipment-view';
export const dynamic = 'force-dynamic';
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ date?: string }>;
}) {
  const { id } = await params;
  const identity = await pageIdentity(`/compressed-air/equipment/${id}`);
  if (!canCas(identity, 'read') || !/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { date } = await searchParams;
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air">
      <Heading
        eyebrow="Compressed Air Supply / Dashboard"
        title="Detail aset"
        description="Status, bacaan terverifikasi, trend, breakdown dan Watchlist satu aset."
      />
      <EquipmentView
        id={id}
        initialDate={date && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= wibDate() ? date : wibDate()}
      />
    </Shell>
  );
}
