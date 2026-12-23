"""Create the demo dataset: 5 contracts, 1 amendment, 4 emails, 100 invoices, POs and payments.

Every company, person and number is fictional. Errors are planted on purpose, together with
look-alikes that have an innocent explanation. The answer key goes to evals/, which the app never reads.

    python scripts/make_sample_data.py                  # the demo dataset (USD 92,000 planted)
    python scripts/make_sample_data.py --seed 7 --out /tmp/x --key /tmp/x_key.json   # a different one
"""
import argparse
import json
import random
import shutil
from datetime import date, timedelta
from pathlib import Path

import pypdfium2 as pdfium
from docx import Document
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

ROOT = Path(__file__).resolve().parents[1]
BUYER = "Al Waha Trading Group"
GL, NJ, HZ, RS, FA = (
    "Gulf Logistics Co.", "Najd Industrial Supplies", "Horizon Facilities Services",
    "Red Sea Packaging", "Falcon IT Services",
)
PREFIX = {GL: "GL", NJ: "NJ", HZ: "HZ", RS: "RS", FA: "FA"}
CATALOG = {
    "GL-PAL": ("Palletised freight Riyadh-Jeddah", 120.0, "pallet"),
    "GL-CTR": ("Container haulage 40ft", 950.0, "container"),
    "NJ-BRK": ("Steel bracket", 45.0, "unit"),
    "NJ-VLV": ("Industrial valve", 80.0, "unit"),
    "HZ-CLN": ("Daily cleaning", 150.0, "visit"),
    "HZ-WIN": ("Window cleaning", 8.0, "square metre"),
    "RS-CTN": ("Shipping carton", 2.10, "carton"),
    "RS-PRT": ("Custom printed carton", 3.00, "carton"),
    "RS-FLM": ("Stretch film roll", 26.0, "roll"),
    "FA-SUP": ("Support engineer", 95.0, "hour"),
    "FA-BKP": ("Managed backup", 65.0, "server"),
    "FA-LAP": ("Business laptop", 1400.0, "unit"),
}
CLEAN_QTY = {  # ranges for error-free invoices
    "GL-PAL": (20, 300), "GL-CTR": (2, 18), "NJ-BRK": (50, 900), "NJ-VLV": (20, 300),
    "HZ-CLN": (10, 31), "HZ-WIN": (200, 1500), "RS-CTN": (1000, 18000), "RS-PRT": (1000, 9000),
    "RS-FLM": (20, 300), "FA-SUP": (10, 160), "FA-BKP": (10, 90), "FA-LAP": (1, 25),
}

