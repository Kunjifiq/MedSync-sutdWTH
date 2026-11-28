"""Medication label photo -> list of Med dicts (CONTRACT.md Med model, without id).

Public interface (imported by backend):

    extract_meds(image_b64: str) -> list[dict]

Safety rule: TRANSCRIBE, NEVER INTERPRET. The model only copies text that is
printed on the label. Anything that cannot be parsed comes back as empty
fields for the human to fill in, never as a guess.

Calls the model gateway (OpenAI-compatible chat completions). Config from
<repo root>/.env: LLM_BASE_URL, LLM_MODEL, LLM_API_KEY.
"""

import base64
import binascii
import json
import os
import re
import ssl
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

MAX_TOKENS = 4000
RETRY_MAX_TOKENS = 8000  # reasoning tokens eat max_tokens; one retry on "length"
TIMEOUT_S = 180

PROMPT = """You transcribe medication labels from a photo for a medication-reminder product used by elderly patients. A human checks your output against the photo afterwards.

Your only job is to copy text that is printed on the label. You are a transcriber, not a pharmacist.

The one rule that matters: never write anything that is not visibly printed on the label in this photo. If a field is absent, cut off, blurred, covered by glare, or you are not sure what it says, return an empty string "" for that field. A blank is safe, because the human fills it in. A plausible-looking guess is dangerous, because the human may not notice it and a patient may take the wrong dose. NEVER infer a dose or a frequency from what you know about the drug (its usual dose, usual frequency, usual warnings), and never use that knowledge to "correct" a field. If you can read the drug name but not the dose, the dose is "".

Text that is cut off at the edge of the photo, the label, a fold or a sticker: transcribe only the characters that are actually visible and stop there. Never complete a cut-off word or sentence, even when the missing part is obvious; if the first letters of a word are missing, write the word without them. If text is blurred or unreadable rather than cut off, return "" for that field. Do not fix spelling, expand abbreviations, translate, or reword. Keep the label's own wording and numbers. Joining a sentence that wraps across lines with single spaces is fine.

The photo may be rotated or sideways, and the label may be on a bag, box, bottle or blister pack. One photo may show several medications: return one item per medication, and never merge text from one label into another.

Fields, for each medication:

- name: the medication name line exactly as printed, including the strength and form if they are printed as part of that line (for example "PARACETAMOL 500MG TAB"). Not the patient's name, not the pharmacy or clinic name (that goes in source_clinic).
- dose_text: the amount to take each time, exactly as printed (for example "TAKE TWO TABLETS", "Take 1.0 tablet(s)", "1 tablet", "10ml"). Only the amount-per-time wording, not the frequency.
- frequency_text: how often to take it, exactly as printed (for example "4 TIMES DAILY", "twice a day", "every morning", "every 6 hours"). If the label says it is taken only as needed, include that wording here exactly as printed (for example "3 TIMES DAILY WHEN NECESSARY", "when required", "PRN"). If the label does not state how often to take it, this is "".
- timing_text: printed instructions about when or how to take it relative to food, sleep or time of day (for example "TAKE HALF TO ONE HOUR BEFORE FOOD", "after food", "AFTER MEAL", "at bedtime", "MAY BE TAKEN WITH OR WITHOUT FOOD"). Never put what the medicine is for in this field. "" if none is printed.
- purpose_text: what the label says the medicine is for, exactly as printed (for example "for Migraine", "FOR STOMACH PAIN/CRAMPS.", "Fever/Headache/Pain", "Nausea or Vomiting", "FOR ANTI-INFLAMMATORY / SWELLING"). Only if the label prints it; never work it out from the drug name. "" if none is printed.
- cautions: printed warnings and precautions for this medication, exactly as printed, joined with a single space (for example "MAY CAUSE DROWSINESS. DO NOT DRIVE OR OPERATE MACHINERY.", "DO NOT TAKE MORE THAN 8 TABLETS IN 24 HOURS."). Leave out generic storage lines such as "KEEP AWAY FROM CHILDREN". "" if none is printed.
- bucket: exactly one of "scheduled", "asneeded", "drawer", decided only from the text printed on the label:
    "asneeded" if the label says PRN / when necessary / when required / as required / if needed, even when it also prints a frequency;
    otherwise "scheduled" if a frequency is printed;
    otherwise "drawer".
- times: clock times printed on the label as times to take the medication, as 24-hour "HH:MM" strings. Only actual clock times printed on the label. "twice daily", "morning", "bedtime" and the like are not clock times; never convert them into times. Dates, expiry dates, phone numbers, quantities and codes are not clock times. Always [] unless bucket is "scheduled", and almost always [] anyway.

- source_clinic: the name of the clinic, pharmacy or hospital that dispensed the medicine, exactly as printed on the label (for example "Lifeline Medical Group Sengkang Pte Ltd", "SENGKANG GENERAL HOSPITAL, Inpatient Pharmacy", "Unity"). The organisation's name only: not its address, phone, fax, registration number or website. Never a person's name. "" if no provider name is printed; never guess it from the label's layout or colours.

Patient identifiers: NEVER extract them, even when they are clearly visible. That means the patient's name, NRIC / FIN / passport or any ID number (including partly masked ones such as XXXXX123A), date of birth, age, home address, phone number, and any case, bed, ward or prescription number. None of these may appear in any field, in whole or in part. If a line mixes medicine text with a patient identifier, copy the medicine text and leave the identifier out.

Ignore handwriting added on top of the label, barcodes, quantities, dates, batch numbers and addresses.

Output: return ONLY a JSON object, with no prose, no markdown, no code fences and no preamble, in exactly this shape:

{"items": [{"name": "", "dose_text": "", "frequency_text": "", "timing_text": "", "purpose_text": "", "cautions": "", "source_clinic": "", "bucket": "drawer", "times": []}]}

One entry in "items" per medication label in the photo. If the photo shows no readable medication label, return {"items": []}."""

