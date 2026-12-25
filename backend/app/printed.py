"""What is printed on a page, however the world writes it: numbers, dates and currencies. No AI in this file.
A number or date that can be read two ways (1.234, 03/04/2025) gives both: the sums and the AI's reading say which is meant."""
import re
import unicodedata
from collections import Counter
from datetime import date

GROUPED = re.compile(r"(?<![\d.,])\d{1,3}(?: \d{3})+(?:[.,]\d{1,3})?(?![\d]|[.,]\d)")  # 1 234,50


def readings(token: str) -> set[float]:
    """1,234.50 · 1.234,50 · 1'234.50 · 1,23,456.00 · 1 234,50 · ١٬٢٣٤٫٥٠"""
    t = re.sub(r"['’ ]", "", token.replace("٬", ",").replace("٫", ".")).strip(".,")
    marks = [c for c in t if c in ".,"]
    if not marks:
        return {float(t)}
    last = marks[-1]
    whole, part = t.rsplit(last, 1)
    plain = re.sub(r"[.,]", "", t)
    if marks.count(last) > 1:  # it repeats, so it only groups digits: 1.234.567
        return {float(plain)}
    out = {float(f"{re.sub(r'[.,]', '', whole)}.{part}")}
    if len(marks) == 1 and len(part) == 3 and 1 <= len(whole) <= 3:
        out.add(float(plain))
    return out


def numbers(text: str) -> set[float]:
    """Every number on the page, without its sign."""
    tokens = re.findall(r"\d(?:[\d.,'’٬٫]*\d)?", text) + GROUPED.findall(text)
    return {v for t in tokens for v in readings(t)}


# ---- dates ---------------------------------------------------------------------------------------------
# How each month starts in English, French, German, Spanish, Italian, Portuguese, Dutch, Polish, Turkish and Arabic, without accents
MONTHS = ["jan|ene|gen|oca|sty|يناير|جانفي|كانون الثاني", "feb|fev|sub|lut|فبراير|فيفري|شباط", "mar|maa|mrt|maerz|مارس|اذار", "apr|abr|avr|nis|kwi|ابريل|افريل|نيسان",
          "may|mai|mag|mei|maj|مايو|ماي|ايار", "jun|juin|giu|haz|cze|يونيو|جوان|حزيران", "jul|juil|lug|tem|lip|يوليو|جويلية|تموز", "aug|aou|ago|agu|sie|اغسطس|اوت|اب",
          "sep|set|eyl|wrz|سبتمبر|ايلول", "oct|okt|ott|out|eki|paz|اكتوبر|تشرين الاول", "nov|kas|lis|نوفمبر|تشرين الثاني", "dec|dez|dic|ara|gru|ديسمبر|كانون الاول"]


def _plain(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text.lower()) if not unicodedata.combining(c))


def has_date(iso: str, text: str) -> bool:
    """The date is printed: 2024-08-01, 01/08/24, 1 août 2024, 1. August 2024, Aug 1st, 2024, 1stAug2024, 2024年8月1日 …"""
    try:
        d = date.fromisoformat(iso)
    except ValueError:
        return False
    day, name, num = rf"0?{d.day}(?:st|nd|rd|th|er|o)?", rf"(?:{MONTHS[d.month - 1]})[^\W\d_]*", rf"0?{d.month}"
    year, short = str(d.year), f"(?:{d.year}|{d.year % 100:02})"
    gap, mark = r"[\s.,/'\-]*(?:(?:de|del|of)\s+)?", r"\s*[./\-年月]\s*"
    ways = [f"{day}{gap}{name}{gap}{short}", f"{name}{gap}{day}{gap}{short}", f"{year}{gap}{name}{gap}{day}",
            f"{day}{mark}{num}{mark}{short}", f"{num}{mark}{day}{mark}{short}", f"{year}{mark}{num}{mark}{day}", f"{d:%Y%m%d}", rf"{d:%d} {d:%m} {year}"]
    return bool(re.search(rf"(?<!\d)(?:{'|'.join(ways)})(?!\d)", _plain(text)))


# ---- currencies ------------------------------------------------------------------------------------------
CODES = ("USD EUR GBP SAR AED QAR KWD BHD OMR JOD EGP MAD TND LBP IQD TRY ILS INR PKR BDT LKR NPR CNY JPY KRW HKD TWD SGD MYR IDR THB PHP VND "
         "AUD NZD CAD MXN BRL ARS CLP COP PEN CHF SEK NOK DKK ISK PLN CZK HUF RON BGN UAH RUB KZT ZAR NGN KES GHS UGX TZS ETB XOF XAF").split()
SIGNS = [(r"C\$|CA\$", "CAD"), (r"AU?\$", "AUD"), (r"NZ\$", "NZD"), (r"S\$", "SGD"), (r"HK\$", "HKD"), (r"R\$", "BRL"), (r"MX\$", "MXN"), (r"\$", "USD"), ("€", "EUR"), ("£", "GBP"),
         ("₹", "INR"), ("¥", "JPY"), ("₩", "KRW"), ("₺", "TRY"), ("₽", "RUB"), ("₦", "NGN"), ("₱", "PHP"), ("₫", "VND"), ("₪", "ILS"), ("zł", "PLN"), ("Kč", "CZK"),
         (r"ريال قطري|ر\.ق", "QAR"), (r"ريال عماني|ر\.ع", "OMR"), (r"ريال|ریال|ر\.س", "SAR"), (r"درهم|د\.إ", "AED"), (r"د\.ك", "KWD"), (r"د\.ب", "BHD"), (r"ج\.م|جنيه", "EGP")]
CODE = "|".join(CODES)
BESIDE = re.compile(rf"(?<![A-Za-z])({CODE})\s?-?[\d$€£]|\d\s?({CODE})(?![A-Za-z])|\(({CODE})\)|(?:[Cc]urrency|CURRENCY|العملة)\W+({CODE})(?![A-Za-z])")


def currency_of(text: str, said: str = "") -> str:
    """The currency of a document. A printed code (USD, SAR) decides. said, the AI's reading, settles a choice between several
    codes, or a sign that many countries use ($, kr, Rs)."""
    said = said.strip().upper()
    codes = Counter(next(filter(None, found)) for found in BESIDE.findall(text)) or Counter(re.findall(rf"(?<![A-Za-z])({CODE})(?![A-Za-z])", text))
    if codes:
        return said if said in codes else codes.most_common(1)[0][0]
    if said in CODES:
        return said
    return next((code for sign, code in SIGNS if re.search(sign, text)), "")
