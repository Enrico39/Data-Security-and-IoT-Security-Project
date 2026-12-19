# Banco a due fattori collaudato — 2 dicembre 2026

Elegoo Uno R3 con lettore **RC522 MINI (`XFW-ETLIVE`)**, display **OLED HW-787AB**, **tastierino passivo 3×4** e **modulo LED bicolore (`KY-011`)**, collegato via USB al **Raspberry Pi Zero W** con il firmware [`firmware/terminal_2fa/terminal_2fa.ino`](../../firmware/terminal_2fa/terminal_2fa.ino) e il servizio Python [`gateway/`](../../gateway/README.md).
AS608, 74HC595, rotella e pulsanti del display sono scollegati.

![Cablaggio terminale 2FA collaudato](terminal_2fa_wiring.jpg)

| Elemento | Collegamenti sull’Uno |
|---|---|
| **RC522 MINI** | `SDA/SS` → **D10**, `MOSI` → **D11**, `MISO` → **D12**, `SCK` → **D13**. `3V3` e `RST` → **3,3 V**, `GND` comune, `IRQ` libero. |
| **Display OLED (HW-787AB)** | `OLED_SDA` → **A4**, `OLED_SCL` → **A5**, `VCC` → **3,3 V**, `GND` comune. I²C software senza pull-up a 5 V. |
| **Tastierino 3×4 (righe, contatti 1–4)** | Dall'alto in basso → **D7, D8, D9, A0**. |
| **Tastierino 3×4 (colonne, contatti 5–7)** | Da sinistra a destra → **A1, A2, A3**. Sette fili diretti, pull-up interne, nessuna alimentazione. |
| **LED bicolore (`KY-011`)** | Pin centrale (rosso) → **D5**, pin `S` (verde) → **D6**, pin `-` (GND) → **resistenza di limitazione in serie** (220 Ω–1 kΩ, necessaria perché `R1` sulla schedina è 0 Ω) → **GND**. |

Per la numerazione del tastierino mantenere l’orientamento della [calibrazione originale](../../tests/tastierino/test_keypad/README.md).
`D0`/`D1` sono riservati alla seriale USB verso il Raspberry Pi Zero W. `D2`–`D4` restano liberi sul cablaggio standard.

### Variante cablaggio tastierino — banco `gw-01` (19 dicembre 2026)

Sul banco **`gw-01` (Gabriel)** il connettore del tastierino 3×4 è cablato con ordine specchiato e la riga 4 è spostata su **`D4`** (lasciando `A0`, `D2`, `D3` liberi); tutti gli altri collegamenti (RC522, OLED su `A4`/`A5`, LED su `D5`/`D6`) restano invariati. Usare lo sketch dedicato [`firmware/terminal_2fa_gw01/terminal_2fa_gw01.ino`](../../firmware/terminal_2fa_gw01/terminal_2fa_gw01.ino):

| Elemento (banco `gw-01`) | Collegamenti sull’Uno |
|---|---|
| **Tastierino 3×4 (righe, contatti 1–4)** | Dall'alto in basso (`1 2 3`, `4 5 6`, `7 8 9`, `* 0 #`) → **A3, A2, A1, D4**. |
| **Tastierino 3×4 (colonne, contatti 5–7)** | Da sinistra a destra (`1 4 7 *`, `2 5 8 0`, `3 6 9 #`) → **D9, D8, D7**. |

### Note elettriche e architetturali

- **Posizione del LED sul banco:** nell'architettura di riferimento il LED (attuatore simulato) è previsto sui GPIO del Raspberry Pi; in questo montaggio di banco è collegato provvisoriamente ai pin `D5`/`D6` dell'Uno perché il Pi Zero W usato nella prova non dispone di header GPIO saldati. Il codice lato Pi (`gateway/led.py`) rimane predisposto per spostare il LED sui GPIO del Pi non appena disponibile un Pi con header.
- **Livelli SPI RC522:** nella prova di banco del 2 dicembre i segnali SPI erano diretti senza partitori; il cablaggio raccomandato per proteggere nel tempo gli ingressi a 3,3 V dell'RC522 prevede partitori **1 kΩ / 2 kΩ** su `D10`, `D11` e `D13` (`MISO` su `D12` resta diretto).

### Verbale del collaudo hardware — 2 dicembre 2026

Collaudo eseguito su **Elegoo Uno R3 + Raspberry Pi Zero W (`armv6l`, Python 3.13.5, Debian Trixie)** in modalità offline locale (`gateway/main.py` + `firmware/terminal_2fa/terminal_2fa.ino`):

