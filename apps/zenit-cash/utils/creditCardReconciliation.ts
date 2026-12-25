export type ReconciliationItemStatus = 'OK' | 'SIMILAR' | 'PENDING' | 'NOT_IMPORTABLE';
export type ReconciliationItemResolution =
  | 'PENDING'
  | 'IMPORTED'
  | 'LINKED_FIXED'
  | 'CONFIRMED_EXISTING'
  | 'IGNORED';

export interface ReconciliationItemProgress {
  resolution: ReconciliationItemResolution;
  resolutionData?: Record<string, unknown> | null;
}

interface ReconciliationItem {
  status: ReconciliationItemStatus;
  amount: string;
  progress?: ReconciliationItemProgress | null;
}

// Only the saved choice to keep the Cash amount settles a difference.
// A projected match can still require the user's review.
export function getKeptCashAmount({ progress }: ReconciliationItem) {
  const kept = progress?.resolutionData?.keptCashAmount;
  return progress?.resolution === 'LINKED_FIXED' && typeof kept === 'string' ? kept : null;
}

export function getDisplayedItemStatus(item: ReconciliationItem): ReconciliationItemStatus {
  if (item.progress?.resolution === 'CONFIRMED_EXISTING' || getKeptCashAmount(item) !== null) {
    return 'OK';
  }
  return item.status;
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function getAcceptedDifferenceLabel(item: ReconciliationItem) {
  const kept = getKeptCashAmount(item);
  if (kept === null) return null;
  const difference = Math.abs(Number(item.amount) - Number(kept));
  return `Valor de ${currency.format(Number(kept))} mantido no Cash. Diferença aceita de ${currency.format(difference)}.`;
}

export function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new Error('Não foi possível ler o arquivo selecionado.'));
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : fail();
    reader.onerror = fail;
    reader.onabort = fail;
    reader.readAsDataURL(file);
  });
}
