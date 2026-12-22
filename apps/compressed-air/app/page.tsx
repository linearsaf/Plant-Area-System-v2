import { pageIdentity } from '@plant/server';
import { canCas, wibDate } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { DashboardView } from './dashboard-view';
export const dynamic = 'force-dynamic';
export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const identity = await pageIdentity('/compressed-air');
  const { date } = await searchParams;
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air">
      {canCas(identity, 'read') ? (
        // Heading dirender DashboardView agar pilihan tanggal berada di aksi heading (pola Bag Filter).
        <DashboardView
          initialDate={date && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= wibDate() ? date : wibDate()}
        />
      ) : (
        <>
          <Heading
            eyebrow="Utilities / Compressed Air Supply"
            breadcrumbs={[{ label: 'Compressed Air Supply' }]}
            title="Compressed Air Supply"
            description="Masalah terbuka, cadangan kompresor dan tekanan PV seluruh area dalam akses Anda."
          />
          <p className="notice error" role="alert">
            Akses aplikasi belum diberikan.
          </p>
        </>
      )}
    </Shell>
  );
}
