void setup() { Serial.begin(115200); }
void loop() {
  Serial.println("38 on");
  neopixelWrite(38, 60, 40, 0);
  delay(1000);
  neopixelWrite(38, 0, 0, 0);
  delay(500);
  Serial.println("48 on");
  neopixelWrite(48, 60, 40, 0);
  delay(1000);
  neopixelWrite(48, 0, 0, 0);
  delay(500);
}
