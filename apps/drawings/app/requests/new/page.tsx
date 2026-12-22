import type { Metadata } from 'next';
import { pageIdentity } from '@plant/server';
import { canDraw } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { RequestForm } from '../../requests-ui';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Drawing Request baru',
};

export default async function Page() {
  const identity = await pageIdentity('/drawings/requests/new');
  return (
    <Shell identity={identity} active="drawings" activePath="/drawings/requests">
      <Heading
        eyebrow="Drawing Request"
        breadcrumbs={[
          { label: 'Drawing Control', href: '/drawings' },
          { label: 'Drawing Request', href: '/drawings/requests' },
          { label: 'Request baru' },
        ]}
        title="Drawing Request baru"
        description="Ajukan drawing baru. Drafting SPV meninjau lalu menugaskan ke Drafter."
      />
      {canDraw(identity, 'request.create') ? (
        <section className="panel request-form-panel">
          <RequestForm />
        </section>
      ) : (
        <p className="notice error" role="alert">
          Role Anda tidak dapat membuat Drawing Request.
        </p>
      )}
    </Shell>
  );
}
