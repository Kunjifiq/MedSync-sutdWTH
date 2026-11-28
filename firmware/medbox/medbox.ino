// medbox: one-compartment pill box.
//   - every 10s: GET /api/device/pending -> amber LED while a dose is due
//   - lid closed -> open: POST /api/device/event {"event":"opened"}
//
// The sensor runs in loop() and never waits on the network. All WiFi and
// HTTP work happens in netTask, so a slow or dead backend cannot make the
// box miss a lid-open.

#include <WiFi.h>
#include <HTTPClient.h>
#include <atomic>
#include "config.h"

const unsigned long DEBOUNCE_MS       = 50;
const unsigned long POLL_MS           = 10000;
const unsigned long POST_RETRY_MS     = 2000;
const unsigned long POST_GIVE_UP_MS   = 120000;  // drop an undelivered open after 2 min
const unsigned long WIFI_RETRY_MS     = 10000;
const int           HTTP_TIMEOUT_MS   = 4000;

#define STR_(x) #x
#define STR(x) STR_(x)

char pendingUrl[128];
char eventUrl[128];
const char* EVENT_BODY =
  "{\"device_id\":\"" DEVICE_ID "\",\"compartment\":" STR(COMPARTMENT)
  ",\"event\":\"opened\"}";

// ---- shared between loop() (sensor + LED) and netTask (WiFi + HTTP) ----
std::atomic<uint32_t>      openSeq(0);       // bumped by loop() on every closed -> open
std::atomic<unsigned long> openAtMs(0);      // millis() of the latest open
std::atomic<bool>          ledWanted(false); // amber on/off; only loop() touches the LED

// ---------------------------------------------------------------- LED ----

// Blinks amber for as long as ledWanted is true; off the moment it is not.

const unsigned long LED_ON_MS  = 500;
const unsigned long LED_OFF_MS = 500;

bool ledShown = false;  // alert state last acted on
bool ledLit = false;    // what the LED is physically showing
unsigned long ledStartMs = 0;

void ledWrite(bool lit) {
  if (lit == ledLit) return;
  ledLit = lit;
  if (LED_PIN >= 0) {
    if (lit) rgbLedWrite(LED_PIN, 60, 25, 0);  // amber
    else     rgbLedWrite(LED_PIN, 0, 0, 0);
  }
}

void ledApply() {
  bool want = ledWanted.load();
  unsigned long now = millis();
  if (want != ledShown) {
    ledShown = want;
    if (want) ledStartMs = now;  // the blink starts lit
    Serial.printf("[led] %s\n", want ? "AMBER blinking" : "off");
  }
  ledWrite(want && (now - ledStartMs) % (LED_ON_MS + LED_OFF_MS) < LED_ON_MS);
}

// ------------------------------------------------------------- buzzer ----
// No state of its own: it sounds only while ledWanted is true, so anything
// that turns the amber LED off silences it on the same pass of loop().
// Pattern while on: BEEP_ON_MS of sound, BEEP_OFF_MS of silence, repeating.

const unsigned long BEEP_ON_MS  = 150;
const unsigned long BEEP_OFF_MS = 350;

bool buzzerSounding = false;
bool buzzerWasWanted = false;
unsigned long beepStartMs = 0;

void buzzerWrite(bool sound) {
  if (sound == buzzerSounding) return;
  buzzerSounding = sound;
  digitalWrite(BUZZER_PIN, sound ? BUZZER_SOUND_LEVEL : !BUZZER_SOUND_LEVEL);
}

void buzzerTick() {
  bool want = BUZZER_ENABLED && ledWanted.load();
  unsigned long now = millis();
  if (want && !buzzerWasWanted) beepStartMs = now;  // first beep starts with the LED
  buzzerWasWanted = want;
  buzzerWrite(want && (now - beepStartMs) % (BEEP_ON_MS + BEEP_OFF_MS) < BEEP_ON_MS);
}

// ------------------------------------------------------------- sensor ----

bool lidOpen;          // debounced state
int  lastRaw;
unsigned long lastRawChangeMs;

bool rawIsOpen(int raw) { return raw == LID_OPEN_LEVEL; }

void sensorTick() {
  int raw = digitalRead(SENSOR_PIN);
  unsigned long now = millis();

  if (raw != lastRaw) {
    lastRaw = raw;
    lastRawChangeMs = now;
    return;
  }
  if (now - lastRawChangeMs < DEBOUNCE_MS) return;
  if (rawIsOpen(raw) == lidOpen) return;

  lidOpen = rawIsOpen(raw);
  if (lidOpen) {
    Serial.printf("[lid] closed -> OPEN (pin=%d), sending event\n", raw);
    openAtMs.store(now);
    openSeq.fetch_add(1);
    ledWanted.store(false);
  } else {
    Serial.printf("[lid] open -> closed (pin=%d), ignored\n", raw);
  }
}

// --------------------------------------------------------------- WiFi ----

bool wifiWasUp = false;
unsigned long lastWifiAttemptMs = 0;

void wifiBegin() {
  Serial.printf("[wifi] connecting to %s\n", WIFI_SSID);
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  lastWifiAttemptMs = millis();
}