CONTRACTS = {
    GL: ("contract_gulf_logistics.pdf", "Freight Services Agreement GL-2026", [
        "1.1 This Agreement applies from 1 January 2026 to 31 December 2026.",
        "2.1 Palletised freight Riyadh-Jeddah (code GL-PAL): USD 120.00 per pallet.",
        "2.2 Container haulage 40ft (code GL-CTR): USD 950.00 per container.",
        "3.1 Vehicle detention (code GL-DET): up to USD 600.00 per invoice.",
        "3.2 Prices include fuel, tolls and insurance. No other charge is payable unless the Buyer approves it in writing before the work starts.",
        "5.1 Each invoice is payable once. The Supplier shall refund any overpayment within 30 days of written notice.",
        "5.2 Prices may change only through a signed written amendment.",
    ]),
    HZ: ("contract_horizon_facilities.pdf", "Facilities Services Agreement HZ-2026", [
        "1.1 This Agreement applies from 1 January 2026 to 31 December 2026.",
        "2.1 Daily cleaning (code HZ-CLN): USD 150.00 per visit.",
        "2.2 Window cleaning (code HZ-WIN): USD 8.00 per square metre.",
        "3.1 Emergency call-out (code HZ-EMG): up to USD 500.00 per invoice.",
        "3.2 Prices include labour, materials and administration. No other charge is payable unless the Buyer approves it in writing before the work starts.",
        "5.1 Each invoice is payable once. The Supplier shall refund any overpayment within 30 days of written notice.",
        "5.2 Prices may change only through a signed written amendment.",
    ]),
    RS: ("contract_red_sea_packaging.pdf", "Packaging Supply Agreement RS-2026", [
        "1.1 This Agreement applies from 1 January 2026 to 31 December 2026.",
        "2.1 Shipping carton (code RS-CTN): USD 2.10 per carton.",
        "2.2 Custom printed carton (code RS-PRT): USD 3.00 per carton.",
        "2.3 Stretch film roll (code RS-FLM): USD 26.00 per roll.",
        "3.2 Prices include delivery. No other charge is payable unless the Buyer approves it in writing before the work starts.",
        "4.1 A 5% discount applies to any order line of 20,000 units or more. This discount does not apply to custom printed cartons (code RS-PRT).",
        "5.1 Each invoice is payable once. The Supplier shall refund any overpayment within 30 days of written notice.",
        "5.2 Prices may change only through a signed written amendment.",
    ]),
    FA: ("contract_falcon_it.pdf", "IT Services Agreement FA-2026", [
        "1.1 This Agreement applies from 1 January 2026 to 31 December 2026.",
        "2.1 Support engineer (code FA-SUP): USD 95.00 per hour.",
        "2.2 Managed backup (code FA-BKP): USD 65.00 per server.",
        "2.3 Business laptop (code FA-LAP): USD 1,400.00 per unit.",
        "3.2 Prices include travel and set-up. No other charge is payable unless the Buyer approves it in writing before the work starts.",
        "4.1 The Buyer may deduct 3% from any invoice paid within 15 days of the invoice date.",
        "5.1 Each invoice is payable once. The Supplier shall refund any overpayment within 30 days of written notice.",
        "5.2 Prices may change only through a signed written amendment.",
    ]),
}
ARABIC = ("contract_najd_industrial_ar.docx", "اتفاقية توريد صناعي NJ-2026", [
    "1.1 تسري هذه الاتفاقية من 1 يناير 2026 إلى 31 ديسمبر 2026.",
    "2.1 كتيفة فولاذية (الرمز NJ-BRK): 45.00 دولار أمريكي للوحدة.",
    "2.2 صمام صناعي (الرمز NJ-VLV): 80.00 دولار أمريكي للوحدة.",
    "3.1 التوصيل العاجل (الرمز NJ-EXP): بحد أقصى 400.00 دولار أمريكي للفاتورة.",
    "3.2 تشمل الأسعار التغليف والتوصيل العادي، ولا يستحق أي رسم آخر ما لم يوافق عليه المشتري كتابياً مسبقاً.",
    "4.1 يحق للمشتري خصم 2% من أي فاتورة تُسدد خلال 10 أيام من تاريخها.",
    "5.1 تُدفع كل فاتورة مرة واحدة فقط، ويلتزم المورد برد أي مبلغ زائد خلال 30 يوماً من الإشعار الكتابي.",
    "5.2 لا يجوز تعديل الأسعار إلا بملحق مكتوب وموقّع.",
])


