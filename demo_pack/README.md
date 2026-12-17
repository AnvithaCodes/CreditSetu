# CreditSetu demo pack

Everything needed to run the demo without typing data by hand: two fictional enterprises as ready-to-import
CSV files, sample evidence PDFs and images, disclosure texts for screening, and printable walkthrough sheets
for each role. All of it is synthetic and marked **SAMPLE**.

## Build and check

```bash
python demo_pack/build_pack.py     # regenerates every file from seed 20261218
python demo_pack/verify_pack.py    # runs every check; prints PASS/FAIL, exits 1 on any failure
```

`verify_pack.py` uses the product's own code on a throwaway database. It runs the import centre in preview
mode and then imports, and confirms a second import is refused. It checks the six invalid rows, the Command
centre totals against the sheets, the three model scenarios (scored again) and the screening texts against
the real screening checks, and scans every file for real-looking identifiers.

## Files

| Folder | Contents |
|---|---|
| `csv/` | `sri_lakshmi_bundle.csv` and `kaveri_millets_bundle.csv`: the whole business in one import (accounts, invoices, payables, debts, assets, transactions). `transactions_*.csv`: transactions only, for an enterprise whose accounts already exist. `transactions_invalid_examples.csv` (+ README): six rows, six different errors. `*_template.csv`: empty starting points |
| `evidence/` | Four sample PDFs per enterprise: sales invoice, purchase bill, rent receipt, electricity bill. Each matches a row in the CSV |
| `images/` | A shop signboard (PNG) and a godown stock photo (JPEG), drawn, not photographed |
| `screening/` | One complete disclosure and two with deliberate gaps (see `screening/README.txt`) |
| `sheets/` | `Walkthrough_Applicant.pdf`, `Walkthrough_Officer.pdf`, `Walkthrough_Researcher.pdf`, `Data_Entry_Sheet.pdf` (values to type, and check totals) |
| `totals.json`, `scenarios.json` | The computed totals and the model's recorded answers, used by the sheets |
| `INVENTORY.md` | Every place data enters the product, by role, with its limits |

Account numbers are never needed: the import centre accepts account **names** and resolves them on the
server, including accounts created by the same file. Transfers between accounts are imported too
(`destination_account` column).

## Ten-minute minimum demo

1. **Applicant** (Try demo → Applicant). Register *Sri Lakshmi Kirana Stores*, then go to Import centre,
   choose `csv/sri_lakshmi_bundle.csv`, preview it and save. Show the Command centre totals.
2. Import `csv/transactions_invalid_examples.csv` with preview only, to show six readable errors and that
   nothing is saved.
3. Loans and repayments: record one repayment and watch the outstanding debt fall.
4. Credit workflow: submit an application. The review team is assigned automatically.
5. **Officer** (Try demo → Loan officer). Open the application, complete a task and paste
   `screening/disclosure_gap_no_grievance_contact.txt` into Disclosure screening.
6. **Researcher**. Published research and the Model page.

## Loading the pack on the hosted demo

The hosted demo reseeds its database every time the server starts, so anything imported disappears on a
restart. Import **shortly before presenting**, using the same steps as above. Saving needs
`READ_ONLY=0`; the hosted service already sets that. If a save is refused as read-only, run locally instead:

```bash
python scripts/seed_demo.py --reset && python scripts/seed_platform_demo.py --reset
python -m src.cli serve               # then open http://127.0.0.1:8000
```

## Choices made

* Account IDs are not needed. The import centre resolves account names, so no `make_demo_csv.py` was
  written to fill IDs in, and no ID column was added to the tables.
* The three score scenarios are the seeded anchor cases (DEMO-APPROVE, DEMO-DASH, DEMO-DECLINE). Their
  results in the sheets come from running the served model when the pack was built. `verify_pack.py`
  scores them again, so a retrained model that changes an outcome fails the check.
* Bank and wallet names follow the brief ("Canara Bank", "PhonePe") as labels only. No account, PIN-linked,
  GST or Udyam number appears anywhere.
* Kaveri Millets Traders is the riskier profile: a large overdue invoice, an overdue farmer payable, a term
  loan plus an unscheduled supplier credit line, and losses during the harvest months.
