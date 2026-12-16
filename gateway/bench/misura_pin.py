"""Misure sulla resistenza del PIN del gateway, per la relazione.

Usa il codice vero del gateway, senza hardware:

1. spazio dei PIN: conta i PIN di sei cifre accettati da validate_pin()
   (crypto_utils.py), cioè quelli fra cui generate_secure_pin() sceglie,
   e quelli scartati per ciascun motivo;
2. attacco online alla porta: con un badge clonato e senza conoscere il PIN,
   l'attaccante prova PIN sbagliati appena il varco glielo consente. I blocchi
   sono quelli di GatewayStore (db.py), su un database SQLite temporaneo, con
   un orologio simulato: si registra quando avviene ogni tentativo fino al
   blocco definitivo. Il tempo di digitazione e di verifica è trascurato, quindi
   i tempi sono il minimo possibile per l'attaccante;
3. attacco offline alla scheda di memoria: chi copia la microSD ottiene i
   verificatori Argon2id e può provare tutti i PIN ammessi sul proprio
   computer. Si misura su questo computer il tempo di una verifica Argon2id
   con i parametri del gateway (PIN_HASHER) e, per confronto, il tempo per
   calcolare SHA-256 di tutti i PIN ammessi.

Nessun PIN reale e nessuna chiave: il database e l'operatore di prova sono
temporanei e vengono cancellati alla fine.

Uso, dalla cartella gateway/ (con le dipendenze del gateway):
    python bench/misura_pin.py
Scrive in docs/relazione/analisi/dati/ i file pin-spazio.csv, pin-online.csv
e pin-offline.csv.
"""

from __future__ import annotations

import csv
import hashlib
import os
import statistics
import sys
import tempfile
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

GATEWAY_DIR = Path(__file__).resolve().parents[1]
if str(GATEWAY_DIR) not in sys.path:
    sys.path.insert(0, str(GATEWAY_DIR))

from crypto_utils import (  # noqa: E402
    PIN_HASHER,
    PIN_LENGTH,
    generate_secure_pin,
    hash_pin,
    validate_pin,
    verify_pin,
)
from db import GatewayStore  # noqa: E402

DATI = GATEWAY_DIR.parent / "docs" / "relazione" / "analisi" / "dati"

#: Ripetizioni della verifica Argon2id per stimarne il tempo.
RIPETIZIONI_ARGON2 = 20
#: Ripetizioni del calcolo di SHA-256 su tutti i PIN ammessi.
RIPETIZIONI_SHA256 = 5
#: Istante iniziale dell'orologio simulato (qualunque, fisso per ripetibilità).
T0 = datetime(2026, 11, 25, 9, 0, 0, tzinfo=timezone.utc)


def scrivi_csv(nome: str, intestazione: list[str], righe: list[list[object]]) -> None:
    """Scrive un CSV nella cartella dei dati della relazione."""
    DATI.mkdir(parents=True, exist_ok=True)
    with (DATI / nome).open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(intestazione)
        w.writerows(righe)
    print(f"scritto {DATI / nome}")


def spazio_dei_pin() -> list[str]:
    """Conta i PIN ammessi e scartati da validate_pin(); restituisce gli ammessi."""
    ammessi: list[str] = []
    scartati: Counter[str] = Counter()
    for n in range(10 ** PIN_LENGTH):
        pin = f"{n:0{PIN_LENGTH}d}"
        ok, motivo = validate_pin(pin)
        if ok:
            ammessi.append(pin)
        else:
            scartati[motivo] += 1
    righe: list[list[object]] = [["ammessi", len(ammessi)]]
    righe += [[motivo, conteggio] for motivo, conteggio in scartati.most_common()]
    scrivi_csv("pin-spazio.csv", ["categoria", "pin"], righe)
    print(f"PIN ammessi: {len(ammessi)} su {10 ** PIN_LENGTH}")
    return ammessi


