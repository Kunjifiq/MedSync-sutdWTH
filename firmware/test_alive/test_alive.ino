// test_alive: proves the board boots, runs our code, and serial works.

void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.println("board is alive");
  delay(1000);
}
