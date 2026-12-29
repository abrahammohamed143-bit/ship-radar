#!/usr/bin/env python3
"""يسحب قوائم الأرصفة الرسمية لميناء الإسكندرية (محطة الإسكندرية + محطة الدخيلة)
من صفحة شركة الإسكندرية للحاويات وكتيرها في data/official.json.

بيشتغل جوه GitHub Action كل نص ساعة. لو الصفحة وقعت أو اتغير شكلها، بيسيب
الملف القديم زي ما هو ويكتب الخطأ في اللوج بدل ما يكتب بيانات ناقصة.
"""
import json
import re
import sys
import html
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

URL = "https://alexcont.com/berthing-situation/"
OUT = Path(__file__).resolve().parent.parent / "data" / "official.json"
UA = "ship-radar/1.0 (+https://github.com/abrahammohamed143-bit/ship-radar)"

DATE_RE = re.compile(r"^\d{1,2}/\d{1,2}$")
TIME_RE = re.compile(r"^\d{3,4}$")


def clean(cell: str) -> str:
    txt = re.sub(r"<[^>]+>", " ", cell)
    txt = html.unescape(txt).replace("\xa0", " ")
    return re.sub(r"\s+", " ", txt).strip()


def cells_of(row: str):
    raw = re.findall(r"<t[dh][^>]*>.*?</t[dh]>", row, re.S)
    out = [clean(c) for c in raw]
    return [c for c in out if c]


def parse_table(table: str, expected: bool):
    rows = re.findall(r"<tr[^>]*>.*?</tr>", table, re.S)
    vessels = []
    pending = None          # last vessel row waiting for its date line
    for row in rows:
        cs = cells_of(row)
        if not cs:
            continue
        joined = " ".join(cs).upper()
        if "VESSEL" in joined and ("DETAILS" in joined or "NAME" in joined or "LINE" in joined):
            continue
        if joined.startswith("S ") or joined == "S":
            continue
        if re.fullmatch(r"\d{1,3}", cs[0]) and len(cs) >= 2 and re.search(r"[A-Za-z]", cs[1]):
            # صف مركب: الرقم، الاسم، الخط، الوكيل، وبعدهم المواعيد
            name = cs[1].strip()
            line = cs[2] if len(cs) > 2 else ""
            agent = cs[3] if len(cs) > 3 else ""
            times = cs[4:]
            item = {"name": name, "line": line, "agent": agent, "slots": times, "dates": []}
            vessels.append(item)
            pending = item
            continue
        if pending is not None and all(DATE_RE.match(c) for c in cs):
            pending["dates"] = cs
            pending = None
    out = []
    for v in vessels:
        slots = v["slots"]
        dates = v["dates"]
        fields = ["eta", "ata", "atb", "atw", "etc"] if not expected else ["eta", "ata"]
        rec = {"name": v["name"], "line": v["line"], "agent": v["agent"]}
        for i, key in enumerate(fields):
            t = slots[i] if i < len(slots) else ""
            d = dates[i] if i < len(dates) else ""
            # لو الخانة نفسها فيها تاريخ (زي 30/12) نستخدمها
            if DATE_RE.match(t):
                d, t = t, ""
            rec[key] = " ".join(x for x in (d, t) if x).strip()
        out.append(rec)
    return out


def main() -> int:
    req = urllib.request.Request(URL, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=45) as r:
        page = r.read().decode("utf-8", "replace")
    tables = re.findall(r"<table.*?</table>", page, re.S)
    if len(tables) < 4:
        print(f"خطأ: عدد الجداول {len(tables)} مش ٤ — الصفحة اتغيرت، مش بكتبش حاجة", file=sys.stderr)
        return 1

    chunks = page.split("<table")
    def updated_before(idx: int) -> str:
        """نص آخر تحديث مكتوب فوق الجدول مباشرة (chunks[i] هو اللي قبل الجدول رقم i)."""
        head = chunks[idx] if idx < len(chunks) else ""
        m = re.findall(r"Last update at ([^<\n]{3,40})", head)
        return m[-1].strip() if m else ""

    terminals = [
        {"id": "alexandria", "port_id": "alexandria", "name_ar": "محطة الإسكندرية (ACCH)",
         "updated": updated_before(0), "berthed": parse_table(tables[0], False), "expected": parse_table(tables[1], True)},
        {"id": "dekheila", "port_id": "alexandria", "name_ar": "محطة الدخيلة (ACCH)",
         "updated": updated_before(2), "berthed": parse_table(tables[2], False), "expected": parse_table(tables[3], True)},
    ]
    total = sum(len(t["berthed"]) for t in terminals)
    expected_total = sum(len(t["expected"]) for t in terminals)
    # لو الجدول رجع فاضي أو ناقص، بنفشل بصوت عالي (exit 1) عشان الـ Action يبان أحمر
    # وماحدش يعرض قايمة قديمة كأنها النهاردة.
    if total < 3:
        print(f"خطأ: عدد المراكب على الأرصفة {total} — الجدول مش مقروء، مش بكتبش حاجة", file=sys.stderr)
        return 1
    if expected_total == 0:
        print("خطأ: جدول المتوقع رجع فاضي — مش بكتبش حاجة", file=sys.stderr)
        return 1
    for t in terminals:
        if not t["berthed"] and not t["expected"]:
            print(f"خطأ: محطة {t['id']} رجعت فاضية خالص — مش بكتبش حاجة", file=sys.stderr)
            return 1

    data = {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": {"name_ar": "شركة الإسكندرية للحاويات والشحن (ACCH)", "url": URL},
        "terminals": terminals,
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"كتبت {OUT.name}: {total} مركب على الأرصفة + {expected_total} متوقع")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