// Returns true while connected. Never waits: kicks off a new attempt every
// WIFI_RETRY_MS and reports the outcome on a later call.
bool wifiTick() {
  bool up = WiFi.status() == WL_CONNECTED;
  if (up && !wifiWasUp) {
    Serial.printf("[wifi] connected, board IP: %s\n",
                  WiFi.localIP().toString().c_str());
  } else if (!up && wifiWasUp) {
    Serial.printf("[wifi] LOST (status=%d)\n", WiFi.status());
    wifiBegin();
  } else if (!up && millis() - lastWifiAttemptMs > WIFI_RETRY_MS) {
    Serial.printf("[wifi] still down (status=%d), retrying\n", WiFi.status());
    wifiBegin();
  }
  wifiWasUp = up;
  return up;
}

// --------------------------------------------------------------- HTTP ----

// Minimal lookups for the flat JSON the backend returns; tolerant of spaces.
// Returns the text right after `"key":`, or "" if the key is absent.
String jsonValue(const String& body, const char* key) {
  int i = body.indexOf(String("\"") + key + "\"");
  if (i < 0) return "";
  i = body.indexOf(':', i);
  if (i < 0) return "";
  String rest = body.substring(i + 1);
  rest.trim();
  return rest;
}

void pollPending() {
  uint32_t seqBefore = openSeq.load();

  HTTPClient http;
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.begin(pendingUrl);
  int code = http.GET();

  if (code <= 0) {
    // Negative codes are client-side errors (refused, timeout, ...),
    // meaning the request never got an HTTP response.
    Serial.printf("[poll] FAILED: %d %s\n", code, http.errorToString(code).c_str());
    http.end();
    return;
  }
  String body = http.getString();
  http.end();
  Serial.printf("[poll] %d %s\n", code, body.c_str());
  if (code != 200) return;

  bool alert = jsonValue(body, "alert").startsWith("true");
  bool mine  = alert && jsonValue(body, "compartment").toInt() == COMPARTMENT;

  // The lid opened while this request was in flight: the answer is stale.
  if (openSeq.load() != seqBefore) return;
  ledWanted.store(mine);
}

bool postOpened() {
  HTTPClient http;
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.begin(eventUrl);
  http.addHeader("Content-Type", "application/json");
  Serial.printf("[event] POST %s\n", EVENT_BODY);
  int code = http.POST(EVENT_BODY);

  if (code <= 0) {
    Serial.printf("[event] FAILED: %d %s\n", code, http.errorToString(code).c_str());
    http.end();
    return false;
  }
  String body = http.getString();
  http.end();
  Serial.printf("[event] %d %s\n", code, body.c_str());
  if (code != 200) return false;

  String ids = jsonValue(body, "matched_dose_ids");
  int close = ids.indexOf(']');
  if (close >= 0) ids = ids.substring(0, close + 1);
  Serial.printf("[event] matched_dose_ids: %s\n", ids.c_str());
  ledWanted.store(false);
  return true;
}

void netTask(void*) {
  uint32_t sentSeq = 0;           // last open the backend acknowledged
  unsigned long lastPostMs = 0;
  unsigned long lastPollMs = 0;
  bool polledOnce = false;

  wifiBegin();
  for (;;) {
    bool up = wifiTick();
    unsigned long now = millis();
    uint32_t seq = openSeq.load();

    if (seq != sentSeq && now - openAtMs.load() > POST_GIVE_UP_MS) {
      Serial.println("[event] GAVE UP: lid-open not delivered within 2 min, dropped");
      sentSeq = seq;
    }

    if (up && seq != sentSeq && (lastPostMs == 0 || now - lastPostMs >= POST_RETRY_MS)) {
      lastPostMs = millis();
      if (postOpened()) {
        sentSeq = seq;
        lastPostMs = 0;
      } else {
        Serial.printf("[event] will retry in %lus\n", POST_RETRY_MS / 1000);
      }
    } else if (up && (!polledOnce || now - lastPollMs >= POLL_MS)) {
      polledOnce = true;
      lastPollMs = now;
      pollPending();
    }

    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

// -------------------------------------------------------------- setup ----

void setup() {
  // First thing, so the buzzer is held silent from the start: no chirp at boot.
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, !BUZZER_SOUND_LEVEL);

  Serial.begin(115200);
  delay(1000);

  snprintf(pendingUrl, sizeof(pendingUrl),
           "http://%s:%d/api/device/pending?device_id=%s",
           BACKEND_IP, BACKEND_PORT, DEVICE_ID);
  snprintf(eventUrl, sizeof(eventUrl),
           "http://%s:%d/api/device/event", BACKEND_IP, BACKEND_PORT);

  Serial.printf("\n[boot] medbox device=%s compartment=%d backend=%s:%d buzzer=%s\n",
                DEVICE_ID, COMPARTMENT, BACKEND_IP, BACKEND_PORT,
                BUZZER_ENABLED ? "on" : "MUTED");

  if (LED_PIN >= 0) rgbLedWrite(LED_PIN, 0, 0, 0);

  // Starting state only. No event on boot, whatever it reads.
  pinMode(SENSOR_PIN, INPUT_PULLUP);
  lastRaw = digitalRead(SENSOR_PIN);
  lastRawChangeMs = millis();
  lidOpen = rawIsOpen(lastRaw);
  Serial.printf("[boot] lid is %s (pin=%d, open level=%d), no event sent\n",
                lidOpen ? "OPEN" : "closed", lastRaw, LID_OPEN_LEVEL);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  xTaskCreatePinnedToCore(netTask, "net", 8192, nullptr, 1, nullptr, 0);
}

void loop() {
  sensorTick();
  ledApply();
  buzzerTick();
  delay(2);
}
