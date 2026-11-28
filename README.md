# MedSync

Built for SUTD What The Hack 2026.

A caregiver photographs the labels on a family member's medicines. MedSync reads each label word for word, asks the caregiver to confirm it, and turns the confirmed labels into a daily schedule. The schedule drives Telegram reminders and a pill box that knows when its lid has been opened.

## What it does

- **Reads labels, never interprets them.** Two models read each photo independently. Fields where they disagree are flagged for the caregiver to check. Nothing is saved until the caregiver confirms it.
- **Today view.** One card per time of day, with every medicine due then, a "Taken" tick and read-aloud.
- **Telegram reminders.** One message per dose with the label photo and a "✅ Taken" button. Works with a private chat or a group.
- **Pill box.** An ESP32 with a reed switch on the lid. Opening the lid at dose time marks the dose taken; the box lights up and buzzes when a dose is due.
- **Eight languages.** English, Chinese, Malay, Tamil, Tagalog, Bahasa Indonesia, Burmese and Bengali, on screen and read aloud.
- **Ask.** Answers questions by quoting the label. It refuses anything that needs a clinical judgement and points to a pharmacist instead.
- **Duplicate flag.** If two labels appear to be the same medicine, it says so and defers to the pharmacist.
- **Tablet count.** Optional count per medicine, reduced as doses are taken, with one "running low" message.
- **Pharmacist printout.** One page with every label as transcribed, plus the caregiver's questions.

## Safety posture

MedSync transcribes; it does not advise. It never recommends, ranks or suggests a medicine, never infers a dose or frequency that is not printed on the label, and never names anything to buy. Patient names and other identifiers on a label are not extracted, stored or logged. Anything the app adds that is not from the label (default reminder times, the AI "commonly used for" note, tablet counts) is marked as such on screen and on the printout.

## Repo layout

| Path | What it is |
|---|---|
| `backend/` | FastAPI server, SQLite database, Telegram bot, scheduler. One file: `main.py`. |
| `web/` | The web app. Plain HTML, CSS and JavaScript, served by the backend. No build step. |
| `extract/` | Label reading through the model gateway. |
| `firmware/` | ESP32-S3 pill box firmware (`medbox/`) and small hardware test sketches. |
| `CONTRACT.md` | The API and data contract the parts were built against. |
| `*.jpeg`, `pillbox/` | Photos of the hardware build. |

## Setup

You need Python 3.10 or newer. The steps below are for macOS or Linux.

### 1. Get the code

```sh
git clone https://github.com/Kunjifiq/MedSync-sutdWTH.git
cd MedSync-sutdWTH
```

### 2. Create `.env`

```sh
cp backend/.env.example .env
```

The file must sit in the repo root, not in `backend/`. Fill in:

| Key | Needed for |
|---|---|
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Reading label photos, translation, Ask. |
| `LLM_MODEL_B` | The second reader. Optional. |
| `TELEGRAM_BOT_TOKEN` | Reminders. Create a bot with [@BotFather](https://t.me/BotFather). |
| `TELEGRAM_CHAT_ID` | Where reminders go. See step 4. |

Without the Telegram keys the app still runs and reminders are written to the server log. The demo set (step 5) was read from real labels in advance, so it does not need a label photo.

### 3. Start the server

```sh
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn main:app --host 0.0.0.0 --port 8000
```

Open http://localhost:8000. The database (`backend/data.db`) is created on first start.

### 4. Connect Telegram

1. Put the bot token in `.env` and leave `TELEGRAM_CHAT_ID` empty.
2. Send the bot any message. It replies with the chat ID.
3. Put that in `.env` as `TELEGRAM_CHAT_ID=...`. The file is re-read on each send, so no restart is needed.

For a group: add the bot to the group, send `/start@YourBotName` there, and use the negative ID. The bot does not need to be an admin.

The header of the web app shows whether Telegram is reachable.

### 5. Try it

**With the demo set (fastest).** Open http://localhost:8000/demo and load the demo medicines. Then:

1. Open http://localhost:8000 to see the Today view.
2. On `/demo`, fire a reminder for any medicine. It arrives in Telegram straight away.
3. Tap "✅ Taken" in Telegram, or tick it in the app.
4. Open the Ask tab and try "what is the Sumatran for?", then "what should I take for a headache?" to see a quoted answer and a refusal.
5. Open http://localhost:8000/verification to see, field by field, where the two readers agreed.

**With your own labels.** On the main page, add a photo of a medicine label, check the transcription against the photo, set the times and save. This needs the gateway keys.

### 6. Pill box (optional)

Hardware: ESP32-S3-DevKitC-1, a reed switch between GPIO 4 and GND, a magnet on the lid, and an active buzzer on GPIO 5.

```sh
cp firmware/medbox/config.example.h firmware/medbox/config.h
```

Fill in the Wi-Fi name and password (2.4 GHz only) and the laptop's LAN IP, then:

```sh
arduino-cli compile --fqbn esp32:esp32:esp32s3 firmware/medbox
arduino-cli upload -p /dev/cu.usbserial-XXXX --fqbn esp32:esp32:esp32s3 firmware/medbox
```

`firmware/FLASH.md` has the full flashing notes and the test sketches. The laptop and the board must be on the same network.

Without the hardware, you can imitate a lid-open:

```sh
curl -X POST http://localhost:8000/api/device/event \
  -H 'content-type: application/json' \
  -d '{"device_id":"box1","compartment":1,"event":"opened"}'
```

## Limits

This is a hackathon prototype. It has no login, keeps one household's data in a local SQLite file, and has not been evaluated clinically. It is not a medical device.
