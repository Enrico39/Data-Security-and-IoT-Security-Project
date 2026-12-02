# Valutazione di sicurezza e privacy del firmware `terminal_2fa`

Revisione di [`terminal_2fa.ino`](terminal_2fa.ino) e del flusso definito in [`README.md`](README.md) secondo i criteri di **IoT Security**, **Sicurezza dei Dati** e **GDPR**.

> **Nota:** questa valutazione riguarda il codice attuale del firmware (revisione del 2 dicembre 2026) ed evidenzia sia i punti già solidi sia le migliorie ancora da implementare (sull'Arduino Uno e sul futuro servizio Python del Raspberry Pi).

---

## 1. Punti di forza (da mantenere e valorizzare)

| Aspetto | Evidenza nel codice | Valore (IoT / Data Security / GDPR) |
| --- | --- | --- |
| **Separazione dei ruoli** | L'Uno legge badge e tastierino e mostra istruzioni; non decide accessi né memorizza credenziali o contatori. | Corretto delegare policy, Argon2id e throttling al Pi (SQLite): l'Uno è facilmente resettabile e privo di orologio/storage sicuro. |
| **Macchina a stati con sessione** | `receiveFrame()` (righe 66–92) controlla fase, formato dell'ID (16 cifre hex) e corrispondenza con `session`. | Rifiuta comandi fuori fase, replay su vecchie sessioni e frame >31 byte (`discardFrame`). |
| **Zeroization del PIN in RAM** | `clearPin()` (righe 38–42) azzera `pinDigits` con puntatore `volatile`, chiamato subito dopo l'invio (`pollKeypad`, riga 157) e in `finish()`. | Impedisce al compilatore AVR-GCC di ottimizzare via la pulizia della memoria; riduce la permanenza del segreto in RAM. |
| **Anti-enumeration sul display** | Le cifre sono subito mascherate (`*`, riga 173); su `DENY` compare sempre il generico `ACCESSO NEGATO`. | Non espone a osservatori esterni né il PIN né il motivo specifico del diniego (badge sconosciuto, revocato, fuori turno, PIN errato o blocco). |
| **Tasto `*` e timeout unico** | `*` cancella una cifra o annulla a campo vuoto; il timeout di 30 s decorre dal badge senza azzerarsi alle correzioni. | Impedisce di tenere bloccato il terminale all'infinito (anti-DoS fisico) e mantiene un flusso prevedibile. |
| **Chiusura sessione RFID** | `pollBadge()` chiama sempre `PICC_HaltA()` e `PCD_StopCrypto1()` (righe 119–120). | Evita che la carta resti attiva nello stato crittografico dopo il tentativo. |
| **Nessuna persistenza locale** | Nessuna scrittura su EEPROM/Flash dell'Uno. | Sostituzione o smaltimento del terminale non espongono dati personali (art. 5 e 25 GDPR). |

---

## 2. Criticità e lacune rilevate

### A. Sicurezza dei Dati (Autenticazione, Throttling e Protocollo)

1. **PIN a 4 cifre + blocco fisso di 60 s dopo 3 errori (lato Pi, proposto nel README)**
   - **Problema:** 4 cifre offrono solo $10\,000$ combinazioni. Un blocco fisso di 60 s che si azzera sempre permette circa 3 tentativi/minuto (~180/ora): con un badge clonato si può esaurire l'intero spazio dei PIN in ~2,3 giorni.
   - **Azione consigliata (servizio Pi):** adottare **backoff progressivo** (es. 3 errori → 60 s, 6 errori → 5 min, 9 errori → 15 min o blocco amministrativo persistito in SQLite) e valutare PIN a **6 cifre** ($1\,000\,000$ combinazioni, più allineato a NIST SP 800-63B / OWASP).

2. **Race condition sul timeout in `WaitingResult` (`terminal_2fa.ino`, righe 194–198)**
   - **Problema:** la finestra di 30 s comprende sia la digitazione sia l'attesa della risposta del Pi. Se l'utente preme `#` al 29° secondo e il Raspberry Pi Zero W impiega 1–2 s per `Argon2id`, l'Uno scade mostrando `TEMPO SCADUTO` mentre il Pi potrebbe aver appena autorizzato l'accesso e acceso il LED verde.
   - **Azione consigliata:** separare il timeout di digitazione (30 s dal badge) da una breve finestra dedicata all'attesa della risposta dopo l'invio del PIN (es. 5 s in stato `WaitingResult`).

3. **Quinta cifra = annullamento immediato (`terminal_2fa.ino`, righe 168–171)**
   - **Problema:** una pressione accidentale oltre la 4ª cifra chiude la sessione con `TROPPE CIFRE` e invia `CANCEL`, sporcando l'audit con falsi annullamenti.
   - **Azione consigliata:** ignorare ulteriori cifre oltre la lunghezza attesa (coerentemente con `#` ignorato quando `count < 4`), lasciando a `*` la cancellazione e a `#` la conferma.

### B. IoT Security (Resilienza, Hardware e Canale)

4. **Possibile stallo permanente in stato `Offline` (`terminal_2fa.ino`, riga 189)**
   - **Problema:** `READY` viene inviato una sola volta in `setup()` e al termine di `Result`. Se il servizio Python sul Pi si avvia dopo l'Uno o si riavvia senza reset DTR della seriale, l'Uno resta bloccato su `ATTESA PI` a tempo indeterminato.
   - **Azione consigliata:** in `phase == Offline && readerReady`, ripetere `READY` periodicamente (es. ogni 2–3 s) finché non arriva `ARM`.

5. **Assenza di Watchdog Timer (WDT)**
   - **Problema:** disturbi elettrici su SPI (RC522) o I²C software (OLED) possono bloccare il microcontrollore senza recupero automatico.
   - **Azione consigliata:** abilitare il Watchdog Timer hardware dell'ATmega328P (`avr/wdt.h`, es. 2 s o 4 s) per garantire il riavvio in stato sicuro (`Offline`, LED rosso lato Pi).

6. **Parser seriale fragile con terminatore `\r\n` (`terminal_2fa.ino`, riga 102)**
   - **Problema:** `c < ' '` imposta `discardFrame = true` anche su `\r` (`0x0D`). Se un client o monitor seriale trasmette CRLF (`\r\n`), l'intero comando viene scartato silenziosamente.
   - **Azione consigliata:** ignorare esplicitamente `'\r'` in `pollSerial()` mantenendo `'\n'` come terminatore di riga.

7. **Limiti strutturali noti (da dichiarare e motivare all'esame)**
   - **Chiave MIFARE Classic pubblica (`0xFF`×6, riga 114) e Crypto1:** la challenge-response del settore 1 è verificata funzionalmente ma Crypto1 è compromesso e la chiave è di fabbrica; non dimostra resistenza a clonazione, replay o relay.
   - **Seriale USB in chiaro (righe 153–156):** il PIN viaggia in chiaro tra Arduino e Pi. Accettabile per la demo **solo** con l'assunzione di installazione incassata in perimetro fisico fidato; in caso di bus esposto andrebbe introdotta cifratura autenticata lightweight (es. Ascon-128 o ChaCha20-Poly1305) con contatore anti-replay, verificando prima i limiti di SRAM/Flash dell'Uno.

### C. GDPR e Minimizzazione dei Dati

8. **Buffer `reader.uid` non azzerato in RAM (`terminal_2fa.ino`, righe 111–137)**
   - **Problema:** `pinDigits` viene azzerato con `volatile`, ma `reader.uid.uidByte` (identificativo personale indiretto ai sensi del GDPR) resta in RAM fino alla carta successiva.
   - **Azione consigliata:** azzerare `reader.uid.uidByte` e `reader.uid.size` subito dopo l'invio di `BADGE_OK` e in `finish()`, rendendo coerente la minimizzazione in memoria per entrambi i fattori.

9. **Trasparenza (art. 13 GDPR)**
   - **Nota di contesto:** in un impianto reale il terminale fisico va accompagnato da informativa sul trattamento dei log di accesso e sul periodo di conservazione (già modellato lato backend/blockchain con `AuditAnchor.eraseBatch`).

---

## 3. Checklist di hardening proposta

### Lato Arduino Uno (`firmware/terminal_2fa/terminal_2fa.ino`)
- [ ] Inviare `READY` ogni ~2–3 s mentre `phase == Offline && readerReady`.
- [ ] Separare il timeout di `WaitingResult` (es. 5 s dopo l'invio del PIN) dal timeout di digitazione (30 s dal badge).
- [ ] Ignorare `'\r'` in `pollSerial()` senza attivare `discardFrame`.
- [ ] Azzerare `reader.uid` in RAM subito dopo `BADGE_OK` e in `finish()`.
- [ ] Valutare abilitazione del Watchdog Timer (`avr/wdt.h`).
- [ ] Valutare se ignorare la 5ª cifra invece di annullare la sessione.

### Lato servizio Raspberry Pi (da implementare)
- [ ] Sostituire il blocco fisso di 60 s con **backoff progressivo** persistito in SQLite (valutando anche PIN a 6 cifre).
- [ ] Normalizzare sempre l'UID ricevuto (esadecimale maiuscolo) prima di calcolare `HMAC-SHA256(K_pseud, badge_uid)`.
- [ ] Verificare che nessun log del Pi registri mai PIN o UID in chiaro.
