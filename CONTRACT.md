# CONTRACT

Every agent builds against this. If something here is wrong, STOP and tell
the human. Do not silently change a field name.

Last brought in line with the code on 28 Nov 2026.

Stack: Python + FastAPI backend, SQLite, plain HTML/JS frontend (no build
step), ESP32-S3 Arduino firmware. All model calls go through a model
gateway.

Base URL in dev: http://<laptop-lan-ip>:8000

Config, in `.env` at the repo root:
  LLM_BASE_URL, LLM_API_KEY
  LLM_MODEL        pass A model
  LLM_MODEL_B      pass B model, optional
  TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID

---

## Data model

Med:
  id             int
  name           str            # from label, verbatim
  dose_text      str            # "1 tablet", verbatim from label
  frequency_text str            # "twice daily", verbatim. "" if unreadable
  timing_text    str            # "after food", verbatim. "" if absent
  purpose_text   str            # "for Migraine", verbatim. "" if absent
  cautions       str            # verbatim. "" if absent
  source_clinic  str            # clinic / pharmacy / hospital printed on the
                                # label, verbatim. "" if not printed.
                                # NEVER a person's name.
  bucket         str            # "scheduled" | "asneeded" | "drawer"
  times          list[str]      # ["08:00","20:00"]. empty unless scheduled
  times_source   str            # "label" | "user"
                                # "label" ONLY for a clock time printed on
                                # the label. Default times accepted by a
                                # human are "user".
  photo_path     str            # "/photos/<file>.jpg"
  compartment    int | null     # 1..7, null = not in the box (the default)
  dup_checked    bool           # human ticked "I've checked this" on a
                                # same-name flag
  verify         object         # two-model check, see below
  translations   object         # read-only, added by the server:
                                # {lang: {name, dose_text, timing_text,
                                #         purpose_text, cautions}}

  Returned by GET /api/schedule only:
  held           bool           # in an unticked same-name pair: listed
                                # under "drawer", gets no doses
  doses          list[Dose]     # scheduled meds only

verify:
  mode    "dual" | "single"     # "single" = second pass unavailable
  fields  {field: {
            verified  bool      # both readings agree
            a         str       # pass A raw reading
            b         str|null  # pass B raw reading (null in single mode)
            punct     bool      # optional: agreed, differing in punctuation
                                # only; pass A kept verbatim
            resolved  bool      # optional: a human chose the value
            edited    bool      # optional: a human changed a verified value
          }}
  Fields checked: name, dose_text, frequency_text, timing_text, purpose_text,
  cautions, source_clinic, bucket.

Dose:
  id            int
  med_id        int
  due_at        str            # ISO8601 local, no offset
  taken_at      str | null
  source        str | null     # "device" | "telegram" | null
  escalated     bool
  sent          bool           # first Telegram reminder was DELIVERED
                               # (set only after a send succeeds)
  msgs          int            # Telegram messages sent for this dose, max 2
  send_error    str | null     # why the last reminder could not be sent
  fail_at       str | null     # when it gave up

Languages (translations and read-aloud): en, zh (Simplified Chinese), ms,
ta, tl, id, my, bn. Written languages only: no Hokkien, Teochew, Cantonese.

---

## Endpoints

### Medicines

