"""Recovery letters, one per supplier, built only from findings a person approved. Nothing is ever sent."""
from . import db

ARABIC = {"USD": "دولار أمريكي", "SAR": "ريال سعودي", "AED": "درهم إماراتي"}

WHAT = {
    "duplicate": ("paid more than once", "سُددت أكثر من مرة"),
    "price": ("charged above the contract price", "سعر أعلى من سعر العقد"),
    "fee": ("charge not allowed by the contract", "رسوم لا يجيزها العقد"),
    "math": ("the invoice does not add up", "خطأ حسابي في الفاتورة"),
    "tax": ("tax above the correct rate", "ضريبة أعلى من النسبة الصحيحة"),
    "discount": ("contract discount not applied", "خصم تعاقدي لم يُطبق"),
}


def letters(approved: list[dict]) -> list[dict]:
    out = []
    row = db.one("SELECT currency FROM invoices WHERE currency<>''")
    cur = row["currency"] if row else ""
    for supplier in sorted({f["supplier"] for f in approved}):
        items = [f for f in approved if f["supplier"] == supplier]
        total = sum(f["amount"] for f in items)
        contract = db.one("SELECT lang FROM files WHERE supplier=? AND kind='contract'", (supplier,))
        ar = bool(contract) and contract["lang"] == "ar"
        money = lambda n: (f"{n:,.2f} {ARABIC.get(cur, cur)}" if ar else f"{cur} {n:,.2f}").strip()
        years = ", ".join(sorted({f["invoice_date"][:4] for f in items}))
        clauses = list(dict.fromkeys(f["clause"]["quote"] for f in items if f["clause"]))
        line = "- الفاتورة {} بتاريخ {}: {}، {}" if ar else "- {} ({}): {}, {}"
        rows = "\n".join(line.format(f["invoice_no"], f["invoice_date"], money(f["amount"]), WHAT[f["check"]][ar]) for f in items)
        quoted = "".join(f"\n- {c}" for c in clauses)
        if quoted:
            quoted = ("بنود العقد ذات الصلة:" if ar else "The contract terms involved:") + quoted + "\n\n"
        if ar:
            body = (f"السادة {supplier} المحترمين،\n\nنشكركم على تعاونكم المستمر. عند مراجعة فواتير عام {years} وجدنا مبالغ لا تتفق مع العقد:\n\n"
                    f"{rows}\n\nالإجمالي: {money(total)}\n\n{quoted}"
                    "نرجو إرسال فاتورة مصححة أو إشعار دائن أو رد المبلغ خلال 30 يوماً. إذا كان لديكم ما يوضح أياً من هذه البنود، يسعدنا الاطلاع عليه.\n\nمع التحية،\nقسم الحسابات الدائنة")
            subject = f"مراجعة فواتير {years}: طلب تسوية بمبلغ {money(total)}"
        else:
            body = (f"Dear {supplier} team,\n\nThank you for your continued support. While reviewing our {years} invoices, we found amounts that do not match our agreement:\n\n"
                    f"{rows}\n\nTotal: {money(total)}\n\n{quoted}"
                    "Please send a corrected invoice, a credit note or a refund within 30 days. If you have records that explain any of these items, we would be glad to look at them.\n\nKind regards,\nAccounts Payable")
            subject = f"{years} invoice review: request to settle {money(total)}"
        out.append({"supplier": supplier, "lang": "ar" if ar else "en", "subject": subject, "body": body,
                    "total": round(total, 2), "items": len(items)})
    return out