TEXT_FIELDS = ("name", "dose_text", "frequency_text", "timing_text", "purpose_text", "cautions", "source_clinic")
BUCKETS = ("scheduled", "asneeded", "drawer")


# ---------------------------------------------------------------- environment

def _load_dotenv():
    """Load KEY=VALUE lines from <repo root>/.env without overriding real env vars."""
    path = REPO_ROOT / ".env"
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):]
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and not os.environ.get(key):
            os.environ[key] = value


# ---------------------------------------------------------------- image input

def _sniff_media_type(raw: bytes):
    if raw[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if raw[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return None


def parse_image_b64(image_b64: str):
    """Accept raw base64 or a data: URL. Return (media_type, clean_base64)."""
    if not isinstance(image_b64, str) or not image_b64.strip():
        raise ValueError("image_b64 is empty")
    s = image_b64.strip()
    declared = None
    if s[:5].lower() == "data:":
        header, sep, s = s.partition(",")
        if not sep:
            raise ValueError("malformed data: URL (no comma)")
        declared = header[5:].split(";")[0].strip().lower() or None
        if declared == "image/jpg":
            declared = "image/jpeg"
    s = re.sub(r"\s+", "", s).replace("-", "+").replace("_", "/")
    s += "=" * (-len(s) % 4)
    try:
        raw = base64.b64decode(s, validate=True)
    except (binascii.Error, ValueError) as e:
        raise ValueError(f"image_b64 is not valid base64: {e}") from None
    if not raw:
        raise ValueError("image_b64 decodes to zero bytes")
    media_type = _sniff_media_type(raw) or declared
    if media_type not in ("image/jpeg", "image/png", "image/gif", "image/webp"):
        raise ValueError(
            f"unsupported image type {media_type!r}; need JPEG, PNG, GIF or WebP"
        )
    return media_type, base64.b64encode(raw).decode("ascii")


# ------------------------------------------------------------ response -> Med

_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_FENCE_RE = re.compile(r"^\s*```[a-zA-Z]*\s*\n?(.*?)\n?\s*```\s*$", re.DOTALL)


def blank_item() -> dict:
    """All-empty Med: what the human sees when the response could not be parsed."""
    return {
        "name": "",
        "dose_text": "",
        "frequency_text": "",
        "timing_text": "",
        "purpose_text": "",
        "cautions": "",
        "source_clinic": "",
        "bucket": "drawer",
        "times": [],
        "times_source": "user",
        "photo_path": "",
        "compartment": None,
    }


def to_med(item: dict) -> dict:
    """One model item -> full Med dict without id. Copies, never fills in."""
    out = blank_item()
    for f in TEXT_FIELDS:
        v = item.get(f, "")
        out[f] = " ".join(v.split()) if isinstance(v, str) else ""

    bucket = item.get("bucket")
    out["bucket"] = bucket if bucket in BUCKETS else "drawer"

    times = []
    raw_times = item.get("times")
    if out["bucket"] == "scheduled" and isinstance(raw_times, list):
        for t in raw_times:
            if isinstance(t, str) and _HHMM_RE.match(t.strip()) and t.strip() not in times:
                times.append(t.strip())
        times.sort()
    out["times"] = times
    out["times_source"] = "label" if times else "user"
    return out


def parse_content(content) -> list:
    """Model answer text -> list of Med dicts. Any parse failure -> one blank item."""
    if not isinstance(content, str):
        return [blank_item()]
    text = content.strip()
    m = _FENCE_RE.match(text)
    if m:
        text = m.group(1).strip()
    try:
        payload = json.loads(text)
    except ValueError:
        return [blank_item()]

    if isinstance(payload, dict) and isinstance(payload.get("items"), list):
        raw_items = payload["items"]
    elif isinstance(payload, dict) and "name" in payload:
        raw_items = [payload]  # a bare single Med object
    elif isinstance(payload, list):
        raw_items = payload
    else:
        return [blank_item()]

    result = []
    for item in raw_items:
        if not isinstance(item, dict):
            return [blank_item()]
        med = to_med(item)
        if any(med[f] for f in TEXT_FIELDS):  # drop fully blank items
            result.append(med)
    return result


# ------------------------------------------------------------------ API call

def _ssl_context():
    """Verify TLS against the OS trust store (the laptop sits behind a TLS-inspecting
    gateway whose CA is in the macOS keychain, not in Python's bundle)."""
    try:
        import truststore
    except ImportError:
        return ssl.create_default_context()
    return truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)


def _post_chat(base_url: str, key: str, model: str, messages: list, max_tokens: int) -> dict:
    body = {"model": model, "max_tokens": max_tokens, "messages": messages}
    req = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        data=json.dumps(body).encode("utf-8"),
        headers={"x-api-key": key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S, context=_ssl_context()) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"model gateway returned HTTP {e.code}: {detail}") from None
    except urllib.error.URLError as e:
        raise RuntimeError(f"model gateway unreachable: {e.reason}") from None


