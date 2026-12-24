import React from 'react';
import type { BankItem } from '@/lib/bank-reconciliation';

export default function BankOpenFinanceSource({ item }: { item: BankItem }) {
  if (!item.openFinance) return null;
  const { category, merchant, descriptionRaw } = item.openFinance;
  return <div className="mt-1 break-words text-xs text-text-muted">
    <p>Open Finance{merchant && ` · ${merchant}`}</p>
    {descriptionRaw && descriptionRaw !== item.description && <p>Original do banco · {descriptionRaw}</p>}
    {category && <p>Categoria externa · {category}</p>}
  </div>;
}