class Builder:
    def __init__(self, seed: int):
        self.demo = seed == 2026
        self.rng = random.Random(seed)
        self.invoices, self.payments, self.key, self.totals = [], [], [], set()
        self.emails: list[tuple[str, str]] = []
        self.day0 = date(2026, 1, 8)

    def q(self, n: int) -> int:
        """Exact quantity for the demo dataset, a varied one for any other seed."""
        return n if self.demo else max(1, round(n * self.rng.uniform(0.75, 1.3)))

    def when(self, lo=0, hi=300) -> date:
        return self.day0 + timedelta(days=self.rng.randint(lo, hi))

    def invoice(self, sup, lines, on=None, note="", po=None, pay_after=None, paid=None):
        """lines: (code, qty) at contract price, or (code, description, qty, unit price)."""
        rows = []
        for ln in lines:
            if len(ln) == 2:
                desc, price, _ = CATALOG[ln[0]]
                ln = (ln[0], desc, ln[1], price)
            rows.append((*ln, round(ln[2] * ln[3], 2)))
        inv = dict(sup=sup, date=on or self.when(), rows=rows, note=note, po=po or object(),
                   total=round(sum(r[4] for r in rows), 2))
        self.totals.add((sup, inv["total"]))
        self.invoices.append(inv)
        self.pay(inv, inv["total"] if paid is None else paid, pay_after or self.rng.randint(24, 44))
        return inv

    def pay(self, inv, amount, after, kind="payment", memo=""):
        self.payments.append(dict(inv=inv, amount=round(amount, 2), kind=kind, memo=memo,
                                  date=inv["date"] + timedelta(days=after)))

    def expect(self, inv, check, verdict, amount, why):
        self.key.append(dict(inv=inv, check=check, verdict=verdict, amount=round(amount, 2), why=why))

    # ---- planted errors and look-alikes ---------------------------------------------------
    def plant(self):
        q, rng = self.q, self.rng
        # Duplicate payments
        for sup, code, n in [(GL, "GL-PAL", 70), (FA, "FA-BKP", 100)]:
            inv = self.invoice(sup, [(code, q(n))])
            self.pay(inv, inv["total"], rng.randint(47, 60))
            self.expect(inv, "duplicate", "confirmed", inv["total"], "same invoice paid twice")
        first = self.invoice(NJ, [("NJ-VLV", q(120))])
        again = self.invoice(NJ, [first["rows"][0][:4]], on=first["date"] + timedelta(days=9), po=first["po"])
        again["copy_of"] = first
        self.expect(again, "duplicate", "confirmed", again["total"], "billed again under an altered number")
        inv = self.invoice(RS, [("RS-FLM", q(200))])
        self.pay(inv, inv["total"], 50)
        self.pay(inv, inv["total"], 63, "refund", "Refund of second payment")
        self.expect(inv, "duplicate", "dismissed", 0, "second payment was already refunded")
        a = self.invoice(HZ, [("HZ-CLN", 28)], note="Site: Riyadh head office")
        b = self.invoice(HZ, [("HZ-CLN", 28)], on=a["date"], note="Site: Dammam warehouse")
        b["later"] = a
        self.expect(b, "duplicate", "dismissed", 0, "two sites, two purchase orders")
        # Contract price violations
        for sup, code, charged, qtys in [
            (GL, "GL-PAL", 135.0, (400, 360, 440)), (NJ, "NJ-BRK", 49.5, (1000, 800)),
            (FA, "FA-SUP", 110.0, (240, 300)),
        ]:
            desc, price, _ = CATALOG[code]
            for n in map(q, qtys):
                inv = self.invoice(sup, [(code, desc, n, charged)])
                self.expect(inv, "price", "confirmed", (charged - price) * n, "charged above contract price")
        n = q(10000)
        inv = self.invoice(RS, [("RS-CTN", "Shipping carton", n, 2.50)], on=self.when(0, 150))
        self.expect(inv, "price", "confirmed", 0.40 * n, "charged above contract price, before the amendment")
        for _ in range(2):
            inv = self.invoice(RS, [("RS-CTN", "Shipping carton", q(9000), 2.35)], on=self.when(180, 290))
            self.expect(inv, "price", "dismissed", 0, "signed amendment raised the price from 1 July")
        n = q(900)
        inv = self.invoice(HZ, [("HZ-WIN", "Window cleaning", n, 9.0)], on=self.when(120, 280))
        self.expect(inv, "price", "needs_review", n, "supplier claims a verbal agreement; no signed amendment")
        self.emails.append(("email_horizon_window_rate.txt", lambda i=inv: (
            f"From: accounts@horizon-facilities.example\nTo: procurement@alwaha.example\nSubject: Window cleaning rate\n\n"
            f"Hello,\n\nAs discussed by phone with your site manager, the window cleaning rate (code HZ-WIN) is now "
            f"USD 9.00 per square metre. Invoice {i['no']} uses the new rate.\n\nRegards,\n{HZ}\n")))
        # Service charges
        for fee in (1900, 2100, 1800):
            fee = q(fee)
            inv = self.invoice(GL, [("GL-CTR", rng.randint(3, 14)), ("GL-FUEL", "Fuel surcharge", 1, float(fee))])
            self.expect(inv, "fee", "confirmed", fee, "fuel is included in the price")
        for _ in range(2):
            fee = q(1500)
            inv = self.invoice(HZ, [("HZ-CLN", rng.randint(12, 30)), ("HZ-ADM", "Administration fee", 1, float(fee))])
            self.expect(inv, "fee", "confirmed", fee, "administration is included in the price")
        for _ in range(2):
            fee = q(1500)
            inv = self.invoice(HZ, [("HZ-WIN", rng.randint(300, 900)), ("HZ-EMG", "Emergency call-out", 1, float(fee))])
            self.expect(inv, "fee", "confirmed", fee - 500, "call-out fee is capped at USD 500")
        fee = q(3000)
        inv = self.invoice(FA, [("FA-BKP", rng.randint(20, 60)), ("FA-ONB", "Onboarding fee", 1, float(fee))])
        self.pay(inv, 1000, 58, "refund", "Part credit for onboarding fee")
        self.expect(inv, "fee", "confirmed", fee - 1000, "not in contract; USD 1,000 already credited")
        inv = self.invoice(FA, [("FA-SUP", rng.randint(20, 60)), ("FA-WKD", "Weekend cover fee", 1, 1800.0)])
        self.expect(inv, "fee", "dismissed", 0, "buyer approved the fee in writing")
        self.emails.append(("email_falcon_weekend_cover.txt", lambda i=inv: (
            f"From: it.manager@alwaha.example\nTo: service@falcon-it.example\nSubject: Weekend cover for the server move\n\n"
            f"Hi team,\n\nI approve the weekend cover fee of USD 1,800.00 for purchase order {i['po']}. Please go ahead "
            f"on Friday and add it to your invoice.\n\nThanks,\nIT Manager, {BUYER}\n\nSupplier: {FA}\n")))
        self.invoice(GL, [("GL-CTR", 6), ("GL-DET", "Vehicle detention", 1, 450.0)])  # allowed fee, below cap
        # Missed discounts
        for n in map(q, (30000, 40000)):
            inv = self.invoice(RS, [("RS-CTN", n)], on=self.when(0, 150))
            self.expect(inv, "discount", "confirmed", inv["total"] * 0.05, "volume discount not applied")
        for sup, code, pct, days, qtys in [(NJ, "NJ-BRK", 0.02, 10, (2500, 3000)), (FA, "FA-LAP", 0.03, 15, (60, 40))]:
            for n in map(q, qtys):
                inv = self.invoice(sup, [(code, n)], pay_after=rng.randint(4, days))
                self.expect(inv, "discount", "confirmed", inv["total"] * pct, "paid early but discount not taken")
        inv = self.invoice(RS, [("RS-PRT", 25000)])
        self.expect(inv, "discount", "dismissed", 0, "printed cartons are excluded from the volume discount")
        inv = self.invoice(NJ, [("NJ-VLV", q(600))], pay_after=8)
        self.expect(inv, "discount", "dismissed", 0, "discount was exchanged for free stock")
        self.emails.append(("email_najd_free_valves.txt", lambda i=inv: (
            f"From: procurement@alwaha.example\nTo: sales@najd-industrial.example\nSubject: Invoice {i['no']}\n\n"
            f"Dear {NJ},\n\nWe confirm that for invoice {i['no']} we accept 20 free valves in place of the early payment "
            f"discount. We will pay the full amount this week.\n\nRegards,\nProcurement, {BUYER}\n")))
        self.emails.append(("email_gulf_holiday_hours.txt", lambda: (
            f"From: ops@gulf-logistics.example\nTo: warehouse@alwaha.example\nSubject: Holiday hours\n\n"
            f"Hello,\n\nOur depots close early during the national holiday. Deliveries resume the next working day.\n\n"
            f"Regards,\n{GL}\n")))
        # Correct use of both discounts, so the checks also see how "good" looks
        inv = self.invoice(RS, [("RS-CTN", 24000), ("DISC", "Volume discount 5%", 1, -2520.0)], on=self.when(0, 150))
        inv = self.invoice(NJ, [("NJ-VLV", 410)], pay_after=7, paid=410 * 80 * 0.98)

    def fill(self, count=100):
        rng = self.rng
        while len(self.invoices) < count:
            sup = rng.choice(list(PREFIX))
            codes = [c for c in CATALOG if c.startswith(PREFIX[sup] + "-")]
            lines = []
            for c in rng.sample(codes, rng.choice([1, 1, 2])):
                lo, hi = CLEAN_QTY[c]
                lines.append((c, rng.randint(lo, hi)))
            on = self.when(0, 170) if any(c == "RS-CTN" for c, _ in lines) else None
            total = round(sum(CATALOG[c][1] * n for c, n in lines), 2)
            if (sup, total) not in self.totals:
                self.invoice(sup, lines, on=on)

    def number(self):
        self.invoices.sort(key=lambda i: (i["date"], "later" in i, "copy_of" in i))
        counters, pos, serial = dict.fromkeys(PREFIX, 1000), {}, 4000
        for inv in self.invoices:
            serial += 1
            inv["po"] = pos.setdefault(id(inv["po"]), f"PO-{serial}")
            if "copy_of" not in inv:
                counters[inv["sup"]] += 1
                inv["no"] = f"{PREFIX[inv['sup']]}-{counters[inv['sup']]}"
        for inv in self.invoices:
            if "copy_of" in inv:
                inv["no"] = inv["copy_of"]["no"] + "A"


