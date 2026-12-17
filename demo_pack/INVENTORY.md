# Where data enters CreditSetu

Every place a person can enter, import, upload or paste data, with its limits and where the rule lives.
**Import** = CSV or file import, **Paste** = pasted text, **Form** = typed into a form.

## Applicant (business owner)

| Page and route | What | Fields, limits and enums | Type | Rules in code |
|---|---|---|---|---|
| Registry → Profile (`/registry/new`) | Register an enterprise | name; size micro/small/medium/other; industry Retail/Services/Manufacturing/Food/Agriculture/Other; structure Proprietorship/Partnership/Company/Other; established (not future); employees ≥ 0; state; district; PIN `^[1-9][0-9]{5}$`; address ≤ 500; operating model physical/online/hybrid; seasonal | Form | `registry.EnterpriseInput`, `frontend/src/platform/Finance.tsx` `enterpriseFields` |
| Registry → any tab → **Import centre** | Accounts, transactions, invoices, payables, debts, assets in one CSV (`record_type` column) or one kind per file | 1–500 rows, ≤ 150,000 characters; accounts named instead of numbered (an account may be created by the same file); dates YYYY-MM-DD or DD-MM-YYYY; ₹ and commas accepted; all-or-nothing; preview first | **Import** | `src/platform_app/importer.py`, `frontend/src/platform/ImportCentre.tsx` |
| Import centre (PDF / Word) | Text and tables of a text-layer PDF or a .docx turned into CSV for correction | ≤ 2 MB; scanned pages are not read; nothing saved until the CSV previews clean | **Import** | `importer.extract_file` |
| Registry → Accounts | Account | name; institution ≤ 160; category bank/cash/wallet/other; purpose business/personal; opening balance ≥ 0; opening date | Form | `registry.AccountInput` |
| Registry → Transactions | Ledger entry | date (not future, not before the account opened); account; kind income/expense/transfer (transfer needs a different destination account with the same purpose); category ≤ 60; amount > 0, 2 decimals; method cash/upi/card/bank_transfer/other; identical entries refused | Form or **Import** | `registry.TransactionInput`, `_transaction_values` |
| Registry → Invoices / Payables | Money owed to / by the business | reference (unique per enterprise); counterparty; issued; due ≥ issued; amount > 0; paid ≤ amount | Form or **Import** | `registry.ObligationInput` |
| Registry → Debts | Existing borrowing | name; principal > 0; rate 0–100; monthly payment ≥ 0; opened. A payment above the monthly interest creates a linked loan schedule | Form or **Import** | `registry.DebtInput`, `_link_debt_to_loan` |
| Registry → Assets | Asset | name; category ≤ 60; value ≥ 0; valued on; liquid yes/no | Form or **Import** | `registry.AssetInput` |
| Registry → Files | Evidence | PDF, PNG or JPEG (checked by content), ≤ 5 MB, linked to the enterprise or a record | **Import** (upload) | `workspace_records.py` `MAX_EVIDENCE_BYTES` |
| Financing → Loans and repayments | Repayment on an own debt | loan (debt-linked only); amount > 0; date not future; reference unique per loan; total ≤ scheduled | Form | `registry.RepaymentInput`, `_repayment_writer` |
| Credit assessment (`/assessment`) | The model's seven inputs | ranges from `src/config.py` `FEATURE_META` (shown on the form) | Form | `src/api/schemas.ApplicantFeatures` |
| Credit workflow → Submit an application | Loan application | title, requested amount, term, purpose, linked assessment, template | Form | `workflow.ApplicationInput` |
| Planning lab (`/planning`) | Stress scenario | amount > 0; rate 0–100; months 1–600; income, expense ≥ 0; revenue change −1 to 1; expense change −1 to 3; investment and extra income/expense ≥ 0 | Form | `registry.SimulationInput` |
| Mudra financing (`/financing`) | Amount to screen | 1 to 10,00,00,000; repaid-Tarun checkbox | Form | `intelligence.schemes` |
| Governance → Grievances | Grievance | subject; detail | Form | `registry.create_grievance` |
| Governance → Policies and consent | Consent | policy; granted yes/no | Form | `registry` consents |
| My result → Ask for a human review | Review request note | ≤ 500 characters | Form | `src/api` review request |
| Ask Setu / Regulatory chat | Question (+ as-of date) | free text; date-scoped | Paste or type | `src/assistant`, `legal_chat.py` |
| Economic newsroom → Watchlists | Watchlist | name; keyword; category | Form | `newsroom.py` |

## Loan officer, supervisor, compliance officer, administrator

| Page | What | Limits | Type | Rules in code |
|---|---|---|---|---|
| Officer workspace | Override with reason, notes, escalation | reason required | Form | `src/api` officer routes |
| Credit workflow → Graph | Add task, add dependency, publish template (supervisor/admin) | no loops; no dependency into a started task | Form | `workflow.py` |
| Credit workflow → Task & Peer Review | Status, officer, hours, evidence note, peer review request and response | role rules on each task type | Form | `workflow.update_task` |
| Credit workflow → **Disclosure screening** | Disclosure text + document date | 25–40,000 characters | **Paste** | `document_review.ReviewInput` |
| Credit workflow → Evidence files | File on a task | PDF/PNG/JPEG ≤ 5 MB | **Import** (upload) | `workspace_records.py` |
| Loans and repayments | Loan account; repayment | as above; staff on any loan they can see | Form | `registry.LoanInput` |
| Cohort intelligence | Cohort; review note (≥ 4 characters); share with a colleague | fixed list or sector/district filter | Form | `registry.CohortInput`, `workspace_records.NoteRequest` |
| Verification map | Field visit note | | Form | `geography.py` |
| Governance → Grievances (supervisor, compliance, admin) | Response ≥ 10 characters; status | version check | Form | `registry.review_grievance` |
| Governance → Policies (compliance, admin) | Policy version | name, version, description, effective date | Form | `registry` policies |
| Governance → Staff & Access (admin) | Authorise staff for an enterprise; create staff | | Form | `core.assign_member`, `admin.py` |
| Economic newsroom | Refresh now | 2-minute cooldown | Button | `newsroom.py` |

## Researcher

| Page | What | Type |
|---|---|---|
| Model lab, Fairness lab | Settings of a replay (read-only research; nothing stored for the business) | Form |
| Simulator | `LIVE_SIM=1` on the server; seed (default 7), interval, number of events | Server setting / Form |
| Published research, evidence record | Read only | n/a |

The demo pack covers every **Import** and **Paste** row with a file, and every **Form** row the demo uses with
a value on `sheets/Data_Entry_Sheet.pdf`.