- **Tempi crittografici misurati sul Pi Zero W:**
  - Canonicalizzazione `RFC 8785` + firma `ECDSA P-256`: **~200 ms**.
  - Verifica PIN `Argon2id` (`19 MiB, t=2, p=1`, minimo OWASP): **~2,01 s** (`12 MiB`: 1,33 s; `32 MiB`: 3,09 s).
- **Scenari verificati dal vivo con badge MIFARE Classic (Crypto1 settore 1) + PIN 4 cifre:**
  - **Scenario 1 (in turno, credenziali corrette):** `ACCESS_GRANTED` firmato e accodato in SQLite, LED passato da rosso a verde per 5 secondi, poi ritorno a rosso con evento `SIMULATED_UNLOCK_ENDED`.
  - **Scenario 2 (fuori turno, stesse credenziali corrette):** PIN verificato (`Argon2id` OK), accesso negato per policy (`ACCESS_DENIED`, `reason=OUT_OF_SHIFT`), LED rimasto rosso.
  - **Casi di errore verificati:** badge non registrato (`BADGE_UNKNOWN`), annullamento con `*` (`CANCELLED`), PIN errato (`PIN_WRONG`), challenge RF fallita (`BADGE_FAIL`).
- **Nota operativa sul Pi:** sul dispositivo usato era attivo un servizio di un altro progetto (`arkart-bridge.service`) che apriva la stessa porta `/dev/ttyACM*`; fermato il servizio, la comunicazione seriale è risultata pulita senza perdita di caratteri.

---

## Archivio del banco — 26 novembre 2026

Configurazione precedente senza LED bicolore sull'Uno, usata con lo [sketch di prova](../../tests/integrazione/test_rc522_oled_pin/test_rc522_oled_pin.ino) (stessi collegamenti per RC522, OLED e tastierino).

---

## Archivio del banco — 19 novembre 2026

**Riferimento per riprendere il montaggio senza rifare i collegamenti.**
Configurazione con Uno, 74HC595, tastierino, LED bicolore e RC522 MINI sui
pin personalizzati indicati dall'utente. **Restano da collegare impronta e
schermo**, inclusi encoder e CONFIRM secondo il piano sotto.

Il funzionamento del tastierino è stato confermato dopo la sostituzione di
un cavetto guasto. Per il LED non è stato registrato l'esito distinto dei
due colori. L'utente ha confermato che il badge veniva letto con questa
configurazione dopo la correzione del conflitto software su D12. È una prova
di lettura del badge, non di autenticazione Crypto1 o autorizzazione.

## Uno e 74HC595

| Pin fisico 74HC595 | Collegamento attuale |
| --- | --- |
| 16 — VCC | Uno 5V |
| 8 — GND | GND comune |
| 10 — /SRCLR | Uno 5V |
| 13 — /OE | GND comune |
| 14 — SER | Uno D11 |
| 11 — SRCLK | Uno D13 |
| 12 — RCLK / latch | Uno A0 |
| 1 — QB | Resistenza 1 kΩ in serie → riga tastierino `1 2 3` |
| 2 — QC | Resistenza 1 kΩ in serie → riga `4 5 6` |
| 3 — QD | Resistenza 1 kΩ in serie → riga `7 8 9` |
| 4 — QE | Resistenza 1 kΩ in serie → riga `* 0 #` |
| 5 — QF | Resistenza 1 kΩ in serie → contatto `S` del LED bicolore |
| 6 — QG | Resistenza 1 kΩ in serie → contatto centrale del LED |
| 15 — QA, 7 — QH, 9 — QH′ | Scollegati |

Il 595 è pilotato **in software**, senza `SPI.begin()` o transazioni SPI
hardware. Lo SPI hardware dell'Uno renderebbe D12/MISO un ingresso e
impedirebbe di usarlo come uscita di selezione per l'RFID.
Il condensatore da 100 nF fra VCC e GND resta raccomandato, ma non è
disponibile e non è stato montato nella prova riferita.

## Tastierino e LED

| Linea | Collegamento |
| --- | --- |
| Colonna `1 4 7 *` | Uno A1 direttamente |
| Colonna `2 5 8 0` | Uno A2 direttamente |
| Colonna `3 6 9 #` | Uno A3 direttamente |
| Contatto `-` del modulo LED | GND comune |

Le quattro righe sono nella tabella del 595. Il tastierino passivo non
richiede alimentazione propria. La numerazione del connettore derivata
dalla calibrazione non definisce da sola un verso sinistra/destra; conservare
i fili attuali e riferirsi ai gruppi di tasti sopra.

