"""Import centre: names resolve to accounts, files are all-or-nothing, errors are readable."""
import base64
import io
import zipfile

from tests.test_platform_validation import account

BUNDLE = """record_type,name,institution,category,purpose,opening_balance,opening_date,active,posted_on,account,kind,amount,reference,counterparty,issued_on,due_on,principal,annual_rate,monthly_payment,opened_on,value,valued_on
accounts,Shop cash,,cash,business,10000,01-04-2026,true,,,,,,,,,,,,,,,,
transactions,,,Sales,,,,,05-05-2026,Shop cash,income,"1,500.50",,,,,,,,,,,
invoices,,,,,,,,,,,2500,INV-1,Buyer Co,2026-05-01,2026-06-01,,,,,,
debts,Working loan,,,,,,,,,,,,,,,50000,12,2500,2026-04-10,,
assets,Counter,,equipment,,,,,,,,,,,,,,,,,8000,2026-04-02
"""


def url(c, tail="import"):
    return f"/api/platform/enterprises/{c.enterprise_id}/{tail}"


def test_one_file_can_create_accounts_and_records_that_name_them(platform_client):
    c = platform_client
    c.login_as("applicant")
    text = BUNDLE
    preview = c.post(url(c), json={"csv_text": text, "preview": True})
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["errors"] == [], body["errors"]
    assert body["counts"] == {"accounts": 1, "debts": 1, "assets": 1, "invoices": 1, "transactions": 1}
    assert len(body["sha256"]) == 64
    assert c.get(url(c, "accounts")).json() == []          # preview saves nothing

    done = c.post(url(c), json={"csv_text": text, "preview": False})
    assert done.status_code == 200, done.text
    accounts = c.get(url(c, "accounts")).json()
    assert [a["name"] for a in accounts] == ["Shop cash"]
    tx = c.get(url(c, "transactions")).json()
    assert len(tx) == 1 and tx[0]["account_id"] == accounts[0]["id"] and float(tx[0]["amount"]) == 1500.5
    debts = c.get(url(c, "debts")).json()
    assert debts[0]["loan_id"]                               # linked to a loan, as manual entry does
    assert c.post(url(c), json={"csv_text": text, "preview": False}).status_code == 422   # repeat is refused


def test_transactions_resolve_account_names_and_ids_with_readable_errors(platform_client):
    c = platform_client
    cash = account(c, name="Till")
    head = "posted_on,account,kind,amount,category\n"
    ok = c.post(url(c), json={"csv_text": head + f"2026-05-02,Till,income,100,Sales\n2026-05-03,{cash['id']},expense,40,Rent\n",
                              "preview": True, "record_type": "transactions"})
    assert ok.status_code == 200 and ok.json()["accepted"] == 2, ok.text

    bad = c.post(url(c), json={"csv_text": head + "2026-05-02,Nowhere,income,100,Sales\n31-02-2026,Till,income,x,Sales\n",
                               "preview": True, "record_type": "transactions"}).json()
    lines = {e["line"]: e["detail"] for e in bad["errors"]}
    assert "no account named 'Nowhere'" in lines[2] and "Till" in lines[2]
    assert "posted_on" in lines[3] and "amount must be a number" in lines[3]
    assert "undefined" not in str(bad)

    refused = c.post(url(c), json={"csv_text": head + "2026-05-02,Nowhere,income,100,Sales\n", "preview": False,
                                   "record_type": "transactions"})
    assert refused.status_code == 422
    assert refused.json()["detail"]["errors"][0]["problems"]
    assert c.get(url(c, "transactions")).json() == []


def test_old_transaction_import_route_still_works(platform_client):
    c = platform_client
    cash = account(c)
    r = c.post(url(c, "transactions/import"), json={
        "csv_text": f"posted_on,account_id,kind,amount,category\n2026-05-02,{cash['id']},income,500.00,Sales\n", "preview": True})
    assert r.json() == {"accepted": 1, "errors": [], "preview": True}


