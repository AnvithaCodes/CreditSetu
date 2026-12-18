"""Build the CreditSetu demo pack: CSV imports, sample evidence, screening texts, images and the
printable walkthrough sheets. Deterministic: the same seed always gives the same files.

    python demo_pack/build_pack.py          # writes into demo_pack/
    python demo_pack/verify_pack.py         # checks every file against the real import code

Everything is fictional and marked SAMPLE. Scores in the sheets come from running the served model.
"""
from __future__ import annotations

import csv
import io
import json
import sys
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT))

import story  # noqa: E402

SAMPLE = "SAMPLE: fictional, for demonstration only"
CSV_DIR, EVIDENCE_DIR, SCREEN_DIR, IMAGE_DIR, SHEET_DIR = (HERE / n for n in ("csv", "evidence", "screening", "images", "sheets"))

# The import centre's columns, in its own order (src/platform_app/importer.py COLUMNS).
BUNDLE_COLUMNS = ["record_type", "name", "institution", "category", "purpose", "opening_balance", "opening_date",
                  "active", "posted_on", "account", "kind", "amount", "counterparty", "method", "description",
                  "destination_account", "recurring", "reconciled", "reference", "issued_on", "due_on",
                  "paid_amount", "principal", "annual_rate", "monthly_payment", "opened_on", "value", "valued_on",
                  "liquid"]
TXN_COLUMNS = ["posted_on", "account", "kind", "category", "amount", "counterparty", "method", "description",
               "destination_account", "recurring", "reconciled"]


def write_csv(path: Path, columns: list[str], rows: list[dict]) -> None:
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=columns, extrasaction="raise", lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow({c: row.get(c, "") for c in columns})
    path.write_text(out.getvalue(), encoding="utf-8", newline="")


def bundle_rows(ent: story.Enterprise) -> list[dict]:
    rows = [{"record_type": "accounts", "name": a.name, "institution": a.institution, "category": a.category,
             "purpose": a.purpose, "opening_balance": a.opening_balance, "opening_date": a.opening_date,
             "active": "true"} for a in ent.accounts]
    rows += [{"record_type": "invoices", **i} for i in ent.invoices]
    rows += [{"record_type": "payables", **p} for p in ent.payables]
    rows += [{"record_type": "debts", **d} for d in ent.debts]
    rows += [{"record_type": "assets", "name": a["name"], "category": a["category"], "value": a["value"],
              "valued_on": a["valued_on"], "liquid": a["liquid"]} for a in ent.assets]
    rows += [{"record_type": "transactions", **t} for t in ent.transactions]
    return rows


INVALID = [
    # (why it fails, row)
    ("date in the future", {"posted_on": "2027-01-05", "account": story.SL_CASH, "kind": "income", "category": "Sales",
                            "amount": 5000, "counterparty": "Walk-in customers", "method": "cash"}),
    ("amount is zero", {"posted_on": "2026-12-12", "account": story.SL_CASH, "kind": "income", "category": "Sales",
                        "amount": 0, "counterparty": "Walk-in customers", "method": "cash"}),
    ("kind is not income, expense or transfer", {"posted_on": "2026-12-12", "account": story.SL_CASH, "kind": "refund",
                                                  "category": "Sales", "amount": 450, "method": "cash"}),
    ("date before the account was opened (2026-04-01)", {"posted_on": "2026-03-20", "account": story.SL_CASH,
                                                         "kind": "expense", "category": "Transport", "amount": 600,
                                                         "method": "cash"}),
    ("identical to an entry already imported", None),             # filled with the first real transaction
    ("no account with this name in the enterprise", {"posted_on": "2026-12-12", "account": "Old Savings Account",
                                                      "kind": "expense", "category": "Stock purchase", "amount": 2000,
                                                      "method": "cash"}),
]