def contract_pdf(path: Path, title: str, supplier: str, clauses: list[str]):
    st = getSampleStyleSheet()
    body = [Paragraph(title, st["Title"]), Paragraph(f"Supplier: {supplier}", st["Normal"]),
            Paragraph(f"Buyer: {BUYER}", st["Normal"]), Spacer(1, 14)]
    for c in clauses:
        body += [Paragraph(c, st["BodyText"]), Spacer(1, 5)]
    SimpleDocTemplate(str(path), pagesize=A4, title=title, invariant=1).build(body)


def invoice_pdf(path: Path, inv: dict):
    st = getSampleStyleSheet()
    head = [f"Supplier: {inv['sup']}", f"Bill to: {BUYER}", f"Invoice no: {inv['no']}",
            f"Invoice date: {inv['date']}", f"PO number: {inv['po']}"]
    if inv["note"]:
        head.append(f"Note: {inv['note']}")
    data = [["Code", "Description", "Quantity", "Unit price", "Amount"]]
    data += [[c, d, f"{n:,}", f"{p:,.2f}", f"{a:,.2f}"] for c, d, n, p, a in inv["rows"]]
    data.append(["Total due (USD)", "", "", "", f"{inv['total']:,.2f}"])
    t = Table(data, colWidths=[90, 190, 60, 70, 80], hAlign="LEFT")
    t.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"), ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, colors.black), ("LINEABOVE", (0, -1), (-1, -1), 0.8, colors.black),
        ("ALIGN", (2, 0), (-1, -1), "RIGHT"), ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    body = [Paragraph("INVOICE", st["Title"])]
    for h in head:
        body += [Paragraph(h, st["Normal"]), Spacer(1, 3)]
    SimpleDocTemplate(str(path), pagesize=(A4[0], 420), title=f"Invoice {inv['no']}", invariant=1,
                      topMargin=36, bottomMargin=24).build(body + [Spacer(1, 14), t])