def test_file_without_a_record_type_asks_for_one(platform_client):
    c = platform_client
    c.login_as("applicant")
    r = c.post(url(c), json={"csv_text": "name,value\nA,1\n", "preview": True})
    assert r.status_code == 422 and "record_type" in r.json()["detail"]


def test_only_the_owner_imports(platform_client):
    c = platform_client
    c.login_as("applicant2")
    r = c.post(url(c), json={"csv_text": "name,value\nA,1\n", "preview": True, "record_type": "assets"})
    assert r.status_code in (403, 404)


def _docx(rows):
    cells = lambda row: "<w:tr>" + "".join(f"<w:tc><w:p><w:r><w:t>{v}</w:t></w:r></w:p></w:tc>" for v in row) + "</w:tr>"
    xml = ('<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
           '<w:p><w:r><w:t>Stock list</w:t></w:r></w:p><w:tbl>' + "".join(cells(r) for r in rows) + "</w:tbl></w:body></w:document>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("word/document.xml", xml)
    return buf.getvalue()


def test_word_tables_are_extracted_for_review_and_nothing_is_saved(platform_client):
    c = platform_client
    c.login_as("applicant")
    data = _docx([["name", "category", "value", "valued_on"], ["Mixer", "Equipment", "12000", "2026-04-01"]])
    r = c.post(url(c, "import/extract"), json={"filename": "assets.docx", "content_base64": base64.b64encode(data).decode()})
    assert r.status_code == 200, r.text
    assert r.json()["csv_text"].splitlines()[0] == "name,category,value,valued_on"
    assert c.get(url(c, "assets")).json() == []
    preview = c.post(url(c), json={"csv_text": r.json()["csv_text"], "record_type": "assets", "preview": True})
    assert preview.json()["accepted"] == 1


def test_extract_refuses_other_files_and_doctype_tricks(platform_client):
    c = platform_client
    c.login_as("applicant")
    enc = lambda b: base64.b64encode(b).decode()
    assert c.post(url(c, "import/extract"), json={"filename": "x.exe", "content_base64": enc(b"MZ....")}).status_code == 422
    assert c.post(url(c, "import/extract"), json={"filename": "x.docx", "content_base64": enc(b"not a zip")}).status_code == 422
    evil = io.BytesIO()
    with zipfile.ZipFile(evil, "w") as z:
        z.writestr("word/document.xml", '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY b "c">]><a/>')
    assert c.post(url(c, "import/extract"), json={"filename": "x.docx", "content_base64": enc(evil.getvalue())}).status_code == 422


SAMPLES = __import__("pathlib").Path(__file__).resolve().parents[1] / "frontend" / "public" / "import-samples"


def test_the_shipped_sample_files_import_cleanly(platform_client):
    c = platform_client
    c.login_as("applicant")
    text = (SAMPLES / "creditsetu_sample_bundle.csv").read_text()
    preview = c.post(url(c), json={"csv_text": text, "preview": True}).json()
    assert preview["errors"] == [], preview["errors"]
    assert preview["counts"]["accounts"] == 3 and preview["counts"]["transactions"] == 42
    done = c.post(url(c), json={"csv_text": text, "preview": False})
    assert done.status_code == 200, done.text
    assert c.get(url(c, "debts")).json()[0]["loan_id"]

    pdf = c.post(url(c, "import/extract"), json={"filename": "sample_invoices.pdf",
        "content_base64": base64.b64encode((SAMPLES / "sample_invoices.pdf").read_bytes()).decode()}).json()
    assert pdf["csv_text"].splitlines()[0].startswith("reference,counterparty,issued_on")
    got = c.post(url(c), json={"csv_text": pdf["csv_text"], "record_type": "invoices", "preview": True}).json()
    assert got["errors"] == [] and got["accepted"] == 3

    docx = c.post(url(c, "import/extract"), json={"filename": "sample_assets.docx",
        "content_base64": base64.b64encode((SAMPLES / "sample_assets.docx").read_bytes()).decode()}).json()
    got = c.post(url(c), json={"csv_text": docx["csv_text"], "record_type": "assets", "preview": True}).json()
    assert got["errors"] == [] and got["accepted"] == 2
