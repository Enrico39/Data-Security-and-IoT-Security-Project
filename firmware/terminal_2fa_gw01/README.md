# Variante firmware terminale 2FA — banco `gw-01` (Gabriel)

Copia di [`../terminal_2fa/`](../terminal_2fa/) adattata al solo cablaggio fisico del tastierino 3×4 sul banco **`gw-01`**.

## Unica differenza rispetto a `firmware/terminal_2fa/terminal_2fa.ino`

- **Righe tastierino (`rows`):** `{A3, A2, A1, 4}` (invece di `{7, 8, 9, A0}` — connettore del tastierino montato specchiato e riga 4 spostata su `D4`).
- **Colonne tastierino (`cols`):** `{9, 8, 7}` (invece di `{A1, A2, A3}`).

Protocollo seriale, PIN a 6 cifre, challenge Crypto1 su settore 1, messaggi `ERRORE LETTURA` / `RIPROVA`, LED su `D5`/`D6` e OLED su `A4`/`A5` sono identici a [`../terminal_2fa/README.md`](../terminal_2fa/README.md).