def _call_model(media_type: str, data: str, model: str = "") -> str:
    """Label photo -> the model's answer text. model overrides LLM_MODEL (pass B)."""
    return _complete([
        {
            "role": "user",
            "content": [
                {"type": "text", "text": PROMPT},
                {"type": "image_url", "image_url": {"url": f"data:{media_type};base64,{data}"}},
            ],
        }
    ], model)


def complete_text(prompt: str, system: str = "") -> str:
    """Text-only call (translation, Q&A, same-ingredient check). Same gateway, same rules."""
    messages = [{"role": "system", "content": system}] if system else []
    return _complete(messages + [{"role": "user", "content": prompt}])


def parse_json(content):
    """Model answer text -> parsed JSON, or None if it cannot be parsed."""
    if not isinstance(content, str):
        return None
    text = content.strip()
    m = _FENCE_RE.match(text)
    if m:
        text = m.group(1).strip()
    try:
        return json.loads(text)
    except ValueError:
        return None


def _complete(messages: list, model: str = "") -> str:
    """Return choices[0].message.content. Raises if the answer was truncated."""
    _load_dotenv()
    base_url = os.environ.get("LLM_BASE_URL")
    model = model or os.environ.get("LLM_MODEL")
    key = os.environ.get("LLM_API_KEY")
    missing = [
        n
        for n, v in (("LLM_BASE_URL", base_url), ("LLM_MODEL", model), ("LLM_API_KEY", key))
        if not v
    ]
    if missing:
        raise RuntimeError(f"{', '.join(missing)} not set in {REPO_ROOT / '.env'}")

    for max_tokens in (MAX_TOKENS, RETRY_MAX_TOKENS):
        resp = _post_chat(base_url, key, model, messages, max_tokens)
        try:
            choice = resp["choices"][0]
        except (KeyError, IndexError, TypeError):
            raise RuntimeError("Gateway response has no choices[0]") from None
        if choice.get("finish_reason") == "length":
            continue  # truncated: never parse it, retry once with more room
        # reasoning_content / thinking_blocks are ignored on purpose
        return (choice.get("message") or {}).get("content")
    raise RuntimeError(
        f"model output truncated (finish_reason=length) even at max_tokens={RETRY_MAX_TOKENS}"
    )


# ------------------------------------------------- dual-pass verification
# Every photo is read twice, by two different models, at the same time. A field
# counts as verified only when both readings agree. Nothing from a single model
# is trusted on its own.

