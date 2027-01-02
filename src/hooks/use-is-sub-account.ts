'use client';

import { useEffect, useState } from 'react';

import { useAuth } from '@/hooks/use-auth';

/** True while a client's sub-account is the open business. Re-checked when the business changes. */
export function useIsSubAccount(): boolean {
  const { account } = useAuth();
  const accountId = account?.id;
  const [state, setState] = useState<{ accountId?: string; value: boolean }>({ value: false });

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    fetch('/api/account/kind', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { isSubAccount: false }))
      .then((d: { isSubAccount?: boolean }) => {
        if (!cancelled) setState({ accountId, value: d.isSubAccount === true });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  // A result for another business is stale until the new one arrives.
  return state.accountId === accountId && state.value;
}
