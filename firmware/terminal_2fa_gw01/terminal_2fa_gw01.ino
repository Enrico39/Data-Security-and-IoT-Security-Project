#include <SPI.h>
#include <MFRC522.h>
#include "oled_ui.h"

MFRC522 reader(10, 0xFF);
// Cablaggio banco gw-01: connettore tastierino invertito e riga 4 su D4 (al posto di A0).
const byte rows[] = {A3, A2, A1, 4};
const byte cols[] = {9, 8, 7};
const byte ledRedPin = 5;
const byte ledGreenPin = 6;
const char keys[] = "123456789*0#";

enum Phase { Offline, Badge, WaitingPin, Entering, WaitingResult, Result };
enum LedState { LedOff, LedRed, LedGreen };
Phase phase = Offline;
char session[17], pinDigits[7], frame[32];
byte count, used;
bool discardFrame, readerReady, armed;
char candidate;
unsigned long started, changed, resultAt, lastReadyAt, resultWaitAt;

char scanKey() {
  char found = 0;
  for (byte r = 0; r < 4; ++r) {
    digitalWrite(rows[r], LOW);
    pinMode(rows[r], OUTPUT);
    delayMicroseconds(50);
    for (byte c = 0; c < 3; ++c) {
      if (digitalRead(cols[c]) == LOW) found = found ? '!' : keys[3*r+c];
    }
    pinMode(rows[r], INPUT);
  }
  return found;
}

void screen(const char* title, const char* detail = "") {
  setLine(2, title);
  setLine(4, detail);
  dirty = true;
}

void clearPin() {
  volatile char* data = pinDigits;
  for (byte i = 0; i < sizeof(pinDigits); ++i) data[i] = 0;
  count = 0;
}

void clearUid() {
  volatile byte* data = reader.uid.uidByte;
  for (byte i = 0; i < sizeof(reader.uid.uidByte); ++i) data[i] = 0;
  reader.uid.size = 0;
}

void emitMessage(const __FlashStringHelper* verb) {
  Serial.print(verb);
  Serial.print(' ');
  Serial.println(session);
}

void setLed(LedState state) {
  digitalWrite(ledRedPin, state == LedRed ? HIGH : LOW);
  digitalWrite(ledGreenPin, state == LedGreen ? HIGH : LOW);
}

void finish(const char* message, LedState led = LedOff) {
  clearPin();
  clearUid();
  session[0] = 0;
  phase = Result;
  resultAt = millis();
  setLed(led);
  screen(message);
}

bool validId(const char* id) {
  if (strlen(id) != 16) return false;
  for (byte i = 0; i < 16; ++i) {
    if (!(id[i] >= '0' && id[i] <= '9') && !(id[i] >= 'A' && id[i] <= 'F')) return false;
  }
  return true;
}

void receiveFrame() {
  char* id = strchr(frame, ' ');
  if (!id) return;
  *id++ = 0;
  if (!validId(id)) return;
  if (phase == Offline && readerReady && strcmp(frame, "ARM") == 0) {
    strcpy(session, id);
    phase = Badge;
    screen("AVVICINA BADGE");
    emitMessage(F("ARMED"));
    return;
  }
  if (strcmp(id, session) != 0) return;
  if (strcmp(frame, "CANCEL") == 0) {
    finish("ANNULLATO");
  } else if (phase == WaitingPin && strcmp(frame, "ASK") == 0) {
    candidate = scanKey();
    changed = millis();
    armed = false;
    phase = Entering;
    screen("INSERISCI PIN");
  } else if ((phase == WaitingPin || phase == WaitingResult) && strcmp(frame, "DENY") == 0) {
    finish("ACCESSO NEGATO", LedRed);
  } else if (phase == WaitingResult && strcmp(frame, "ALLOW") == 0) {
    finish("ACCESSO CONSENTITO", LedGreen);
  }
}

void pollSerial() {
  for (byte budget = 32; budget && Serial.available(); --budget) {
    char c = Serial.read();
    if (c == '\r') {
      continue;
    } else if (c == '\n') {
      frame[used] = 0;
      if (!discardFrame) receiveFrame();
      used = 0;
      discardFrame = false;
    } else if (c < ' ' || c > '~' || used >= sizeof(frame) - 1) {
      discardFrame = true;
    } else if (!discardFrame) {
      frame[used++] = c;
    }
  }
}

bool isReadError(MFRC522::StatusCode status) {
  return status == MFRC522::STATUS_TIMEOUT
      || status == MFRC522::STATUS_COLLISION
      || status == MFRC522::STATUS_CRC_WRONG;
}

