void setup() {
  Serial.begin(115200);
  pinMode(5, OUTPUT);
  digitalWrite(5, LOW);
}
void loop() {
  Serial.println("beep");
  digitalWrite(5, HIGH);
  delay(150);
  digitalWrite(5, LOW);
  delay(1500);
}
