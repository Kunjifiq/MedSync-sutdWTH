# Flashing the ESP32-S3 from the command line

Board: ESP32-S3-DevKitC-1 v1.1 — FQBN `esp32:esp32:esp32s3` (ESP32S3 Dev Module)

Run everything from the repo root (`sutdWTH/`).

## Which USB port on the board?

The DevKitC-1 has two USB sockets. Use the one labelled **UART**.
All commands below assume it. Serial output from `Serial.println` goes to
that port with the default build settings.

If you can only use the socket labelled **USB** (native USB), add
`--board-options CDCOnBoot=cdc` to every `compile` command, otherwise
the sketch runs but the serial monitor stays blank.

## 1. List connected boards

```sh
arduino-cli board list
```

Look for a line whose port is `/dev/cu.usbserial-XXXX` (UART socket) or
`/dev/cu.usbmodemXXXX` (USB socket). Ignore `Bluetooth-Incoming-Port` and
`debug-console`. Then set it once per terminal:

```sh
PORT=/dev/cu.usbserial-XXXX   # <- paste your real port here
```

No port showing? Try another cable (many USB-C cables are charge-only).

## 2. Compile

```sh
arduino-cli compile --fqbn esp32:esp32:esp32s3 firmware/test_alive
arduino-cli compile --fqbn esp32:esp32:esp32s3 firmware/test_reed
arduino-cli compile --fqbn esp32:esp32:esp32s3 firmware/test_wifi
```

Fill in `WIFI_SSID` / `WIFI_PASS` / `BACKEND_IP` at the top of
`firmware/test_wifi/test_wifi.ino` before compiling that one.

## 3. Upload

```sh
arduino-cli upload -p $PORT --fqbn esp32:esp32:esp32s3 firmware/test_alive
arduino-cli upload -p $PORT --fqbn esp32:esp32:esp32s3 firmware/test_reed
arduino-cli upload -p $PORT --fqbn esp32:esp32:esp32s3 firmware/test_wifi
```

Compile and upload in one step:

```sh
arduino-cli compile --upload -p $PORT --fqbn esp32:esp32:esp32s3 firmware/test_alive
```

The serial monitor must be closed while uploading (the port is busy otherwise).

If upload fails with "Failed to connect": hold **BOOT**, tap **RESET**,
release **BOOT**, then run the upload again and press **RESET** when it finishes.

## 4. Serial monitor at 115200

```sh
arduino-cli monitor -p $PORT --config baudrate=115200
```

Quit with `Ctrl-C`.

## The real firmware: medbox

Settings live in `firmware/medbox/config.h` (gitignored; copy
`config.example.h` if it is missing). The sensor polarity is the
`LID_OPEN_LEVEL` line at the top of that file.

```sh
arduino-cli compile --fqbn esp32:esp32:esp32s3 firmware/medbox
arduino-cli upload -p $PORT --fqbn esp32:esp32:esp32s3 firmware/medbox
arduino-cli monitor -p $PORT --config baudrate=115200
```

## What you should see

| Sketch       | Expected output                                                        |
|--------------|------------------------------------------------------------------------|
| `test_alive` | `board is alive` once a second                                         |
| `test_reed`  | `reed = 1` every 200 ms; `reed = 0` with magnet near; a `>>>>>>>> CHANGED` banner on each transition |
| `test_wifi`  | board IP, then `response code: 200` and a JSON body every 5 s          |

`test_reed` wiring: reed switch between **GPIO 4** and **GND** (no resistor
needed, the internal pull-up is on).

`test_wifi` notes: the ESP32 only joins 2.4 GHz networks, `BACKEND_IP` is the
laptop's LAN IP (`ipconfig getifaddr en0`), and the backend has to be started
with `--host 0.0.0.0` so the board can reach it.