POST /api/extract
  body:  {"image_b64": "..."}        # raw base64 or a data: URL
  resp:  {"items": [Med-without-id, ...]}   # each with "verify"
  Every photo is read by two different models at the same time. Fields are
  compared ignoring case, whitespace and punctuation (. , ; : / ( ) [ ] - ').
    both agree          -> verified true, pass A value kept verbatim
    they differ         -> verified false, field value "", both readings kept
    one blank, one not  -> verified false, both kept
  A bucket conflict comes back as "drawer". If one pass fails the other is
  used alone: mode "single", every field verified false. Extraction is never
  blocked by a failed second pass.
  NEVER invent a field. Unreadable -> "". Cut-off text -> only what is
  visible. NEVER extract patient identifiers (name, NRIC/FIN, DOB, address,
  phone, case numbers), even when visible.

POST /api/meds
  body:  {"items": [Med, ...]}        # after human confirm
  resp:  {"ok": true, "ids": [1,2]}
  An item with an existing "id" is UPDATED in place (this is the edit path);
  without an id it is inserted. Runs the same-ingredient check, then starts
  translation in the background.

GET  /api/meds
  resp:  {"items": [Med, ...]}

DELETE /api/meds/{id}
  resp:  {"ok": true}                 # 404 if unknown
  Removes the med, all its doses and its translations.

POST /api/meds/checked
  body:  {"ids": [1,2]}
  resp:  {"ok": true}
  Human ticked "I've checked this" on a same-name pair.

GET  /api/schedule?day=today          # or YYYY-MM-DD
  resp:  {"scheduled": [Med+doses...], "asneeded": [...], "drawer": [...],
          "duplicates": [{"a": {id,name}, "b": {id,name}, "checked": bool}],
          "summary": {"medicines", "providers", "unknown_provider",
                      "flagged", "human_fields"},
          "send_failures": [...]}
  send_failures: one entry per untaken dose whose reminder could not be
  sent (medicine, due time, reason). The day view shows a red banner:
  "Reminder could not be sent — check the network." An entry goes when the
  dose is taken or a later reminder for the same medicine gets through.

GET  /api/status
  Telegram reachability, from a getMe call on start and every 60s (ok flag,
  bot name or error reason, time of the last check). Drives the status dot
  in the header: green = reachable, red = not, reason on hover / tap.

### Device

GET  /api/device/pending?device_id=box1
  resp:  {"alert": false}
      or {"alert": true, "compartment": 2, "dose_id": 17}
  ESP32 polls this every 10s. Alerts for a due, untaken dose up to 2h old.

POST /api/device/event
  body:  {"device_id":"box1", "compartment":2, "event":"opened"}
  resp:  {"ok": true, "matched_dose_ids": [17,18], "matched_dose_id": 17}
  A lid-open covers EVERY untaken dose in that compartment due from 2h ago
  to 30min from now. All are marked taken, source="device".
  Nothing in the window -> matched_dose_ids [], matched_dose_id null.
  matched_dose_id (singular, first match) is kept for older firmware.

POST /api/doses/{id}/taken
  body:  {"source":"telegram"}
  resp:  {"ok": true}

### Language

GET  /api/settings
  resp:  {"lang": "en", "langs": {code: name}}
POST /api/settings
  body:  {"lang": "my"}
  The app's language picker (also kept in the browser's localStorage).
  Telegram captions use this language.

### Ask

