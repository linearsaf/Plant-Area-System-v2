'use client';
import { useRef, useState } from 'react';
import { Icon, Overlay } from '@plant/ui';
import { canConsume, type Identity } from '@plant/contracts';

type TransactionShortcut = {
  href: string;
  label: string;
  description: string;
  tone: 'orange' | 'success';
  flow: 'out' | 'in';
};

export function HistoryTransactionMenu({ identity }: { identity: Identity }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const actions: TransactionShortcut[] = [
    ...(canConsume(identity, 'issue')
      ? [
          {
            href: '/consumables/consume',
            label: 'Consume Order',
            description: 'Catat pengambilan material (stok keluar)',
            tone: 'orange' as const,
            flow: 'out' as const,
          },
        ]
      : []),
    ...(canConsume(identity, 'return')
      ? [
          {
            href: '/consumables/return',
            label: 'Return Order',
            description: 'Catat pengembalian material (stok masuk)',
            tone: 'success' as const,
            flow: 'in' as const,
          },
        ]
      : []),
    ...(canConsume(identity, 'receive')
      ? [
          {
            href: '/consumables/picklist',
            label: 'Penerimaan Picklist',
            description: 'Terima material dari Picklist SAP (stok masuk)',
            tone: 'success' as const,
            flow: 'in' as const,
          },
        ]
      : []),
  ];

  if (!actions.length) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="primary r22-history-cta"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="plus" />
        <span>Catat transaksi</span>
        <Icon name="chevron" className={open ? 'chevron open' : 'chevron'} />
      </button>
      <Overlay
        open={open}
        onClose={() => setOpen(false)}
        title="Catat transaksi R22"
        kind="menu"
        placement="bottom-end"
        anchor={triggerRef}
        hideTitle
      >
        <div className="menu-list r22-transaction-menu" role="menu" aria-label="Pilih jenis transaksi">
          {actions.map((action) => (
            <a
              key={action.href}
              href={action.href}
              role="menuitem"
              className="menu-item r22-transaction-menu-item"
              onClick={() => setOpen(false)}
            >
              <span className="r22-transaction-menu-text">
                <strong>{action.label}</strong>
                <small>{action.description}</small>
              </span>
              <span className={`badge ${action.tone} r22-flow-badge`}>
                <Icon name="arrow" className={`r22-flow-icon is-${action.flow}`} />
                {action.flow === 'out' ? 'Keluar' : 'Masuk'}
              </span>
            </a>
          ))}
        </div>
      </Overlay>
    </>
  );
}
