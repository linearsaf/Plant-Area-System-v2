import { notFound } from 'next/navigation';
import { WorkspaceLink } from '@plant/ui';
import { getEquipment, hasPermission, workspaceNavigation } from '@plant/contracts';
import { snapshot } from '@plant/bag-core';
import { bagPageIdentity } from '../../identity';
import BagMonitor from './monitor';
export const dynamic = 'force-dynamic';
export default async function EquipmentPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ batch?: string; age?: string; compartment?: string }>;
}) {
  const { batch = '', age, compartment } = await searchParams;
  const code = (await params).code.toUpperCase(),
    eq = getEquipment(code);
  if (!eq) notFound();
  const identity = await bagPageIdentity(`/bag-filter/equipment/${code.toLowerCase()}`);
  const initialBatch = (typeof batch === 'string' ? batch : '').slice(0, 200);
  return hasPermission(identity, 'read', code) ? (
    <BagMonitor
      key={JSON.stringify([code, initialBatch, age, compartment])}
      initialBatch={initialBatch}
      initial={await snapshot(code)}
      showPortalHome={workspaceNavigation(identity).homeHref === '/'}
      writable={hasPermission(identity, 'write', code)}
      cancellable={hasPermission(identity, 'cancel', code)}
    />
  ) : (
    <section className="panel" style={{ marginTop: 30 }}>
      <h1>Akses belum diberikan</h1>
      <p>Equipment ini berada di luar cakupan akun Anda.</p>
      <WorkspaceLink href="/bag-filter">Kembali ke Bag Filter</WorkspaceLink>
    </section>
  );
}
