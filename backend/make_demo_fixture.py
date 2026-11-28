"""Generate backend/demo_fixture.json for the /demo page. Run ONCE, from the repo root:

    backend/.venv/bin/python backend/make_demo_fixture.py

Reads every photo in ./meds except LEFT_OUT (that one is extracted live on stage),
runs the real two-model extraction, the real same-ingredient check and the real
translations, and stores the results. "Load demo set" then inserts them with no AI call.

It works in a throwaway database, never the real one.
"""
import base64
import glob
import json
import os
import sys
import tempfile
from pathlib import Path

LEFT_OUT = "3.28.57 AM (3)"  # the prednisolone label: part of the photo filename

# Conflicts between the two readings are resolved as a caregiver would, checking the label.
# Default is pass A. Entries here pick pass B for (word in the name, field).
PICK_B = {("CLOPRAMIDE", "cautions")}  # pass A drops the cut-off first letter of "DO NOT"

# Box compartment by a word in the name. Both paracetamol products share one, on purpose.
COMPARTMENT = {"SUMATRAN": 1, "HYOMIDE": 2, "CHLORPHENIRAMINE": 3, "PONSTAN": 4, "PARACETAMOL": 5}

# The default time table from the confirm screen (accepted by a human = times_source "user").
DEFAULT_TIMES = [
    (("once a day", "once daily", "1 time daily"), ["09:00"]),
    (("twice daily", "2 times daily", "twice a day"), ["09:00", "21:00"]),
    (("3 times daily", "three times daily"), ["08:00", "14:00", "20:00"]),
    (("4 times daily", "four times daily"), ["08:00", "12:00", "17:00", "21:00"]),
    (("every morning",), ["08:00"]),
    (("at night", "nightly"), ["21:00"]),
]

BACKEND = Path(__file__).resolve().parent
REPO = BACKEND.parent
os.environ["MEDBOX_DB"] = os.path.join(tempfile.mkdtemp(), "fixture.db")
os.environ["MEDBOX_NO_TELEGRAM"] = "1"
sys.path.insert(0, str(BACKEND))
sys.path.insert(0, str(REPO))

import main  # noqa: E402
from extract import extractor  # noqa: E402

main.init_db()
items = []
for path in sorted(glob.glob(str(REPO / "meds" / "*.jpeg"))):
    if LEFT_OUT + ".jpeg" in path:
        continue
    with open(path, "rb") as f:
        found = extractor.extract_meds(base64.b64encode(f.read()).decode())
    for it in found:
        fields = it["verify"]["fields"]
        label = (fields["name"]["a"] or fields["name"]["b"] or "").upper()
        for field, v in fields.items():
            if v["verified"]:
                continue
            pick = "b" if any(w in label and field == f for w, f in PICK_B) else "a"
            it[field] = v[pick] or ("drawer" if field == "bucket" else "")
            v["resolved"] = True
        it["times"], it["times_source"] = [], "user"
        if it["bucket"] == "scheduled":
            freq = it["frequency_text"].lower()
            it["times"] = next((t for keys, t in DEFAULT_TIMES if any(k in freq for k in keys)), [])
            if not it["times"]:
                it["bucket"] = "drawer"
        it["compartment"] = next((c for w, c in COMPARTMENT.items() if w in it["name"].upper()), None)
        it["dup_checked"] = False  # the same-name flag is left for the presenter to tick
        if it["compartment"] == 1:  # one lid-open on stage takes this to the restock alert
            it["tablets_remaining"], it["tablets_per_dose"], it["low_stock_threshold"] = 2, 1, 5
        it["_photo_file"] = os.path.basename(path)
        items.append(it)
        print("extracted:", it["name"], "|", it["bucket"], it["times"], "| compartment", it["compartment"])

main.save_meds({"items": items})  # also runs the same-ingredient check, once
main.translate_missing()          # one translation call per medicine, all languages

saved = main.all_meds()
meds = []
for it, m in zip(items, saved):
    m = dict(m)
    m.pop("id")
    m["photo_file"] = it["_photo_file"]
    m["photo_path"] = ""
    meds.append(m)
    print("translated:", m["name"], sorted(m["translations"]))

fixture = {
    "left_out": LEFT_OUT,
    "ai_pairs": main._json_obj(main.get_setting("ai_dup", "{}")).get("pairs") or [],
    "meds": meds,
}
out = BACKEND / "demo_fixture.json"
out.write_text(json.dumps(fixture, indent=1, ensure_ascii=False), encoding="utf-8")
print("wrote", out, "with", len(meds), "medicines; ai_pairs:", fixture["ai_pairs"])
