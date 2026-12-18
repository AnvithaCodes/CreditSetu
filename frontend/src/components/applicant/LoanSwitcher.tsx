import { useEffect, useState } from "react";
import { api, type MyLoan } from "../../api";
import { useAuth } from "../../auth";
import { useSelectedLoan } from "../../lib/selectedLoan";

const STATUS: Record<string, string> = { APPROVE: "likely", REFER: "under review", REJECT: "not yet" };

export function loanLabel(loan: MyLoan): string {
  const amount = `₹${Math.round(loan.loan_amount_requested).toLocaleString("en-IN")}`;
  const title = loan.reference ?? "First application";
  return `${title} · ${amount}${loan.decision ? ` · ${STATUS[loan.decision] ?? loan.decision}` : ""}`;
}

/**
 * Switch between the applicant's loans on My result, Improve and Credit Passport. Shown only
 * when there is more than one; the choice is shared by all three pages.
 */
export function LoanSwitcher() {
  const { session } = useAuth();
  const identity = session?.id ?? null;
  const [selected, choose] = useSelectedLoan(identity);
  const [loans, setLoans] = useState<MyLoan[]>([]);
  useEffect(() => {
    if (!identity) return;
    let alive = true;
    api.myApplications().then((rows) => alive && setLoans(rows), () => undefined);
    return () => {
      alive = false;
    };
  }, [identity]);
  if (loans.length < 2) return null;
  const value = selected && loans.some((l) => l.applicant_id === selected) ? selected : loans[0].applicant_id;
  return (
    <div className="cs-loan-switcher" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", margin: "0 0 12px" }}>
      <label htmlFor="cs-loan-switcher" className="cs-caption">
        Showing loan ({loans.length} in all)
      </label>
      <select
        id="cs-loan-switcher"
        className="cs-input"
        value={value}
        onChange={(e) => choose(e.target.value === loans[0].applicant_id ? null : e.target.value)}
      >
        {loans.map((loan) => (
          <option key={loan.applicant_id} value={loan.applicant_id}>
            {loanLabel(loan)}
          </option>
        ))}
      </select>
    </div>
  );
}