SCREENING = {
    "disclosure_complete.txt": (
        "Passes all four checks: Key Facts Statement, APR, cooling-off period and a grievance contact.",
        "KEY FACTS STATEMENT (SAMPLE, fictional lender: Example Lender)\n"
        "Loan amount: Rs 1,00,000. Tenure: 24 months. Instalment: Rs 4,700 per month.\n"
        "Annual Percentage Rate (APR): 16.4% per annum, including all fees and charges.\n"
        "Processing fee: Rs 1,000, included in the APR above. No other charges apply.\n"
        "Cooling-off period: you may exit this loan within 3 days of disbursal by repaying the principal "
        "and the proportionate APR, with no penalty.\n"
        "Grievance redressal: our Grievance Redressal Officer can be reached through the contact details "
        "printed on your loan account page. If your complaint is not resolved in 30 days you may approach "
        "the RBI Ombudsman.\n"),
    "disclosure_gap_no_apr_no_cooling_off.txt": (
        "Deliberate gaps: no annual percentage rate and no cooling-off period. KFS and grievance contact are present.",
        "KEY FACTS STATEMENT (SAMPLE, fictional lender: Example Lender)\n"
        "Loan amount: Rs 1,00,000. Tenure: 24 months. Instalment: Rs 4,700 per month.\n"
        "Interest: 1.2% per month on the reducing balance. A processing fee is charged separately.\n"
        "Grievance redressal: write to our Grievance Redressal Officer using the contact details on your "
        "loan account page.\n"),
    "disclosure_gap_no_grievance_contact.txt": (
        "Deliberate gap: no grievance contact. KFS, APR and cooling-off period are present.",
        "KEY FACTS STATEMENT (SAMPLE, fictional lender: Example Lender)\n"
        "Loan amount: Rs 50,000. Tenure: 12 months. Instalment: Rs 4,600 per month.\n"
        "Annual Percentage Rate (APR): 19.8% per annum, including all fees and charges.\n"
        "Cooling-off period: 3 days from disbursal, with no penalty for exiting.\n"
        "For questions about your loan, visit the branch during business hours.\n"),
}


# ------------------------------------------------------------------ PDFs (reportlab)

