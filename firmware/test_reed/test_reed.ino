// test_reed: reed switch between GPIO 4 and GND, internal pull-up.
// Magnet near  -> switch closed -> reads 0 (LOW)
// Magnet away  -> switch open   -> reads 1 (HIGH)

const int REED_PIN = 4;

int lastValue = -1;

void setup() {
  Serial.begin(115200);
  pinMode(REED_PIN, INPUT_PULLUP);
}

void loop() {
  int value = digitalRead(REED_PIN);

  if (lastValue != -1 && value != lastValue) {
    Serial.println();
    Serial.print(">>>>>>>> CHANGED: ");
    Serial.print(lastValue);
    Serial.print(" -> ");
    Serial.print(value);
    Serial.println(value == LOW ? "  (magnet near / closed) <<<<<<<<"
                                : "  (magnet away / open) <<<<<<<<");
    Serial.println();
  }
  lastValue = value;

  Serial.print("reed = ");
  Serial.println(value);
  delay(200);
}
