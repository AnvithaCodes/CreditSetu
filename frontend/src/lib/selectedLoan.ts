import { useCallback, useEffect, useState } from "react";

/**
 * Which of the applicant's loans My result, Improve and Credit Passport show. Kept for the
 * browser tab (sessionStorage) and shared live between the pages; null means "the newest".
 */
const EVENT = "cs-selected-loan";
const key = (identity: string) => `cs.selectedLoan.${identity}`;

export function readSelectedLoan(identity: string | null): string | null {
  if (!identity) return null;
  try {
    return sessionStorage.getItem(key(identity));
  } catch {
    return null;
  }
}

export function useSelectedLoan(identity: string | null): [string | null, (id: string | null) => void] {
  const [selected, setSelected] = useState<string | null>(() => readSelectedLoan(identity));
  useEffect(() => {
    setSelected(readSelectedLoan(identity));
    const sync = () => setSelected(readSelectedLoan(identity));
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, [identity]);
  const choose = useCallback(
    (id: string | null) => {
      if (!identity) return;
      try {
        if (id) sessionStorage.setItem(key(identity), id);
        else sessionStorage.removeItem(key(identity));
      } catch {
        /* storage unavailable: the choice lasts for this page only */
      }
      setSelected(id);
      window.dispatchEvent(new Event(EVENT));
    },
    [identity],
  );
  return [selected, choose];
}

/** The application cache key: the newest loan keeps the plain account id (Home shares it). */
export function loanCacheKey(identity: string | null, loan: string | null): string | null {
  return identity && loan ? `${identity}#${loan}` : identity;
}