MODEL_B_DEFAULT = "bedrock.claude-sonnet-4-6"  # pass B; override with LLM_MODEL_B
VERIFY_FIELDS = TEXT_FIELDS + ("bucket",)


_PUNCT_RE = re.compile(r"[.,;:/()\[\]\-']")


def _norm(v) -> str:
    """Comparison only: case, whitespace and punctuation (. , ; : / ( ) [ ] - ') are
    ignored. Stored values are never changed by this."""
    return " ".join(_PUNCT_RE.sub("", str(v or "")).split()).casefold()


def _norm_strict(v) -> str:
    """Case and whitespace only: tells a punctuation-only difference from an exact match."""
    return " ".join(str(v or "").split()).casefold()


def _usable(items) -> bool:
    return isinstance(items, list) and items != [blank_item()]  # [blank] = unparseable answer


def _pair(items_a: list, items_b: list) -> list:
    """Line up the two readings of a photo, medicine by medicine."""
    if len(items_a) == len(items_b):
        return list(zip(items_a, items_b))
    rest = list(items_b)
    pairs = []
    for a in items_a:
        b = next((x for x in rest if _norm(x["name"]) == _norm(a["name"])), None)
        if b is not None:
            rest.remove(b)
        pairs.append((a, b))
    return pairs + [(None, b) for b in rest]  # seen by one pass only


def _merge(a, b) -> dict:
    """Two readings of one label -> one Med. A field both agree on keeps its value;
    a field they differ on comes back "" with BOTH readings kept for a human to choose."""
    a, b = a or blank_item(), b or blank_item()
    out = dict(a)
    fields = {}
    for f in TEXT_FIELDS:
        ok = _norm(a[f]) == _norm(b[f])
        fields[f] = {"verified": ok, "a": a[f], "b": b[f]}
        if ok and _norm_strict(a[f]) != _norm_strict(b[f]):
            fields[f]["punct"] = True  # differed in punctuation only; pass A kept verbatim
        if not ok:
            out[f] = ""
    ok = a["bucket"] == b["bucket"]
    fields["bucket"] = {"verified": ok, "a": a["bucket"], "b": b["bucket"]}
    if not ok:
        out["bucket"] = "drawer"
    if out["bucket"] != "scheduled" or a["times"] != b["times"]:
        out["times"], out["times_source"] = [], "user"
    out["verify"] = {"mode": "dual", "fields": fields}
    return out


def models_used() -> dict:
    """The two model ids, for the verification page."""
    _load_dotenv()
    return {"a": os.environ.get("LLM_MODEL") or "", "b": os.environ.get("LLM_MODEL_B") or MODEL_B_DEFAULT}


def _single(item: dict) -> dict:
    """Second pass unavailable: every field is marked unverified, never verified."""
    out = dict(item)
    out["verify"] = {
        "mode": "single",
        "fields": {f: {"verified": False, "a": item[f], "b": None} for f in VERIFY_FIELDS},
    }
    return out


def extract_meds(image_b64: str) -> list[dict]:
    """Photo (raw base64 or data: URL) -> list of Med dicts without id, each with a
    "verify" record: {"mode": "dual"|"single", "fields": {field: {verified, a, b}}}.

    Both passes run concurrently, so the second adds no latency. If one pass fails
    for any reason the other is used alone and everything is marked unverified.
    Raises ValueError for a bad image, RuntimeError only when both passes fail.
    """
    media_type, data = parse_image_b64(image_b64)
    _load_dotenv()
    model_b = os.environ.get("LLM_MODEL_B") or MODEL_B_DEFAULT
    with ThreadPoolExecutor(max_workers=2) as pool:
        fut_a = pool.submit(_call_model, media_type, data)
        fut_b = pool.submit(_call_model, media_type, data, model_b)
        items_a = items_b = err_a = None
        try:
            items_a = parse_content(fut_a.result())
        except Exception as e:
            err_a = e
        try:
            items_b = parse_content(fut_b.result())
        except Exception:
            items_b = None
    if _usable(items_a) and _usable(items_b):
        return [_merge(a, b) for a, b in _pair(items_a, items_b)]
    if _usable(items_a):
        return [_single(x) for x in items_a]
    if _usable(items_b):
        return [_single(x) for x in items_b]
    if err_a is not None:
        raise err_a
    return [_single(x) for x in items_a]  # unparseable: one blank, unverified item