def write_xlsx(path: Path, rows: list[list]):
    book = Workbook()
    sheet = book.active
    for r in rows:
        sheet.append(r)
    for cell in sheet[1]:
        cell.font = Font(bold=True)
    for col in sheet.columns:
        sheet.column_dimensions[col[0].column_letter].width = 2 + max(len(str(c.value or "")) for c in col)
    book.save(path)


PAYMENT_COLUMNS = ["payment_id", "supplier", "invoice_no", "payment_date", "amount", "type", "memo"]


# Not paid yet, and wrong in three ways: 1,000 x 2.10 is 2,100, 15% of 5,000 is 750, and 5,000 + 900 is 5,900
WRONG_SUMS = [
    ["INVOICE"], ["Supplier:", RS], ["Bill to:", BUYER], ["Invoice no:", "RS-2002"], ["Invoice date:", date(2026, 6, 9)],
    ["PO number:", "PO-9003"], [], ["Code", "Description", "Quantity", "Unit price", "Amount"],
    ["RS-CTN", "Shipping carton", 1000, 2.10, 2400.0], ["RS-FLM", "Stretch film roll", 100, 26.0, 2600.0],
    ["VAT (15%)", None, None, None, 900.0], ["Total due (USD)", None, None, None, 6000.0]]


def build_extra(out: Path):
    """Two more invoices to upload live: a crooked scan (needs a vision model) and an Excel file. Both overcharge."""
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    scan = dict(sup=GL, no="GL-2001", date=date(2026, 11, 3), po="PO-9001", note="", total=27600.0,
                rows=[("GL-PAL", "Palletised freight Riyadh-Jeddah", 200, 138.0, 27600.0)])
    clean = out / "clean.pdf"
    invoice_pdf(clean, scan)
    pdf = pdfium.PdfDocument(clean.read_bytes())
    page = pdf[0].render(scale=2).to_pil().convert("L").rotate(0.8, fillcolor=255)
    pdf.close()
    clean.unlink()
    noise = random.Random(1)
    for _ in range(900):
        page.putpixel((noise.randrange(page.width), noise.randrange(page.height)), 170)
    page.save(out / "GL-2001_scan.pdf", resolution=144)
    write_xlsx(out / "RS-2001.xlsx", [
        ["INVOICE"], ["Supplier:", RS], ["Bill to:", BUYER], ["Invoice no:", "RS-2001"], ["Invoice date:", date(2026, 11, 5)],
        ["PO number:", "PO-9002"], [], ["Code", "Description", "Quantity", "Unit price", "Amount"],
        ["RS-FLM", "Stretch film roll", 300, 29.0, 8700.0], ["Total due (USD)", None, None, None, 8700.0]])
    write_xlsx(out / "RS-2002_wrong_sums.xlsx", WRONG_SUMS)
    write_xlsx(out / "payments_november.xlsx", [PAYMENT_COLUMNS,
        ["PAY-9001", GL, "GL-2001", date(2026, 12, 2), 27600.0, "payment", ""],
        ["PAY-9002", RS, "RS-2001", date(2026, 12, 4), 8700.0, "payment", ""]])