def attacco_online(ammessi: list[str]) -> None:
    """Simula l'attacco alla porta contro i blocchi veri di GatewayStore."""
    with tempfile.TemporaryDirectory(prefix="misura-pin-") as cartella:
        store = GatewayStore(Path(cartella) / "gateway.db")
        pin_vero = generate_secure_pin()
        verificatore = hash_pin(pin_vero)
        store.upsert_operator("op-prova", "soggetto-di-prova", verificatore)
        tentativi = (p for p in ammessi if p != pin_vero)
        adesso = T0
        righe: list[list[object]] = []
        while True:
            # Stesso ordine del controller: prima il blocco, poi la verifica.
            if store.is_operator_locked("op-prova", adesso):
                operatore = store.get_operator_by_subject("soggetto-di-prova")
                if operatore is None or operatore.permanently_locked:
                    break
                adesso = operatore.locked_until  # attende la fine del blocco
                continue
            ipotesi = next(tentativi)
            if verify_pin(verificatore, ipotesi):  # non accade: le ipotesi sono sbagliate
                raise RuntimeError("PIN indovinato: la simulazione non è valida")
            totale, bloccato_fino, definitivo = store.record_pin_failure("op-prova", adesso)
            if definitivo:
                esito = "blocco definitivo"
            elif bloccato_fino is not None:
                esito = f"blocco di {int((bloccato_fino - adesso).total_seconds())} s"
            else:
                esito = "errato"
            righe.append([totale, int((adesso - T0).total_seconds()), esito])
        store.close()
    scrivi_csv("pin-online.csv", ["tentativo", "istante_s", "esito"], righe)
    print(f"Attacco online: {len(righe)} tentativi in {righe[-1][1]} s, poi blocco definitivo")


def attacco_offline(ammessi: list[str]) -> None:
    """Misura su questo computer Argon2id (parametri del gateway) e SHA-256."""
    verificatore = hash_pin(generate_secure_pin())
    tempi_argon2 = []
    for i in range(RIPETIZIONI_ARGON2):
        ipotesi = ammessi[(i * 7919) % len(ammessi)]
        inizio = time.perf_counter()
        verify_pin(verificatore, ipotesi)
        tempi_argon2.append(time.perf_counter() - inizio)

    tempi_sha256 = []
    for _ in range(RIPETIZIONI_SHA256):
        codificati = [p.encode() for p in ammessi]
        inizio = time.perf_counter()
        for p in codificati:
            hashlib.sha256(p).digest()
        tempi_sha256.append((time.perf_counter() - inizio) / len(ammessi))

    thread = os.cpu_count() or 1
    righe = []
    for funzione, tempi in [("SHA-256", tempi_sha256), ("Argon2id", tempi_argon2)]:
        media = statistics.fmean(tempi)
        righe.append([
            funzione, len(tempi), f"{media:.9f}", f"{min(tempi):.9f}", f"{max(tempi):.9f}",
            len(ammessi), thread, f"{media * len(ammessi):.3f}", f"{media * len(ammessi) / thread:.3f}",
        ])
        print(f"{funzione}: {media * 1000:.4f} ms per PIN, tutti i PIN in {media * len(ammessi):.1f} s con un thread")
    scrivi_csv("pin-offline.csv", [
        "funzione", "ripetizioni", "s_per_pin_media", "s_per_pin_min", "s_per_pin_max",
        "pin_ammessi", "thread", "s_tutti_un_thread", "s_tutti_tutti_thread",
    ], righe)
    print(f"Parametri Argon2id del gateway: memoria {PIN_HASHER.memory_cost} KiB, "
          f"iterazioni {PIN_HASHER.time_cost}, parallelismo {PIN_HASHER.parallelism}")


def main() -> None:
    """Esegue le tre misure e scrive i CSV."""
    ammessi = spazio_dei_pin()
    attacco_online(ammessi)
    attacco_offline(ammessi)


if __name__ == "__main__":
    main()