POST /api/ask
  body:  {"question": "..."}
  resp:  {"kind": "answer" | "symptom" | "pharmacist" | "not_on_label",
          "class": "LABEL_QUESTION" | "SYMPTOM_QUESTION" |
                   "ADVICE_QUESTION" | "OTHER",
          "text": "...",
          "quotes":  [{med_id, name, field, label, text, translations}],
          "matches": [{med_id, name, field, label_text, source_clinic, text}],
          "symptom": "...", "can_add": bool}
  Context is ONLY the extracted label fields of saved meds. The model
  classifies and points at label text. It never writes the answer and never
  composes medical content. Every sentence shown is fixed text or stored
  label text, built by the server. The app never recommends, suggests,
  ranks or endorses taking any medicine, and never names one to buy.

  Step 1, keyword check, before any model call. Only unambiguous
  advice-seeking phrases: "is it safe", "can she take ... with",
  "should she take", "missed dose", "double dose", "instead of",
  "stop taking", "which ... best". A hit is ADVICE_QUESTION.

  Step 2, one model call classifies everything else:
    LABEL_QUESTION   kind "answer". The model picks label fields; the
                     server quotes them word for word. No valid field ->
                     treated as OTHER.
    SYMPTOM_QUESTION kind "symptom". See below.
    ADVICE_QUESTION  kind "pharmacist". Safety, a dose not on a label,
                     interactions, missed/catch-up doses, stopping /
                     starting / changing, alcohol / pregnancy / driving,
                     anything diagnostic, buying, and "which is best".
                     Shows ONLY the pharmacist block and the buttons.
                     Nothing from the drawer.
    OTHER            kind "not_on_label":
                     "That isn't printed on any of your labels."

  Symptom: a second model call gets every saved med in every bucket (name,
  purpose_text, timing_text, source_clinic, bucket) plus the symptom, and
  returns only {"matches": [{"med_id", "label_phrase"}]}. Label text only:
  no drug knowledge, no ranking; "headache" does not match "Migraine"; a
  bare "Pain" does not match a specific pain; an empty list is correct.
  The server drops any phrase that is not really in that med's
  purpose_text or timing_text, lists matches in saved order, and renders:
    "Your drawer contains {name}. Its label says: '{label text}'.
     Prescribed by {source_clinic}. This was prescribed for one person.
     We cannot tell you whether it should be taken now."
  ("Prescribed by" is left out when source_clinic is empty.)
  With matches, and for ADVICE_QUESTION, the pharmacist block follows:
    "We can't advise on what to take. A pharmacist can — they can see
     everything in the drawer and know what's safe together."
  With no match:
    "Nothing in your medicine list mentions {symptom}. We can't tell you
     what to take for it. A pharmacist can — they can see everything in
     the drawer and advise safely."
  {symptom} is the caregiver's own words, or "that".
  Buttons under both: Find a pharmacy now / Find a clinic now (Google Maps
  search URLs, no API), Add to pharmacist list, When is this an emergency?
  (/emergency.html: static, general public information, call 995, "This
  list is not complete").
  Ask tab footer, always: "This app reads labels. It does not give medical
  advice."

GET    /api/questions                 -> {"items": [{id, question, kind, created_at}]}
POST   /api/questions                 body {"question", "kind"} -> {"ok", "id"}
DELETE /api/questions/{id}
  The pharmacist list. Printed on the printout.
  kind: "pharmacist" | "symptom" | "not_on_label".

### Pages

GET  /api/printout
  HTML, print-styled. The pharmacist page. Grouped by source_clinic, one
  heading per provider, then "Unknown provider". Same-name observations,
  fields that needed a human check (with both readings), and
  "Questions for the pharmacist". English only.

GET  /verification                    # "How we check", linked in the header
GET  /api/verification
  resp:  {"models": {"a","b"}, "stats": {medicines, photos, dual, single,
          fields, agreed, agreement_pct, conflicts, resolved, punct_only},
          "conflicts": [{med_id, medicine, field, label, a, b, chosen,
                         kind: "real" | "punctuation", resolved}]}
  Always computed from the medicines saved right now.

### Demo (backstage, not part of the product)

GET  /demo                            # NOT linked anywhere. DEMO ONLY.

POST /api/demo/fire
  body:  {"med_id": 1}
  resp:  {"ok": true, "dose_id": 5}
  Immediately creates a due dose + sends the Telegram directly (not via the
  scheduler, same retry rules) + flips /api/device/pending to alert.

POST /api/demo/reset
  Wipes meds, doses, questions, translations.

POST /api/demo/load
  resp:  {"ok": true, "ids": [...], "left_out": "..."}
  Inserts backend/demo_fixture.json as saved records. No model calls.
  One photo is left out of the fixture for the live extraction.
  Regenerate with backend/make_demo_fixture.py.

POST /api/demo/prewarm                # translate every untranslated med
GET  /api/demo/status
  resp:  {"meds", "translated", "questions", "fixture"}

---

## Default times (confirm screen)

Offered when a scheduled med has no clock time on its label. Suggestions
only: each row needs its own tap to accept, or the med cannot be saved.
Saved as times_source "user". Never shifted for "after meal" etc.

  once a day / once daily / OD / 1 time daily      -> 09:00
  twice daily / 2 times daily / BD / twice a day   -> 09:00, 21:00
  3 times daily / three times daily / TDS / TID    -> 08:00, 14:00, 20:00
  4 times daily / four times daily / QDS / QID     -> 08:00, 12:00, 17:00, 21:00
  every morning / OM / mane                        -> 08:00
  at night / nightly / ON / nocte                  -> 21:00
  no match                                         -> bucket "drawer", no times

Case-insensitive. The short codes match as whole words; "ON" only when it
is the whole frequency text.

---

## Same-name flag

Two saved meds are flagged as a pair when
  - their names share a word of 4+ letters after normalising (uppercase,
    strip strengths, forms, bracketed text and punctuation), or
  - ONE model call over all saved names says they share an active
    ingredient (brand vs generic). If that call fails: string match only.

Both sit in the drawer bucket and get no doses until a human ticks
"I've checked this". Fixed wording, shown on confirm, day view, printout:
  "Two items here name the same medicine: {A} and {B}. We can't tell
   whether that's intended. Both are on your pharmacist list."
Never mention overdose or danger. Never merge. Never pick one.

---

## Translation

On save, ONE model call per medicine translates name, dose_text,
timing_text, purpose_text and cautions into every language. Cached in the
DB by med_id + lang; never translated on render. The translated name keeps
the original in brackets. The original English is ALWAYS shown underneath,
labelled "as printed on the label". The label is the source of truth.

---

## Scheduler (backend, one loop, runs every 30s)

- dose due now and not sent  -> send Telegram reminder; mark sent ONLY
                                after the send succeeds
- dose due >15min ago, taken_at is null, not escalated
                             -> send 2nd Telegram "⏰ {name} was due at
                                {time} and has not been logged yet.",
                                set escalated=true after it succeeds
- each message: up to 3 attempts, 2s apart. A definite failure (cannot
  connect, Telegram refuses) is retried. A read timeout may have been
  delivered, so it counts as a message and is not retried.
- all attempts fail -> ERROR log "REMINDER NOT SENT ...", send_error and
  fail_at set on the dose, red banner on the day view. That message is not
  tried again on later ticks. A failed first reminder still gets its
  second message at 15min, with its own 3 attempts.
- never send more than 2 messages per dose (doses.msgs)
- the box is independent: /api/device/pending alerts even when Telegram
  is down
- held meds (unticked same-name pair) get no doses

---

## Telegram

Long polling (no public URL needed). One chat id in .env. Plain `requests`.
Reminder: sendPhoto with the med's photo, HTML caption, inline button
"✅ Taken" (callback_data "taken:<dose_id>"). Falls back to sendMessage.
Caption, only non-empty fields:
  <b>{name}</b> / {dose_text} / {timing_text} / ⚠️ {cautions} /
  Compartment {compartment}
In another language: the translation first, then "As printed on the
label:" and the English.
Button -> dose taken with source="telegram", answerCallbackQuery "Logged",
caption gets "✅ Taken at HH:MM", keyboard removed.
Lid open (POST /api/device/event): plain sendMessage, sent in the background
after the doses are marked taken, same retry rules as a reminder:
  "📦 Compartment {N} opened at {HH:MM}" / "Logged as taken: {med names}"
  or, when no dose matched: "📦 Compartment {N} opened at {HH:MM} — no dose was due."
A failed send is logged and never affects the endpoint's response.
On boot and every 60s: getMe check, logged, exposed at /api/status.

---

## Firmware (ESP32-S3, Arduino)

WiFi credentials from a header file. USE A PHONE HOTSPOT, not venue wifi.

Loop:
  1. every 10s: GET /api/device/pending
     if alert -> LED on for that compartment, buzzer pulse
  2. reed switch pin change (debounce 50ms, LOW = lid open)
     -> POST /api/device/event
     -> LED off, buzzer off

Pins (agree once, write them here):
  REED_1 = GPIO 4
  LED_1  = GPIO 5
  BUZZER = GPIO 6

3.3V logic. Reed switch is a passive contact: one leg to GPIO with
INPUT_PULLUP, other leg to GND. No level shifting needed for that.

---

## Rules for every agent

- Do NOT write tests. No TDD. Ship working code.
- Do NOT refactor another agent's directory.
- Transcribe, never interpret. No label field is ever inferred from medical
  knowledge. Unreadable means empty.
- Never extract, store, log or print a patient identifier.
- If a label states no frequency, bucket = "drawer". Never guess times;
  default times are suggestions a human accepts one by one.
- No single model output is trusted: fields are verified by two models or
  confirmed by a human.
- The app never gives advice. It quotes labels, states observations, and
  defers to the pharmacist.
- If you are blocked for more than 10 minutes, stop and report.