DEMO = {  # one invoice per supplier: paid twice, price (Arabic contract), missed discount, approved fee, unclear
    "GL-1004", "NJ-1012", "RS-1010", "FA-1008", "HZ-1008"}


def build_demo(full: Path, out: Path):
    """The five invoices the app loads, taken from the full dataset. A check on them needs few model requests."""
    shutil.rmtree(out, ignore_errors=True)
    for d in ("contracts", "invoices", "emails"):
        (out / d).mkdir(parents=True)
    for f in (full / "contracts").glob("contract_*"):
        shutil.copy(f, out / "contracts")
    for no in DEMO:
        shutil.copy(full / "invoices" / f"{no}.pdf", out / "invoices")
    for name in ("email_falcon_weekend_cover.txt", "email_horizon_window_rate.txt"):
        shutil.copy(full / "emails" / name, out / "emails")
    orders = set()
    for f in (out / "invoices").glob("*.pdf"):
        pdf = pdfium.PdfDocument(f.read_bytes())
        orders.add(pdf[0].get_textpage().get_text_bounded().split("PO number:")[1].split()[0])
        pdf.close()
    for name, column, keep in (("payments.xlsx", 2, DEMO), ("purchase_orders.xlsx", 0, orders)):
        head, *rows = load_workbook(full / name).active.iter_rows(values_only=True)
        write_xlsx(out / name, [list(head), *[[v.date() if hasattr(v, "date") else v for v in r] for r in rows if r[column] in keep]])