LED guardato come nella foto: LED in alto, componenti visibili, connettore in
basso; sinistro `-`, centrale primo canale, destro `S` secondo canale. Non è
ancora registrato quale dei due canali sia rosso o verde. Le due resistenze
da 1 kΩ del LED sono aggiuntive alle quattro delle righe; R1 marcata `0` sul
modulo non limita la corrente. È un LED da banco, non una decisione di
spostare il LED del varco finale dal Pi all'Uno.

## RC522 MINI — mappa personalizzata attuale

| Pin RC522 | Collegamento |
| --- | --- |
| SDA / SS | Uno **D12**, attraverso partitore |
| SCK | Uno **D10**, attraverso partitore |
| MOSI | Uno **D9**, attraverso partitore |
| MISO | Uno **D8**, diretto |
| 3V3 | Uno 3.3V |
| RST | 3.3V |
| GND | GND comune |
| IRQ | Scollegato |

Per ciascuno dei tre partitori, un terminale della **1 kΩ** va all'uscita
Uno e l'altro al nodo diretto al lettore. Dal medesimo nodo una **2 kΩ** va
a GND. I tre nodi segnale devono essere distinti; le masse sono comuni.
Servono quindi tre resistenze da 1 kΩ e tre da 2 kΩ per l'RFID, oltre alle
sei da 1 kΩ di tastierino/LED. Non usare le vecchie coordinate di breadboard
come se descrivessero automaticamente il montaggio attuale.

Non collegare l'RFID anche a D11/D13: qui il suo bus è separato dal 595.
Non alimentare RFID a 5 V e non collegare direttamente le tre uscite Uno
agli ingressi del lettore senza i partitori.

## Collegamenti ancora mancanti — pin riservati

| Componente / segnale futuro | Pin Uno riservato | Stato |
| --- | --- | --- |
| OLED SDA | A4 | Da collegare; driver software solo LOW/INPUT senza pull-up a 5 V |
| OLED SCL | A5 | Da collegare; stesso vincolo di SDA |
| Display 3V3 / GND | 3.3V / GND comune | Da collegare; verificare budget 3,3 V insieme al lettore |
| Display ENCODER_A | D2 | Da collegare e integrare nel firmware, senza pull-up a 5 V |
| Display ENCODER_B | D3 | Da collegare e integrare nel firmware, senza pull-up a 5 V |
| Display CONFIRM | D4 | Da collegare e integrare nel firmware, senza pull-up a 5 V |
| Display BACK / ENCODER_PUSH | Nessuno | Restano scollegati; `*` previsto per indietro/annullamento |
| TX sensore impronta → RX Uno | D5 | Riservato; modulo, livelli e pinout da confermare |
| TX Uno → RX sensore impronta | D6 | Riservato; adattamento dei livelli da confermare prima del cablaggio |
| Alimentazione impronta | Da confermare sul modulo reale | Non dedurre tensione o colori dei fili dal solo nome AS608 |

D0/D1 restano riservati alla seriale USB verso il Pi. **D7 resta libero**;
D8/D9 sono ora occupati dall'RFID. Con i sette segnali futuri del display e
del sensore si occupano 17 dei 18 GPIO disponibili dopo D0/D1, senza contare
le uscite aggiuntive del 595. Questo è un conteggio dei pin, non una prova
di compatibilità elettrica o temporale dell'insieme.

## Sketch da mantenere insieme al cablaggio

Usare [test_terminal_soft_spi.ino](../../tests/integrazione/test_terminal_soft_spi/test_terminal_soft_spi.ino),
con `soft_rfid_driver.h` e `oled_ui.h` nella stessa cartella e libreria
**MFRC522v2**. Monitor seriale **9600 baud**. Tasti fittizi 1/2/0: canale S,
centrale e LED spento. L'UID è stampato solo per diagnostica con badge di prova.

Lo sketch include già la gestione grafica OLED, anche se qui lo schermo è
segnato ancora da collegare: senza display il bus va in timeout e riprova.
Non implementa ancora impronta, encoder, CONFIRM, sessioni o autenticazione.
Prima di collegare quelle periferiche servirà adattare il firmware; non
caricare i relativi sketch isolati sul banco completo.

Dettagli e limiti in [test_terminal_soft_spi](../../tests/integrazione/test_terminal_soft_spi/README.md)
e nel [piano di integrazione](terminal_integration.md). I tre scenari di
accesso finale non sono ancora verificati con questo montaggio.
