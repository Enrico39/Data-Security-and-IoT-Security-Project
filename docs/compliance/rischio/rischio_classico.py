"""Analisi del rischio classica secondo la Lezione 10 del corso di Sicurezza dei Dati.

Per ogni trattamento del registro:

1. Rischio inerente = Impatto x Probabilità, entrambi su scala 1-4 (range 1-16).
2. Livello di controllo = media a peso uniforme dei controlli applicabili, ognuno
   valutato 0, 0,5 o 1:
   - trattamenti elettronici: 14 domini ISO/IEC 27001:2013 (i non applicabili,
     con valore null, sono esclusi e il peso si ridistribuisce sugli altri);
   - trattamenti cartacei: 4 controlli (ruoli, periodicità, procedure, misure fisiche);
   - trattamenti cartacei/elettronici: si prende il minore dei due livelli.
3. Rischio residuo = Rischio inerente x (1 - Livello di controllo).
4. Il rischio residuo è ricondotto alla scala qualitativa a 8 livelli.

Uso, dalla cartella docs/compliance/rischio/:
    python3 rischio_classico.py                 legge classico-input.json
    python3 rischio_classico.py --scrivi         scrive anche risultati-classico.md

Usa solo la libreria standard di Python (3.9 o successivo).
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

QUI = Path(__file__).resolve().parent

#: Scala qualitativa a 8 livelli della Lezione 10: (limite superiore, livello, fascia).
#: La tabella della lezione ha intervalli contigui (0-2, 2-4, ...): qui sono
#: chiusi a destra, quindi un valore di confine appartiene al livello inferiore
#: (4 è "Molto-Basso", 16 è "Molto-Alto") e lo 0 è "Trascurabile".
SCALA_8 = [
    (2, "Trascurabile", "Trascurabile"),
    (4, "Molto-Basso", "Trascurabile"),
    (6, "Basso", "Basso"),
    (8, "Medio-Basso", "Basso"),
    (10, "Medio", "Medio"),
    (12, "Medio-Alto", "Medio"),
    (14, "Alto", "Alto"),
    (16, "Molto-Alto", "Alto"),
]


def livello(valore: float) -> tuple[str, str]:
    """Riconduce un valore di rischio (0-16) al livello e alla fascia della scala a 8 valori.

    Args:
        valore: rischio fra 0 e 16.

    Returns:
        Coppia (livello, fascia), per esempio ("Medio-Basso", "Basso").

    Raises:
        ValueError: se il valore è fuori dall'intervallo 0-16.
    """
    if not 0 <= valore <= 16:
        raise ValueError(f"rischio fuori scala: {valore}")
    for limite, nome, fascia in SCALA_8:
        if valore <= limite:
            return nome, fascia
    raise AssertionError("non raggiungibile")


def livello_controllo(controlli: list[dict]) -> float:
    """Media a peso uniforme dei controlli applicabili (valore diverso da null).

    Args:
        controlli: elenco di controlli con il campo "valore" (0, 0.5, 1 o null).

    Returns:
        Livello di controllo fra 0 e 1.

    Raises:
        ValueError: se un valore non è 0, 0,5 o 1, o se nessun controllo è applicabile.
    """
    applicabili = [c["valore"] for c in controlli if c["valore"] is not None]
    for v in applicabili:
        if v not in (0, 0.5, 1):
            raise ValueError(f"valore di controllo non ammesso: {v}")
    if not applicabili:
        raise ValueError("nessun controllo applicabile")
    return sum(applicabili) / len(applicabili)


def analizza(dati: dict) -> list[dict]:
    """Calcola rischio inerente, controllo e rischio residuo di ogni trattamento.

    Args:
        dati: contenuto di classico-input.json.

    Returns:
        Un dizionario per trattamento con tutti i valori intermedi.
    """
    elettronico = livello_controllo(dati["controlli_elettronici"])
    cartaceo = livello_controllo(dati["controlli_cartacei"])
    risultati = []
    for t in dati["trattamenti"]:
        for campo in ("impatto", "probabilita"):
            if t[campo] not in (1, 2, 3, 4):
                raise ValueError(f"{t['id']}: {campo} deve essere fra 1 e 4")
        inerente = t["impatto"] * t["probabilita"]
        if t["tipologia"] == "elettronico":
            controllo = elettronico
        elif t["tipologia"] == "cartaceo":
            controllo = cartaceo
        elif t["tipologia"] == "cartaceo/elettronico":
            controllo = min(elettronico, cartaceo)
        else:
            raise ValueError(f"{t['id']}: tipologia sconosciuta {t['tipologia']}")
        residuo = inerente * (1 - controllo)
        risultati.append({
            "id": t["id"],
            "nome": t["nome"],
            "tipologia": t["tipologia"],
            "impatto": t["impatto"],
            "probabilita": t["probabilita"],
            "inerente": inerente,
            "livello_inerente": livello(inerente)[0],
            "controllo": controllo,
            "residuo": residuo,
            "livello_residuo": livello(residuo)[0],
            "fascia_residuo": livello(residuo)[1],
        })
    return risultati


def tabella_markdown(dati: dict, risultati: list[dict]) -> str:
    """Rende i risultati come tabella Markdown, con i livelli di controllo."""
    elettronico = livello_controllo(dati["controlli_elettronici"])
    cartaceo = livello_controllo(dati["controlli_cartacei"])
    righe = [
        "# Risultati dell'analisi del rischio classica",
        "",
        "Generato da `rischio_classico.py` a partire da `classico-input.json`. Non modificare a mano: "
        "cambiare gli ingressi e rilanciare lo script.",
        "",
        f"- Livello di controllo dei trattamenti elettronici: **{elettronico:.3f}**",
        f"- Livello di controllo dei trattamenti cartacei: **{cartaceo:.3f}**",
        "",
        "| Trattamento | Tipologia | I | P | Rischio inerente | Controllo | Rischio residuo | Livello residuo |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for r in risultati:
        righe.append(
            f"| {r['id']} — {r['nome']} | {r['tipologia']} | {r['impatto']} | {r['probabilita']} | "
            f"{r['inerente']} ({r['livello_inerente']}) | {r['controllo']:.3f} | {r['residuo']:.2f} | "
            f"{r['livello_residuo']} (fascia {r['fascia_residuo']}) |"
        )
    return "\n".join(righe) + "\n"


def main() -> None:
    """Legge gli ingressi, stampa i risultati e, con --scrivi, li salva in Markdown."""
    parser = argparse.ArgumentParser(description="Analisi del rischio classica (Lezione 10).")
    parser.add_argument("--input", default=QUI / "classico-input.json", type=Path)
    parser.add_argument("--scrivi", action="store_true", help="scrive risultati-classico.md")
    args = parser.parse_args()

    dati = json.loads(args.input.read_text(encoding="utf-8"))
    risultati = analizza(dati)
    testo = tabella_markdown(dati, risultati)
    print(testo)
    if args.scrivi:
        uscita = QUI / "risultati-classico.md"
        uscita.write_text(testo, encoding="utf-8")
        print(f"scritto {uscita.name}")


if __name__ == "__main__":
    main()