def _pdf_tools():
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    return colors, A4, ParagraphStyle, getSampleStyleSheet, mm, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def make_pdf(path: Path, title: str, blocks: list, subtitle: str = "") -> None:
    colors, A4, ParagraphStyle, styles_fn, mm, KeepTogether, Paragraph, Doc, Spacer, Table, TableStyle = _pdf_tools()
    styles = styles_fn()
    body = ParagraphStyle("body", parent=styles["BodyText"], fontName="Helvetica", fontSize=9.5, leading=13)
    small = ParagraphStyle("small", parent=body, fontSize=8.5, leading=11)
    h1 = ParagraphStyle("h1", parent=styles["Heading1"], fontName="Helvetica-Bold", fontSize=16, spaceAfter=4)
    h2 = ParagraphStyle("h2", parent=styles["Heading2"], fontName="Helvetica-Bold", fontSize=11.5, spaceBefore=8, spaceAfter=4)

    def frame(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(colors.HexColor("#444444"))
        canvas.drawString(18 * mm, A4[1] - 12 * mm, "CreditSetu demo pack")
        canvas.drawRightString(A4[0] - 18 * mm, A4[1] - 12 * mm, SAMPLE)
        canvas.drawString(18 * mm, 10 * mm, SAMPLE)
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, f"Page {doc.page}")
        canvas.restoreState()

    flow = [Paragraph(title, h1)]
    if subtitle:
        flow += [Paragraph(subtitle, small), Spacer(1, 4)]
    for kind, content in blocks:
        if kind == "h":
            flow.append(Paragraph(content, h2))
        elif kind == "p":
            flow.append(Paragraph(content, body))
        elif kind == "box":
            heading, lines = content
            cell = [Paragraph(f"<b>{heading}</b>", body)] + [Paragraph("• " + line, small) for line in lines]
            box = Table([[cell]], colWidths=[174 * mm])
            box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.8, colors.black),
                                     ("LEFTPADDING", (0, 0), (-1, -1), 6), ("TOPPADDING", (0, 0), (-1, -1), 4),
                                     ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
            flow += [Spacer(1, 4), KeepTogether(box)]
        elif kind == "table":
            header, rows, widths = content
            data = [[Paragraph(f"<b>{h}</b>", small) for h in header]] + \
                   [[Paragraph(str(c), small) for c in row] for row in rows]
            table = Table(data, colWidths=[w * mm for w in widths], repeatRows=1)
            table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#888888")),
                                       ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8E8E8")),
                                       ("VALIGN", (0, 0), (-1, -1), "TOP")]))
            flow += [Spacer(1, 2), table, Spacer(1, 4)]
    doc = Doc(str(path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=20 * mm, bottomMargin=18 * mm,
              title=title, author="CreditSetu demo team", subject=SAMPLE)
    doc.build(flow, onFirstPage=frame, onLaterPages=frame)


def rupees(value) -> str:
    value = int(round(value))
    sign, value = ("-" if value < 0 else ""), abs(value)
    s = str(value)
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        s = ",".join(groups) + "," + tail
    return f"{sign}Rs {s}"


def evidence_pdfs(ent: story.Enterprise) -> list[str]:
    name = ent.profile["name"]
    made = []
    inv = ent.invoices[1] if len(ent.invoices) > 1 else ent.invoices[0]
    pay = ent.payables[0]
    rent = next(t for t in reversed(ent.transactions) if t["category"] == "Rent")
    power = next(t for t in reversed(ent.transactions) if t["category"] == "Electricity")
    docs = {
        "sales_invoice": (f"Sales invoice {inv['reference']}", [
            ("p", f"<b>From:</b> {name}, {ent.profile['district']} (fictional)<br/><b>To:</b> {inv['counterparty']} (fictional)"),
            ("table", (["Reference", "Issued", "Due", "Amount", "Paid so far"],
                       [[inv["reference"], inv["issued_on"], inv["due_on"], rupees(inv["amount"]), rupees(inv["paid_amount"])]],
                       [34, 30, 30, 40, 40])),
            ("p", inv["description"] + ". Matches the invoice row of the same reference in the import CSV.")]),
        "purchase_bill": (f"Purchase bill {pay['reference']}", [
            ("p", f"<b>Supplier:</b> {pay['counterparty']} (fictional)<br/><b>Buyer:</b> {name}"),
            ("table", (["Reference", "Issued", "Due", "Amount", "Paid so far"],
                       [[pay["reference"], pay["issued_on"], pay["due_on"], rupees(pay["amount"]), rupees(pay["paid_amount"])]],
                       [34, 30, 30, 40, 40])),
            ("p", pay["description"] + ". Matches the payable row of the same reference in the import CSV.")]),
        "rent_receipt": (f"Rent receipt, {rent['posted_on'][:7]}", [
            ("p", f"Received from {name} the sum of {rupees(rent['amount'])} as {rent['description'].lower()} "
                  f"for {rent['posted_on'][:7]}, paid on {rent['posted_on']} by bank transfer."),
            ("p", f"Received by: {rent['counterparty']} (fictional). Matches the rent transaction of that date.")]),
        "utility_bill": (f"Electricity bill, {power['posted_on'][:7]}", [
            ("p", f"<b>Customer:</b> {name}<br/><b>Supplier:</b> electricity supply company (generic, fictional)"),
            ("table", (["Billing month", "Paid on", "Amount", "Paid by"],
                       [[power["posted_on"][:7], power["posted_on"], rupees(power["amount"]), power["method"].upper()]],
                       [40, 40, 40, 40])),
            ("p", "Matches the electricity transaction of that date. Not an official bill format.")]),
    }
    for slug, (title, blocks) in docs.items():
        path = EVIDENCE_DIR / f"{ent.key}_{slug}.pdf"
        make_pdf(path, title, blocks, subtitle=f"{name}. {SAMPLE}.")
        made.append(path.name)
    return made


def images() -> list[str]:
    from PIL import Image, ImageDraw, ImageFont
    try:
        big, small = ImageFont.truetype("arial.ttf", 54), ImageFont.truetype("arial.ttf", 24)
    except OSError:
        big = small = ImageFont.load_default()
    board = Image.new("RGB", (1200, 500), (250, 246, 236))
    d = ImageDraw.Draw(board)
    d.rectangle([30, 30, 1170, 470], outline=(120, 40, 20), width=8)
    d.rectangle([60, 70, 1140, 330], fill=(170, 40, 30))
    d.text((600, 160), "SRI LAKSHMI", font=big, fill=(255, 240, 200), anchor="mm")
    d.text((600, 250), "KIRANA STORES", font=big, fill=(255, 240, 200), anchor="mm")
    d.text((600, 380), "Groceries · Household · Dairy", font=small, fill=(60, 40, 30), anchor="mm")
    d.text((600, 435), "SAMPLE IMAGE, fictional shop signboard for demonstration", font=small, fill=(90, 90, 90), anchor="mm")
    board.save(IMAGE_DIR / "sri_lakshmi_signboard.png", optimize=True)

    shelf = Image.new("RGB", (1200, 800), (236, 232, 224))
    d = ImageDraw.Draw(shelf)
    for row, y in enumerate((120, 340, 560)):
        d.rectangle([60, y + 150, 1140, y + 170], fill=(110, 80, 50))
        for i in range(9):
            x = 80 + i * 118
            shade = (200 - row * 25, 160 - i * 6, 80 + row * 30)
            d.rectangle([x, y + 30, x + 100, y + 150], fill=shade, outline=(80, 60, 40), width=3)
            d.text((x + 50, y + 90), ["RAGI", "JOWAR", "BAJRA"][row], font=small, fill=(30, 30, 30), anchor="mm")
    d.text((600, 60), "Kaveri Millets Traders: godown stock (SAMPLE IMAGE, fictional)", font=small, fill=(40, 40, 40), anchor="mm")
    shelf.save(IMAGE_DIR / "kaveri_godown_stock.jpg", quality=85)
    return ["sri_lakshmi_signboard.png", "kaveri_godown_stock.jpg"]


# ------------------------------------------------------------------ model scenarios

def scenarios() -> list[dict]:
    """Run the served model on the three seeded anchor profiles and record what it said."""
    from src.api.service import get_service
    from src.demo_seed import PROFILES
    service = get_service()
    out = []
    for reference, _, features in PROFILES[:3]:
        inputs = {k: v for k, v in features.items() if k != "age"}
        result = service.score(inputs)
        out.append({"reference": reference, "inputs": inputs, "decision": result["decision"],
                    "probability": round(float(result["probability"]), 4), "thresholds": result["thresholds"],
                    "model_version": result["model_version"]})
    return out


# ------------------------------------------------------------------ walkthrough sheets

def sheets(ents: list[story.Enterprise], totals: dict, runs: list[dict], files: dict) -> list[str]:
    sl, km = ents
    tsl, tkm = totals[sl.key], totals[km.key]
    columns = ["DEMO-APPROVE", "DEMO-DASH", "DEMO-DECLINE"]          # same order as the table headers
    runs = sorted(runs, key=lambda r: columns.index(r["reference"]))
    labels = {"recharge_interval_cv": "Recharge regularity (CV)", "transaction_frequency": "Transactions per month",
              "transaction_amount_stability": "Amount stability (CV)", "inventory_turnover_sim": "Inventory turns per year",
              "digital_engagement_score": "Digital engagement (0-1)", "loan_amount_requested": "Loan amount requested (Rs)",
              "business_vintage_months": "Business age (months)"}
    score_rows = [[labels[k]] + [f"{r['inputs'][k]:g}" for r in runs] for k in labels]
    score_rows.append(["Model result (run on build)"] + [f"{r['decision']} ({r['probability']:.3f})" for r in runs])
    thresholds = runs[0]["thresholds"]
    check_rows = lambda t: [  # noqa: E731
        ["Transactions in the file", t["transactions"], "of which transfers", t["transfers"]],
        ["Opening balances", rupees(t["opening_balances"]), "Income (Apr-Dec)", rupees(t["income"])],
        ["Expense (Apr-Dec)", rupees(t["expense"]), "Net cash flow", rupees(t["net"])],
        ["Cash balance", rupees(t["cash_balance"]), "Invoices due", rupees(t["invoices_due"])],
        ["Payables due", rupees(t["payables_due"]), "Debt principal recorded", rupees(t["debt_recorded"])],
    ]
    made = []

    records = tsl["transactions"] + len(sl.accounts) + len(sl.invoices) + len(sl.payables) + len(sl.debts) + len(sl.assets)
    make_pdf(SHEET_DIR / "Walkthrough_Applicant.pdf", "Walkthrough: applicant (business owner)", [
        ("p", "Open <b>/staff</b>, switch on <b>Try demo</b> and choose <b>Asha Verma (Applicant)</b>. No password is needed. "
              "Everything below is under <b>My business</b> in the left menu. Time budget: 10 minutes."),
        ("h", "1. Register the enterprise (1 min, form)"),
        ("p", "My business → Enterprise Registry → Profile → <b>+ Add new enterprise</b>. Type the Sri Lakshmi values "
              "from the Data Entry Sheet, section A, and save. Then pick Sri Lakshmi in the Enterprise box at the top."),
        ("h", "2. Import the whole business in one file (2 min, CSV)"),
        ("p", f"Still in Enterprise Registry, open the <b>Accounts</b> tab and scroll to <b>Import centre</b>. Set 'What does this "
              f"file hold?' to <b>Several kinds</b>, choose <b>csv/{files['sl_bundle']}</b>, press <b>Preview import</b>. "
              f"Expected: 'Ready to save: 3 accounts, 1 debts, 3 assets, 3 invoices, 2 payables, {tsl['transactions']} transactions' "
              f"({records} records) and no rows needing attention. Press <b>Save</b>."),
        ("p", f"My business → Enterprise Registry: the Command centre figures (Lending → Command centre for staff) should read "
              f"income {rupees(tsl['income'])}, expense {rupees(tsl['expense'])}, net {rupees(tsl['net'])}, cash balance "
              f"{rupees(tsl['cash_balance'])}, debt outstanding {rupees(tsl['debt_recorded'])}."),
        ("h", "3. Show validation (1 min, CSV)"),
        ("p", f"Import centre → 'What does this file hold?' = Transactions → <b>csv/{files['invalid']}</b> → Preview. "
              "Expected: 6 rows need attention, lines 2 to 7, one reason each (future date, zero amount, unknown kind, "
              "before the account opened, already in the ledger, no such account). Save stays disabled; nothing is saved. "
              "Previewing the bundle again now refuses it too: the accounts and invoices already exist."),
        ("h", "4. Debt and repayment (1 min, form)"),
        ("p", "My business → Financing → Loans and repayments. The imported loan already has a schedule. Under "
              "'Record a repayment on one of your debts' enter 6800, today's date, reference <b>UPI-DEMO-001</b>. "
              "Outstanding principal drops at once. Saving the same reference again is refused."),
        ("h", "5. Evidence (1 min, files)"),
        ("p", f"Enterprise Registry → Files: upload <b>evidence/{sl.key}_sales_invoice.pdf</b> and "
              "<b>images/sri_lakshmi_signboard.png</b>. Each shows its size and SHA-256 fingerprint."),
        ("h", "6. Request a loan (1 min, form)"),
        ("p", "My business → <b>Applications</b> → Request a loan: title 'Diwali stock top-up', amount 75000 (the model "
              "covers ₹5,000 to ₹1,50,000), term 12, purpose 'Festival stock', tick the consent box → <b>Submit application</b>. "
              "Expected: 'Scored and sent to the bank' with an estimate, and how it was scored: amount from the form, business "
              "age from the profile, activity from the bank and wallet records you imported. My result now shows this request "
              "(loan asked for ₹75,000), the request is in the officer Queue, and the bank's supervisor, compliance officer "
              "and one loan officer can see Sri Lakshmi."),
        ("h", "7. Requests and consent (1 min, form)"),
        ("p", "My business → <b>Requests</b>: subject 'Score explanation', detail 'Please explain why my application was "
              "referred.' → Submit grievance. In Policies and consent pick the policy, tick Grant consent, record it."),
        ("h", "8. Result, Improve, Passport, Ask Setu (2 min)"),
        ("p", "My result shows the latest scored request: after step 6 that is 'Diwali stock top-up' (loan asked for: Rs 75,000); before it, Asha's seeded refer case (Rs 55,000). Open Improve and "
              "Credit Passport. Ask Setu: 'How much loan did I ask for?' and 'What must a Key Fact Statement include?'."),
        ("box", ("What can go wrong", [
            "Preview says 'an account called ... already exists': the bundle was imported before. That is the duplicate check working.",
            "Save is disabled: preview first; Save only unlocks when every row is valid.",
            "Import centre is not on Profile or Files: open Accounts (or any record tab).",
            "On the hosted demo, data you add disappears when the server restarts. Import just before presenting."])),
    ], subtitle=SAMPLE)
    made.append("Walkthrough_Applicant.pdf")

    make_pdf(SHEET_DIR / "Walkthrough_Officer.pdf", "Walkthrough: loan officer, supervisor, compliance, administrator", [
        ("p", "Open <b>/staff</b> with <b>Try demo</b> on. Loan officer: <b>Rohan Iyer</b>. The three governance buttons: "
              "<b>Admin (AD-100)</b>, <b>Supervisor (SP-101)</b>, <b>Compliance (CM-102)</b>. The strip at the top of each "
              "workspace page says what the role can and cannot do. Do the applicant sheet first. Time budget: 12 minutes."),
        ("h", "1. Loan officer: the case arrived (1 min)"),
        ("p", "Queue: 'Diwali stock top-up · Sri Lakshmi Kirana Stores' is at the top with the model's decision. "
              "Lending → Registry: Sri Lakshmi is in the Enterprise list without anyone assigning it. Lending → Workflow → "
              "the application shows 'open it in the Queue', which opens the same case."),
        ("h", "2. Loan officer: queue and override (2 min, form)"),
        ("p", "Queue → open Asha's referred case (DEMO-DASH). Override with a reason, e.g. 'Regular UPI receipts for 9 "
              "months; recommend approve with a smaller limit'. An override without a reason is refused."),
        ("h", "3. Loan officer: score the three scenarios (2 min, form)"),
        ("p", "Lending → Assessment: enter each column and score. Recorded when this pack was built "
              f"(approve from {thresholds['approve']}, refer from {thresholds['refer']}):"),
        ("table", (["Input", "Approve case", "Refer case (Asha)", "Reject case"], score_rows, [52, 40, 42, 40])),
        ("h", "4. Workflow, across roles (4 min, form)"),
        ("p", "Lending → Workflow → Sri Lakshmi → 'Diwali stock top-up'. <b>Rohan</b>: open Task & Peer Review and pick "
              "<b>Application received</b> in the Task box (or click that node on the Graph). Leave Title as it is; set Status "
              "to Completed, evidence note 'Form and ID checked' → Save record. Stage board moves it to Completed; Activity "
              "shows 'Rohan Iyer, Loan officer'. Work down the arrows the same way: Financial validation, Document "
              "verification, Credit assessment. A task whose earlier tasks are still open says 'Complete all prerequisite "
              "tasks first'. <b>Compliance (CM-102)</b>: then complete 'Compliance review'. <b>Supervisor (SP-101)</b>: "
              "complete 'Human review complete', reassign a task and publish the layout as a template."),
        ("h", "5. Compliance: disclosure screening and grievance (2 min, pasted text)"),
        ("table", (["File", "Expected result"], [[f"screening/{n}", why] for n, (why, _) in SCREENING.items()], [70, 104])),
        ("p", "Workflow → select a task → Disclosure Screening, document date 2026-11-01, paste each file, Screen. Record a "
              "finding on a row. Then Governance → Policies (grievances): open Asha's 'Score explanation', write a response "
              "of 10 or more characters, set Resolved. Asha sees the answer under My business → Requests."),
        ("h", "6. Analyse (1 min, form)"),
        ("p", "Analyse → Cohorts: dynamic cohort, sector 'Retail', district 'Bengaluru Urban'; share it with a colleague by "
              "name. Analyse → Portfolio: Asha's repayment and the outstanding principal. Analyse → Planning: a 75000 loan "
              "at 12% for 12 months with revenue −0.2 and expense 0.1; read the sentence under the result."),
        ("h", "7. Administrator (1 min)"),
        ("p", "<b>Admin (AD-100)</b>: sees every enterprise. Governance → Settings / Staff & Access authorises staff for an "
              "enterprise. Governance → Data Explorer. Regulatory and news → Intelligence → Refresh now: each source says "
              "Updated or Not updated with the reason."),
        ("box", ("What can go wrong", [
            "Rohan does not see Sri Lakshmi: the application went to another officer (the one with the fewest cases). Authorise him as the administrator.",
            "'A supervisor must complete this task': the decision task needs the supervisor account. That is the rule, not a fault.",
            "'Complete all prerequisite tasks first': you picked a later task; finish the tasks the arrows point from. Never type a task name into Title: that renames the task.",
            "'Record the requested peer review first': the peer reviewer has to answer before completion.",
            "Refresh shows 'Not updated': the official site refused or timed out; the saved notices are kept and the page says so."])),
    ], subtitle=SAMPLE)
    made.append("Walkthrough_Officer.pdf")

    make_pdf(SHEET_DIR / "Walkthrough_Researcher.pdf", "Walkthrough: researcher", [
        ("p", "Sign in with <b>Try demo → Researcher</b> (Dr. Meera Nair). Read-only research views; nothing to import. "
              "Time budget: 8 minutes."),
        ("h", "1. Published results (2 min)"),
        ("p", "Research → Published research and the Model page: thresholds, calibration and fairness tables. "
              "All results are on synthetic data."),
        ("h", "2. Model lab and fairness lab (3 min, form)"),
        ("p", "Model lab: keep the default settings and run; note the approve and refer lines "
              f"({thresholds['approve']} and {thresholds['refer']} for the served model). Fairness lab: replay the default scenario."),
        ("h", "3. Simulator (2 min, server setting)"),
        ("p", "Only when the server runs with LIVE_SIM=1. Seed 7 replays the same simulated applications every time."),
        ("h", "4. Evidence record (1 min)"),
        ("p", "Open a case's evidence record and its hash chain; the ledger verifies end to end."),
        ("box", ("What can go wrong", [
            "Simulator controls missing: LIVE_SIM is off on this server.",
            "Researchers have no business workspace: registry, workflow and grievance pages are staff and applicant tools."])),
    ], subtitle=SAMPLE)
    made.append("Walkthrough_Researcher.pdf")

    profile_rows = lambda e: [[k.replace("_", " "), str(v)] for k, v in e.profile.items()]  # noqa: E731
    make_pdf(SHEET_DIR / "Data_Entry_Sheet.pdf", "Data entry sheet and check totals", [
        ("p", "Values to type by hand, in this order. Everything else comes from the CSV files."),
        ("h", "A. Enterprise profile: Sri Lakshmi Kirana Stores (Registry → Profile)"),
        ("table", (["Field", "Value"], profile_rows(sl), [60, 114])),
        ("h", "B. Enterprise profile: Kaveri Millets Traders"),
        ("table", (["Field", "Value"], profile_rows(km), [60, 114])),
        ("h", "C. Imports"),
        ("table", (["Enterprise", "File", "Records"], [
            [sl.profile["name"], f"csv/{files['sl_bundle']}", len(bundle_rows(sl))],
            [km.profile["name"], f"csv/{files['km_bundle']}", len(bundle_rows(km))]], [55, 85, 34])),
        ("h", "D. Forms"),
        ("table", (["Page", "What to type"], [
            ["Loans and repayments", "Repayment on the working-capital loan: 6800, today, reference UPI-DEMO-001"],
            ["Grievances", "Subject 'Score explanation'; detail 'Please explain why my application was referred.'"],
            ["Credit workflow", "Application 'Diwali stock top-up', 75000, 12 months, purpose 'Festival stock', consent ticked"],
            ["Review request", "Note (max 500 characters): 'Festival stock purchase; repayments are up to date.'"],
            ["Newsroom watchlist", "Name 'Lending rules', keyword 'digital lending', category lending"],
            ["Planning lab", "Loan 75000, 12% for 12 months, income and expense prefilled, revenue -0.2, expense 0.1"],
        ], [45, 129])),
        ("h", "E. Check totals, computed from the CSV files (all dates)"),
        ("p", f"<b>{sl.profile['name']}</b>"),
        ("table", (["Figure", "Value", "Figure", "Value"], check_rows(tsl), [44, 43, 44, 43])),
        ("p", f"<b>{km.profile['name']}</b>"),
        ("table", (["Figure", "Value", "Figure", "Value"], check_rows(tkm), [44, 43, 44, 43])),
        ("p", "Debt outstanding on the Command centre equals the recorded principal until repayments are recorded "
              "against the linked loan; the supplier credit line has no monthly payment and therefore no schedule."),
    ], subtitle=SAMPLE)
    made.append("Data_Entry_Sheet.pdf")
    return made


# ------------------------------------------------------------------ main

def main() -> int:
    for folder in (CSV_DIR, EVIDENCE_DIR, SCREEN_DIR, IMAGE_DIR, SHEET_DIR):
        folder.mkdir(parents=True, exist_ok=True)
    ents = story.build()
    sl, km = ents
    files = {"sl_bundle": "sri_lakshmi_bundle.csv", "km_bundle": "kaveri_millets_bundle.csv",
             "invalid": "transactions_invalid_examples.csv"}
    for ent, name in ((sl, files["sl_bundle"]), (km, files["km_bundle"])):
        write_csv(CSV_DIR / name, BUNDLE_COLUMNS, bundle_rows(ent))
        write_csv(CSV_DIR / f"transactions_{ent.key}.csv", TXN_COLUMNS, ent.transactions)
    invalid = []
    for why, row in INVALID:
        invalid.append(row if row is not None else dict(sl.transactions[0]))
    write_csv(CSV_DIR / files["invalid"], TXN_COLUMNS, invalid)
    write_csv(CSV_DIR / "transactions_template.csv", TXN_COLUMNS,
              [{"posted_on": "2026-12-01", "account": "<account name>", "kind": "income", "category": "Sales",
                "amount": "1000", "counterparty": "", "method": "cash", "recurring": "false", "reconciled": "false"}])
    write_csv(CSV_DIR / "bundle_template.csv", BUNDLE_COLUMNS, [
        {"record_type": "accounts", "name": "<account name>", "category": "cash", "purpose": "business",
         "opening_balance": "0", "opening_date": "2026-04-01", "active": "true"},
        {"record_type": "transactions", "posted_on": "2026-12-01", "account": "<account name>", "kind": "income",
         "category": "Sales", "amount": "1000", "method": "cash"}])
    (CSV_DIR / "transactions_invalid_examples.README.txt").write_text(
        "Each row of transactions_invalid_examples.csv fails for one reason (import it AFTER sri_lakshmi_bundle.csv):\n"
        + "".join(f"  line {i + 2}: {why}\n" for i, (why, _) in enumerate(INVALID)), encoding="utf-8")

    for name, (why, text) in SCREENING.items():
        (SCREEN_DIR / name).write_text(text, encoding="utf-8")
    (SCREEN_DIR / "README.txt").write_text("".join(f"{n}: {w}\n" for n, (w, _) in SCREENING.items()), encoding="utf-8")

    evidence = evidence_pdfs(sl) + evidence_pdfs(km)
    pictures = images()
    totals = {e.key: story.totals(e) for e in ents}
    runs = scenarios()
    (HERE / "totals.json").write_text(json.dumps(totals, indent=2) + "\n", encoding="utf-8")
    (HERE / "scenarios.json").write_text(json.dumps(runs, indent=2) + "\n", encoding="utf-8")
    made_sheets = sheets(ents, totals, runs, files)
    print(json.dumps({"seed": story.SEED, "built_on": date.today().isoformat(), "evidence": evidence,
                      "images": pictures, "sheets": made_sheets,
                      "scenarios": {r["reference"]: [r["decision"], r["probability"]] for r in runs}}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
