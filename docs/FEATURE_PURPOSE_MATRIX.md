# CreditSetu platform: what each feature is for

Synthetic data only. The platform supports a lender's decision; it does not make one.

| Feature | Who uses it | Purpose | What it does not do |
|---|---|---|---|
| Enterprise registry | Business owner (staff read) | The business's own books: accounts, transactions, invoices, payables, debts, assets, files | Staff cannot edit an owner's books |
| Import centre | Business owner | Bring records in from CSV (PDF and Word text/tables reviewed first). Accounts may be named instead of numbered. All-or-nothing save | Does not read scanned images |
| Debts and loans | Owner and staff | A debt recorded by the owner creates a linked loan account. Repayments reduce the outstanding balance everywhere (command centre, Loans and repayments) | Changing principal, rate or payment is refused once repayments exist |
| Loan applications and workflow | Owner submits; officers, supervisors, compliance and admin act | Review of an application. The owner enters the amount, term, purpose and consent; with consent the request is scored from that amount and the enterprise's own books and appears in the officer queue and on the owner's result. Submitting assigns every active supervisor and compliance user and the least-loaded officer to the enterprise | Staff cannot see enterprises they are not assigned to (admin sees all) |
| Financing discovery (PMMY) | Owner and staff | Screen an amount against the published Mudra bands: Shishu up to Rs 50,000; Kishor above that up to Rs 5 lakh; Tarun above that up to Rs 10 lakh; Tarun Plus above that up to Rs 20 lakh after a repaid Tarun loan. Source: Ministry of Finance, PIB, 29 Oct 2024. Above Rs 20 lakh no band applies | Not an eligibility decision. Lenders decide |
| Economic newsroom | Everyone reads; staff refresh | Official public indicators (World Bank) and RBI notices, with a visible per-source refresh status. A failed source keeps the last good snapshot and says so | Never invents data. The demo server reseeds on restart |
| Grievances | Owner files; supervisor, compliance and admin review | A complaint about a decision or data, with a status, response and an internal review target of 14 days | Officers see the queue read-only |
| Policies and consent | Compliance and admin publish | Versioned policies; consent history shows the policy name and version | Applicants cannot publish |
| Roles | Everyone | The header shows the platform role. The workspace strip lists what the signed-in role can and cannot do | |

Role summary: Business owner enters and owns the books. Loan officer reviews applications assigned to them. Supervisor assigns tasks, completes decisions, reviews grievances and authorises staff for an enterprise (only an administrator creates staff accounts). Compliance officer publishes policies and reviews grievances. Administrator sees everything and manages staff.
