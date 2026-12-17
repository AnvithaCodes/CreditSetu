"""The demo story: two fictional enterprises, generated deterministically from one seed.

Everything here is invented for the demonstration. Names of people, shops, customers and suppliers
are fictional; no PIN, GST, Udyam, bank or account number is real. Bank and wallet names are generic
labels chosen by the demo team. Dates run from 2026-04-01 to 2026-12-15 and none is in the future.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

SEED = 20261218
LAST_DAY = date(2026, 12, 15)
MONTHS = [(2026, m) for m in range(4, 13)]


def r10(value: float) -> int:
    """Round to the nearest ₹10, as a shopkeeper writes amounts."""
    return int(Decimal(value / 10).quantize(Decimal(1), ROUND_HALF_UP)) * 10


@dataclass
class Account:
    name: str
    institution: str
    category: str
    opening_balance: int
    opening_date: str = "2026-04-01"
    purpose: str = "business"


@dataclass
class Enterprise:
    key: str
    profile: dict
    accounts: list[Account]
    invoices: list[dict]
    payables: list[dict]
    debts: list[dict]
    assets: list[dict]
    transactions: list[dict] = field(default_factory=list)


def remaining_principal(principal: float, annual_rate: float, payment: float, instalments: int) -> int:
    """Balance after `instalments` monthly payments, interest first (whole rupees)."""
    balance = Decimal(str(principal))
    rate = Decimal(str(annual_rate)) / Decimal(1200)
    for _ in range(instalments):
        interest = (balance * rate).quantize(Decimal("0.01"), ROUND_HALF_UP)
        balance -= Decimal(str(payment)) - interest
    return int(balance.quantize(Decimal(1), ROUND_HALF_UP))


class Ledger:
    """Builds transactions in date order and refuses any that would overdraw an account."""

    def __init__(self, accounts: list[Account]):
        self.balance = {a.name: a.opening_balance for a in accounts}
        self.rows: list[dict] = []

    def add(self, day: date, account: str, kind: str, category: str, amount: int, counterparty: str,
            method: str, description: str = "", destination: str = "", recurring: bool = False) -> bool:
        if day > LAST_DAY or amount <= 0:
            return False
        if kind in ("expense", "transfer") and self.balance[account] - amount < 0:
            return False
        self.balance[account] += amount if kind == "income" else -amount
        if kind == "transfer":
            self.balance[destination] += amount
        self.rows.append({"posted_on": day.isoformat(), "account": account, "kind": kind, "category": category,
                          "amount": amount, "counterparty": counterparty, "method": method,
                          "description": description, "destination_account": destination,
                          "recurring": "true" if recurring else "false", "reconciled": "false"})
        return True


def _events(month_events, rng):
    """Expand [(day, fn)] for every month, sorted by date then by a fixed order."""
    out = []
    for year, month in MONTHS:
        for order, (day, make) in enumerate(month_events):
            try:
                when = date(year, month, day)
            except ValueError:
                continue
            if when <= LAST_DAY:
                out.append((when, order, make))
    out.sort(key=lambda item: (item[0], item[1]))
    return out


# ------------------------------------------------------------------ Sri Lakshmi Kirana Stores

SL_CASH, SL_BANK, SL_WALLET = "Shop Cash Drawer", "Canara Bank Current A/C", "PhonePe Business Wallet"
SL_SALES = {4: 1.0, 5: 0.95, 6: 0.9, 7: 0.9, 8: 1.0, 9: 1.1, 10: 1.35, 11: 1.5, 12: 1.0}
SL_STOCK = {4: 1.0, 5: 0.95, 6: 0.9, 7: 0.9, 8: 1.0, 9: 1.15, 10: 1.55, 11: 1.35, 12: 0.95}  # stock is bought ahead of Diwali
SL_LOAN = {"principal": 150000, "annual_rate": 11.5, "monthly_payment": 6800, "opened_on": "2026-03-15"}


def sri_lakshmi(rng: random.Random) -> Enterprise:
    accounts = [Account(SL_CASH, "", "cash", 15000), Account(SL_BANK, "Canara Bank", "bank", 85000),
                Account(SL_WALLET, "PhonePe", "wallet", 5000)]
    book = Ledger(accounts)
    jitter = lambda base, spread=0.15: base * (1 + rng.uniform(-spread, spread))  # noqa: E731

    def cash_sale(d):
        book.add(d, SL_CASH, "income", "Sales", r10(jitter(9000 * SL_SALES[d.month])), "Walk-in customers", "cash",
                 "Counter sales, several days")

    def upi_sale(d):
        book.add(d, SL_WALLET, "income", "Sales", r10(jitter(7000 * SL_SALES[d.month])), "UPI customers", "upi",
                 "QR code sales, several days")

    def credit_receipt(d):
        book.add(d, SL_BANK, "income", "Sales", r10(jitter(15000 * SL_SALES[d.month])), "Green Leaf Caterers",
                 "bank_transfer", "Monthly account of a regular customer")

    def stock(d):
        book.add(d, SL_BANK, "expense", "Stock purchase", r10(jitter(22500 * SL_STOCK[d.month], 0.1)),
                 "Malleshwaram Wholesale Provisions", "bank_transfer", "Groceries and household stock")

    def rent(d):
        book.add(d, SL_BANK, "expense", "Rent", 12000, "Shop landlord", "bank_transfer", "Monthly shop rent", recurring=True)

    def wages(d):
        book.add(d, SL_CASH, "expense", "Wages", 16000, "Two shop helpers", "cash", "Monthly wages", recurring=True)

    def power(d):
        book.add(d, SL_WALLET, "expense", "Electricity", r10(jitter(2100, 0.2)), "Electricity supply company", "upi",
                 "Shop electricity bill")

    def instalment(d):
        book.add(d, SL_BANK, "expense", "Loan instalment", SL_LOAN["monthly_payment"], "Canara Bank", "bank_transfer",
                 "Working-capital loan instalment", recurring=True)

    def transport(d):
        book.add(d, SL_CASH, "expense", "Transport", r10(jitter(1100, 0.3)), "Auto and goods carrier", "cash",
                 "Stock pick-up")

    def deposit(d):
        spare = (book.balance[SL_CASH] - 8000) // 500 * 500
        if spare >= 1000:
            book.add(d, SL_CASH, "transfer", "Cash deposit", spare, "Own accounts", "cash",
                     "Cash deposited at the bank", destination=SL_BANK)

    def sweep(d):
        spare = (book.balance[SL_WALLET] - 2000) // 500 * 500
        if spare >= 1000:
            book.add(d, SL_WALLET, "transfer", "Wallet sweep", spare, "Own accounts", "upi",
                     "Wallet balance moved to the bank", destination=SL_BANK)

    plan = [(2, cash_sale), (3, stock), (4, upi_sale), (5, rent), (6, cash_sale), (8, power), (9, cash_sale),
            (10, instalment), (11, upi_sale), (12, stock), (13, cash_sale), (14, credit_receipt), (15, deposit),
            (16, cash_sale), (17, transport), (18, upi_sale), (20, cash_sale), (22, stock), (23, cash_sale),
            (25, upi_sale), (26, sweep), (27, cash_sale), (28, wages), (29, deposit)]
    for when, _, make in _events(plan, rng):
        make(when)

    paid_instalments = sum(1 for t in book.rows if t["category"] == "Loan instalment")
    debt_balance = remaining_principal(SL_LOAN["principal"], SL_LOAN["annual_rate"], SL_LOAN["monthly_payment"],
                                       paid_instalments)
    return Enterprise(
        key="sri_lakshmi",
        profile={"name": "Sri Lakshmi Kirana Stores", "category": "micro", "sector": "Retail",
                 "structure": "Proprietorship", "established": "2019-06-15", "employee_count": 3,
                 "state": "Karnataka", "district": "Bengaluru Urban", "pin": "560059",
                 "address": "Shop 4, 2nd Cross, Market Road (fictional address)",
                 "operating_model": "hybrid", "seasonal": True},
        accounts=accounts,
        invoices=[
            {"reference": "INV-SL-031", "counterparty": "Green Leaf Caterers", "issued_on": "2026-09-20",
             "due_on": "2026-10-20", "amount": 18500, "paid_amount": 18500, "description": "Festival order, settled"},
            {"reference": "INV-SL-044", "counterparty": "Sri Ganesh Tiffin Room", "issued_on": "2026-10-25",
             "due_on": "2026-11-24", "amount": 24000, "paid_amount": 10000, "description": "Diwali bulk order, part paid and overdue"},
            {"reference": "INV-SL-052", "counterparty": "Lakeview PG Hostel", "issued_on": "2026-12-05",
             "due_on": "2027-01-04", "amount": 15600, "paid_amount": 0, "description": "Monthly provisions, not yet due"},
        ],
        payables=[
            {"reference": "BILL-MWP-0921", "counterparty": "Malleshwaram Wholesale Provisions", "issued_on": "2026-11-28",
             "due_on": "2026-12-28", "amount": 32000, "paid_amount": 0, "description": "December stock on credit"},
            {"reference": "BILL-SDS-1102", "counterparty": "Sunrise Dairy Supplies", "issued_on": "2026-12-01",
             "due_on": "2026-12-16", "amount": 8400, "paid_amount": 4000, "description": "Milk and curd, part paid"},
        ],
        debts=[{"name": "Canara Bank working-capital loan", "principal": debt_balance,
                "annual_rate": SL_LOAN["annual_rate"], "monthly_payment": SL_LOAN["monthly_payment"],
                "opened_on": SL_LOAN["opened_on"]}],
        assets=[
            {"name": "Refrigerated display cooler", "category": "Equipment", "value": 38000, "valued_on": "2026-04-01", "liquid": "false"},
            {"name": "Shop racks and fixtures", "category": "Equipment", "value": 52000, "valued_on": "2026-04-01", "liquid": "false"},
            {"name": "Fixed deposit", "category": "Deposit", "value": 40000, "valued_on": "2026-06-30", "liquid": "true"},
        ],
        transactions=book.rows,
    )


# ------------------------------------------------------------------ Kaveri Millets Traders

KM_CASH, KM_BANK = "Kaveri Cash Box", "Kaveri Bank Current A/C"
KM_SALES = {4: 0.9, 5: 0.9, 6: 1.0, 7: 1.1, 8: 1.25, 9: 1.25, 10: 1.0, 11: 0.95, 12: 0.9}     # health-food season
KM_BUY = {4: 0.8, 5: 0.7, 6: 0.7, 7: 0.8, 8: 0.9, 9: 1.0, 10: 1.6, 11: 1.6, 12: 1.2}        # kharif harvest
KM_LOAN = {"principal": 800000, "annual_rate": 12.5, "monthly_payment": 26000, "opened_on": "2025-11-01"}


def kaveri(rng: random.Random) -> Enterprise:
    accounts = [Account(KM_CASH, "", "cash", 20000), Account(KM_BANK, "Co-operative bank (fictional)", "bank", 240000)]
    book = Ledger(accounts)
    jitter = lambda base, spread=0.12: base * (1 + rng.uniform(-spread, spread))  # noqa: E731
    buyers = ["Nandi Organic Stores", "Hebbal Health Foods", "Chamundi Supermart", "Green Basket Retail"]

    def bulk_sale(d):
        book.add(d, KM_BANK, "income", "Sales", r10(jitter(140000 * KM_SALES[d.month])), buyers[d.day % 4],
                 "bank_transfer", "Millet flour and grain to retailers")

    def counter_sale(d):
        book.add(d, KM_CASH, "income", "Sales", r10(jitter(18000 * KM_SALES[d.month])), "Counter customers", "cash",
                 "Shop counter sales")

    def procure(d):
        book.add(d, KM_BANK, "expense", "Procurement", r10(jitter(125000 * KM_BUY[d.month])),
                 "Hunsur Millet Farmers Group", "bank_transfer", "Raw millets from farmers")

    def wages(d):
        book.add(d, KM_BANK, "expense", "Wages", 132000, "Twelve employees", "bank_transfer", "Monthly payroll", recurring=True)

    def rent(d):
        book.add(d, KM_BANK, "expense", "Rent", 25000, "Godown owner", "bank_transfer", "Godown rent", recurring=True)

    def power(d):
        book.add(d, KM_BANK, "expense", "Electricity", r10(jitter(9000, 0.2)), "Electricity supply company",
                 "bank_transfer", "Grading unit power")

    def transport(d):
        book.add(d, KM_CASH, "expense", "Transport", r10(jitter(18000, 0.25)), "Local goods carriers", "cash",
                 "Deliveries to retailers")

    def instalment(d):
        book.add(d, KM_BANK, "expense", "Loan instalment", KM_LOAN["monthly_payment"], "Term lender", "bank_transfer",
                 "Term loan instalment", recurring=True)

    def deposit(d):
        spare = (book.balance[KM_CASH] - 10000) // 1000 * 1000
        if spare >= 2000:
            book.add(d, KM_CASH, "transfer", "Cash deposit", spare, "Own accounts", "cash", "Cash deposited at the bank",
                     destination=KM_BANK)

    plan = [(1, wages), (3, bulk_sale), (5, procure), (6, rent), (8, counter_sale), (9, bulk_sale), (10, instalment),
            (12, power), (14, procure), (16, bulk_sale), (19, transport), (21, counter_sale), (23, procure),
            (24, bulk_sale), (28, deposit)]
    for when, _, make in _events(plan, rng):
        make(when)

    paid = sum(1 for t in book.rows if t["category"] == "Loan instalment") + 5   # Nov 2025 to Mar 2026 were paid before the books start
    return Enterprise(
        key="kaveri_millets",
        profile={"name": "Kaveri Millets Traders", "category": "small", "sector": "Food",
                 "structure": "Partnership", "established": "2016-08-01", "employee_count": 12,
                 "state": "Karnataka", "district": "Mysuru", "pin": "570008",
                 "address": "Godown 2, Industrial Layout (fictional address)",
                 "operating_model": "physical", "seasonal": True},
        accounts=accounts,
        invoices=[
            {"reference": "INV-KMT-118", "counterparty": "Nandi Organic Stores", "issued_on": "2026-09-10",
             "due_on": "2026-10-10", "amount": 210000, "paid_amount": 60000, "description": "Large order, overdue"},
            {"reference": "INV-KMT-131", "counterparty": "Hebbal Health Foods", "issued_on": "2026-11-20",
             "due_on": "2026-12-20", "amount": 145000, "paid_amount": 0, "description": "Ragi flour, due this month"},
        ],
        payables=[
            {"reference": "BILL-HMF-077", "counterparty": "Hunsur Millet Farmers Group", "issued_on": "2026-11-25",
             "due_on": "2026-12-10", "amount": 180000, "paid_amount": 90000, "description": "Harvest lot, half paid, overdue"},
        ],
        debts=[
            {"name": "Term loan for grading unit", "principal": remaining_principal(
                KM_LOAN["principal"], KM_LOAN["annual_rate"], KM_LOAN["monthly_payment"], paid),
             "annual_rate": KM_LOAN["annual_rate"], "monthly_payment": KM_LOAN["monthly_payment"],
             "opened_on": KM_LOAN["opened_on"]},
            {"name": "Supplier credit line", "principal": 120000, "annual_rate": 0, "monthly_payment": 0,
             "opened_on": "2026-10-01"},
        ],
        assets=[
            {"name": "Millet cleaning and grading machine", "category": "Equipment", "value": 650000, "valued_on": "2026-04-01", "liquid": "false"},
            {"name": "Goods vehicle (used)", "category": "Vehicle", "value": 420000, "valued_on": "2026-04-01", "liquid": "false"},
            {"name": "Millet stock in godown", "category": "Inventory", "value": 310000, "valued_on": "2026-12-15", "liquid": "false"},
        ],
        transactions=book.rows,
    )


def build() -> list[Enterprise]:
    rng = random.Random(SEED)
    return [sri_lakshmi(rng), kaveri(rng)]


def totals(ent: Enterprise) -> dict:
    """Check totals as the command centre computes them: business accounts, transfers excluded."""
    income = sum(t["amount"] for t in ent.transactions if t["kind"] == "income")
    expense = sum(t["amount"] for t in ent.transactions if t["kind"] == "expense")
    opening = sum(a.opening_balance for a in ent.accounts)
    return {
        "transactions": len(ent.transactions),
        "transfers": sum(1 for t in ent.transactions if t["kind"] == "transfer"),
        "opening_balances": opening, "income": income, "expense": expense, "net": income - expense,
        "cash_balance": opening + income - expense,
        "invoices_due": sum(i["amount"] - i["paid_amount"] for i in ent.invoices),
        "payables_due": sum(p["amount"] - p["paid_amount"] for p in ent.payables),
        "debt_recorded": sum(d["principal"] for d in ent.debts),
        "monthly_debt_commitments": sum(d["monthly_payment"] for d in ent.debts),
        "liquid_assets": sum(a["value"] for a in ent.assets if a["liquid"] == "true"),
        "first_date": min(t["posted_on"] for t in ent.transactions),
        "last_date": max(t["posted_on"] for t in ent.transactions),
    }
