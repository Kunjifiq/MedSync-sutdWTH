// Copy to config.h (gitignored) and fill in.

// ---- SENSOR POLARITY: flip here, and only here, if the reed is re-taped ----
// The level digitalRead(SENSOR_PIN) returns while the lid is OPEN.
//   LOW  : 1 = closed, 0 = open   (current taped hardware)
//   HIGH : 0 = closed, 1 = open
#define LID_OPEN_LEVEL LOW

// ESP32 is 2.4 GHz only. BACKEND_IP is the laptop's LAN IP (not localhost),
// and the backend must listen on 0.0.0.0, not 127.0.0.1.
#define WIFI_SSID    "YOUR_WIFI_SSID"
#define WIFI_PASS    "YOUR_WIFI_PASSWORD"
#define BACKEND_IP   "192.168.x.x"
#define BACKEND_PORT 8000

#define DEVICE_ID    "box1"
#define COMPARTMENT  1
#define SENSOR_PIN   4

// Onboard WS2812. 48 on DevKitC-1 v1.0, 38 on v1.1. -1 = no LED, serial only.
#define LED_PIN      48

// Active buzzer, powered straight from the GPIO: module + / VCC on BUZZER_PIN,
// module signal pin NOT connected. Flip BUZZER_SOUND_LEVEL if rewired.
#define BUZZER_PIN         5
#define BUZZER_SOUND_LEVEL HIGH
#define BUZZER_ENABLED     1   // 0 = mute (LED and events still work)