def build(out: Path, key_path: Path, seed: int = 2026) -> dict:
    b = Builder(seed)
    b.plant()
    b.fill()
    b.number()
    if out.exists():
        shutil.rmtree(out)
    for d in ("contracts", "invoices", "emails"):
        (out / d).mkdir(parents=True)
    for sup, (name, title, clauses) in CONTRACTS.items():
        contract_pdf(out / "contracts" / name, title, sup, clauses)
    contract_pdf(out / "contracts" / "amendment_red_sea_packaging.pdf", "Amendment 1 to Agreement RS-2026", RS, [
        "1.1 With effect from 1 July 2026, the price of shipping carton (code RS-CTN) is USD 2.35 per carton.",
        "1.2 All other terms stay the same. Signed by both parties on 15 June 2026."])
    doc = Document()
    doc.add_heading(ARABIC[1], 0)
    doc.add_paragraph(f"المورد: شركة نجد للتوريدات الصناعية ({NJ})")
    doc.add_paragraph(f"المشتري: مجموعة الواحة التجارية ({BUYER})")
    for c in ARABIC[2]:
        doc.add_paragraph(c)
    for p in doc.paragraphs:
        p.alignment = 2
        p.paragraph_format.element.get_or_add_pPr().append(p._p.makeelement(
            "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}bidi", {}))
    doc.save(str(out / "contracts" / ARABIC[0]))
    for name, text in b.emails:
        (out / "emails" / name).write_text(text(), encoding="utf-8")
    for inv in b.invoices:
        invoice_pdf(out / "invoices" / f"{inv['no']}.pdf", inv)
    pos = {i["po"]: i for i in reversed(b.invoices)}
    write_xlsx(out / "purchase_orders.xlsx", [["po_number", "supplier", "order_date", "description", "approved_by"],
              *[[po, i["sup"], i["date"] - timedelta(days=6), i["rows"][0][1] + (f" ({i['note']})" if i["note"] else ""),
                b.rng.choice(["S. Haddad", "M. Rahman", "L. Costa"])] for po, i in sorted(pos.items())]])
    pays = sorted(b.payments, key=lambda p: (p["date"], p["inv"]["no"]))
    write_xlsx(out / "payments.xlsx", [PAYMENT_COLUMNS,
              *[[f"PAY-{7001 + n}", p["inv"]["sup"], p["inv"]["no"], p["date"], p["amount"], p["kind"], p["memo"]]
               for n, p in enumerate(pays)]])
    key = [dict(invoice_no=k["inv"]["no"], check=k["check"], verdict=k["verdict"], amount=k["amount"], why=k["why"])
           for k in b.key]
    result = dict(seed=seed, total=round(sum(k["amount"] for k in key if k["verdict"] == "confirmed"), 2), cases=key)
    key_path.parent.mkdir(parents=True, exist_ok=True)
    key_path.write_text(json.dumps(result, indent=1), encoding="utf-8")
    return result


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--out", type=Path, default=ROOT / "sample_data")
    ap.add_argument("--key", type=Path, default=ROOT / "evals" / "answer_key.json")
    a = ap.parse_args()
    r = build(a.out, a.key, a.seed)
    if a.out == ROOT / "sample_data":
        build_extra(ROOT / "sample_extra")
        build_demo(a.out, ROOT / "sample_demo")
    print(f"{len(list((a.out / 'invoices').glob('*.pdf')))} invoices, planted recoverable total USD {r['total']:,.2f}")
