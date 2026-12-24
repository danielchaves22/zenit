import { useEffect, useState } from 'react';
import { getOpenFinanceLinks, type OpenFinanceLink } from '@/lib/open-finance';

// This checks Cash permissions and local links only. Bank data is fetched on demand.
export function useCreditCardOpenFinance(enabled = true) {
  const [links, setLinks] = useState<OpenFinanceLink[]>([]);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setError(false);
    getOpenFinanceLinks(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setLinks(result.enabled ? result.links.filter((link) => link.type === 'CREDIT_CARD') : []);
      setAvailable(result.enabled);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [enabled, retry]);

  return {
    available,
    error,
    reload: () => setRetry((count) => count + 1),
    linkFor: (id: number) => links.find((link) => link.accountId === id)
  };
}