void pollBadge() {
  if (!reader.PICC_IsNewCardPresent()) return;
  const MFRC522::StatusCode selectStatus = reader.PICC_Select(&reader.uid);
  if (selectStatus != MFRC522::STATUS_OK) {
    reader.PICC_HaltA();
    reader.PCD_StopCrypto1();
    clearUid();
    if (isReadError(selectStatus)) screen("ERRORE LETTURA", "RIPROVA");
    return;
  }
  const byte size = reader.uid.size;
  const bool validCard = (size == 4 || size == 7 || size == 10)
      && reader.PICC_GetType(reader.uid.sak) == MFRC522::PICC_TYPE_MIFARE_1K;
  MFRC522::StatusCode authStatus = MFRC522::STATUS_ERROR;
  if (validCard) {
    MFRC522::MIFARE_Key demoKey;
    memset(demoKey.keyByte, 0xFF, sizeof(demoKey.keyByte));  // Chiave A pubblica del banco.
    authStatus = reader.PCD_Authenticate(MFRC522::PICC_CMD_MF_AUTH_KEY_A, 4,
                                         &demoKey, &reader.uid);
  }
  reader.PICC_HaltA();
  reader.PCD_StopCrypto1();
  if (validCard && isReadError(authStatus)) {
    clearUid();
    screen("ERRORE LETTURA", "RIPROVA");
    return;
  }
  if (!validCard || authStatus != MFRC522::STATUS_OK) {
    emitMessage(F("BADGE_FAIL"));
    finish("BADGE NON ACCETTATO", LedRed);
    return;
  }
  started = millis();
  phase = WaitingPin;
  Serial.print(F("BADGE_OK "));
  Serial.print(session);
  Serial.print(' ');
  for (byte i = 0; i < size; ++i) {
    if (reader.uid.uidByte[i] < 16) Serial.print('0');
    Serial.print(reader.uid.uidByte[i], HEX);
  }
  Serial.println();
  clearUid();
  screen("ATTENDI");
}

void pollKeypad() {
  char key = scanKey();
  if (key != candidate) {
    candidate = key;
    changed = millis();
  }
  if (millis() - changed < 35) return;
  if (!key) { armed = true; return; }
  if (!armed) return;
  armed = false;
  if (key == '!') return;
  if (key == '#') {
    if (count != 6) return;
    phase = WaitingResult;
    resultWaitAt = millis();
    Serial.print(F("PIN "));
    Serial.print(session);
    Serial.print(' ');
    Serial.println(pinDigits);
    clearPin();
    screen("ATTENDI");
    return;
  }
  if (key == '*' && count == 0) {
    emitMessage(F("CANCEL"));
    finish("ANNULLATO");
    return;
  }
  if (key == '*') pinDigits[--count] = 0;
  else if (count < 6) pinDigits[count++] = key;
  else {
    emitMessage(F("CANCEL"));
    finish("TROPPE CIFRE", LedRed);
    return;
  }
  char mask[] = "******";
  mask[count] = 0;
  screen("INSERISCI PIN", mask);
}

void setup() {
  Serial.begin(9600);
  pinMode(ledRedPin, OUTPUT);
  pinMode(ledGreenPin, OUTPUT);
  setLed(LedOff);
  for (byte col : cols) pinMode(col, INPUT_PULLUP);
  releaseBus();
  SPI.begin();
  reader.PCD_Init();
  delay(50);
  byte version = reader.PCD_ReadRegister(MFRC522::VersionReg);
  readerReady = version != 0 && version != 0xFF;
  setLine(0, "TERMINALE 2FA");
  screen(readerReady ? "ATTESA PI" : "ERRORE SPI");
  Serial.println(readerReady ? F("READY") : F("ERROR RFID"));
  lastReadyAt = millis();
}

void loop() {
  pollDisplay();
  if (phase == Offline && readerReady && millis() - lastReadyAt >= 2000UL) {
    Serial.println(F("READY"));
    lastReadyAt = millis();
  }
  if (((phase == WaitingPin || phase == Entering) && millis() - started >= 30000UL)
      || (phase == WaitingResult && millis() - resultWaitAt >= 6000UL)) {
    emitMessage(F("TIMEOUT"));
    finish("TEMPO SCADUTO");
  }
  if (phase == Result && millis() - resultAt >= 5000UL) {
    phase = Offline;
    setLed(LedOff);
    screen("ATTESA PI");
    Serial.println(F("READY"));
    lastReadyAt = millis();
  }
  pollSerial();
  if (phase == Badge) pollBadge();
  if (phase == Entering) pollKeypad();
}
