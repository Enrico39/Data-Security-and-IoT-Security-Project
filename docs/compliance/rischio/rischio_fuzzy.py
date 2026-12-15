"""Analisi del rischio fuzzy secondo lo schema della Lezione 10 (Fattibilità/Impatto).

Per ogni minaccia del modello delle minacce:

1. Fattibilità = 8,22 x V x C x P x U, con i valori delle metriche di
   sfruttabilità di CVSS v3.1 (vettore, complessità, privilegi, interazione).
   L'intervallo possibile va da circa 0,12 a 3,89.
2. Impatto = (Controllabilità + Gravità) / 2, entrambe su scala 1-4.
3. Fuzzificazione con funzioni di appartenenza trapezoidali e triangolari.
4. Inferenza di Mamdani: premesse in AND con il minimo, implicazione con il
   minimo (clipping), aggregazione delle regole con il massimo.
5. Defuzzificazione con il baricentro: x* = integrale(x mu(x)) / integrale(mu(x)),
   calcolato su una griglia fitta. La griglia copre l'universo esteso di un
   passo oltre 0 e 16,
   così anche gli insiemi agli estremi ("Trascurabile" in 0, "Molto alto" in
   16) restano triangoli simmetrici: se fossero tagliati ai bordi 0 e 16, il
   loro baricentro si sposterebbe con il grado di attivazione e il sistema
   perderebbe la monotonia (verificabile con --verifica). Il risultato cade
   comunque fra 0 e 16, perché è una media dei vertici degli insiemi.
6. Il valore ottenuto è ricondotto alla scala a 8 livelli della Lezione 10, la
   stessa dell'analisi classica, per poter confrontare i due metodi.

Il calcolo si fa due volte: con i valori prima del piano di trattamento del
rischio della DPIA e con le misure del piano attuate (campo "dopo" di ogni
minaccia, che sostituisce solo i valori che cambiano).

Scelte di progetto (le slide non fissano funzioni di appartenenza e regole):

- Fattibilità: quattro insiemi le cui soglie seguono la classificazione della
  sfruttabilità CVSS di ISO/SAE 21434, Allegato G (molto bassa fino a 1,05,
  bassa fino a 1,99, media fino a 2,95, alta oltre), con una zona di
  transizione di +-0,2 attorno a ogni soglia.
- Impatto: quattro triangoli centrati su 1, 2, 3 e 4 (Trascurabile, Limitato,
  Significativo, Massimo), che si sommano a 1 in ogni punto.
- Rischio: sette triangoli equidistanti fra 0 e 16 (Trascurabile, Molto basso,
  Basso, Medio, Medio-alto, Alto, Molto alto).
- Regole: matrice 4 x 4 in cui il livello di rischio è la somma degli indici di
  impatto e fattibilità. Cresce strettamente lungo righe e colonne: con regole
  vicine che danno la stessa uscita, l'aggregazione con il massimo crea
  avvallamenti nelle zone di transizione e il sistema perde la monotonia.

Uso, dalla cartella docs/compliance/rischio/:
    python3 rischio_fuzzy.py               legge fuzzy-input.json e stampa i risultati
    python3 rischio_fuzzy.py --scrivi      scrive anche risultati-fuzzy.md
    python3 rischio_fuzzy.py --verifica    controlla la monotonia del sistema

Usa solo la libreria standard di Python (3.9 o successivo).
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from rischio_classico import livello

QUI = Path(__file__).resolve().parent

#: Costante della formula di fattibilità (sfruttabilità di CVSS v3.1).
K_FATTIBILITA = 8.22

#: Universo esteso del rischio e passo della griglia per il baricentro (vedi punto 5).
RISCHIO_MIN, RISCHIO_MAX, PASSO = -16.0 / 6, 16.0 + 16.0 / 6, 0.01


def trapezio(x: float, a: float, b: float, c: float, d: float) -> float:
    """Funzione di appartenenza trapezoidale: 0 fuori da [a, d], 1 su [b, c].

    Con a == b (o c == d) il lato sinistro (o destro) è verticale: utile per
    gli insiemi agli estremi dell'universo. Un triangolo è il caso b == c.
    """
    if x < a or x > d:
        return 0.0
    if b <= x <= c:
        return 1.0
    if x < b:
        return (x - a) / (b - a)
    return (d - x) / (d - c)


def triangolo(x: float, a: float, b: float, c: float) -> float:
    """Funzione di appartenenza triangolare con vertice in b."""
    return trapezio(x, a, b, b, c)


#: Insiemi fuzzy della fattibilità (soglie ISO/SAE 21434, Allegato G).
FATTIBILITA = {
    "Molto bassa": lambda x: trapezio(x, 0.0, 0.0, 0.85, 1.25),
    "Bassa": lambda x: trapezio(x, 0.85, 1.25, 1.79, 2.19),
    "Media": lambda x: trapezio(x, 1.79, 2.19, 2.75, 3.15),
    "Alta": lambda x: trapezio(x, 2.75, 3.15, 4.0, 4.0),
}

#: Insiemi fuzzy dell'impatto (scala 1-4).
IMPATTO = {
    "Trascurabile": lambda x: triangolo(x, 0.0, 1.0, 2.0),
    "Limitato": lambda x: triangolo(x, 1.0, 2.0, 3.0),
    "Significativo": lambda x: triangolo(x, 2.0, 3.0, 4.0),
    "Massimo": lambda x: triangolo(x, 3.0, 4.0, 5.0),
}

#: Livelli del rischio: sette triangoli equidistanti fra 0 e 16 (passo 16/6).
LIVELLI_RISCHIO = ["Trascurabile", "Molto basso", "Basso", "Medio", "Medio-alto", "Alto", "Molto alto"]
_PASSO_R = 16.0 / 6
#: Insiemi fuzzy del rischio (universo 0-16, come l'analisi classica).
RISCHIO = {
    nome: (lambda x, c=k * _PASSO_R: triangolo(x, c - _PASSO_R, c, c + _PASSO_R))
    for k, nome in enumerate(LIVELLI_RISCHIO)
}

_NOMI_I = list(IMPATTO)
_NOMI_F = list(FATTIBILITA)
#: Base di regole: SE Impatto è <i> E Fattibilità è <f> ALLORA Rischio è il livello
#: di indice (indice di i + indice di f). La matrice 4 x 4 cresce strettamente lungo
#: righe e colonne, condizione che rende monotono il sistema (vedi --verifica).
REGOLE = {
    ni: {nf: LIVELLI_RISCHIO[a + b] for b, nf in enumerate(_NOMI_F)}
    for a, ni in enumerate(_NOMI_I)
}


def fattibilita(minaccia: dict, metriche: dict) -> float:
    """Fattibilità = 8,22 x V x C x P x U con i valori CVSS v3.1."""
    return (K_FATTIBILITA * metriche["V"][minaccia["V"]] * metriche["C"][minaccia["C"]]
            * metriche["P"][minaccia["P"]] * metriche["U"][minaccia["U"]])


def impatto(minaccia: dict) -> float:
    """Impatto = (Controllabilità + Gravità) / 2, con entrambe fra 1 e 4."""
    for campo in ("gravita", "controllabilita"):
        if minaccia[campo] not in (1, 2, 3, 4):
            raise ValueError(f"{minaccia['id']}: {campo} deve essere fra 1 e 4")
    return (minaccia["controllabilita"] + minaccia["gravita"]) / 2


def inferenza(imp: float, fat: float) -> tuple[float, list[tuple[str, str, str, float]]]:
    """Inferenza di Mamdani e defuzzificazione con il baricentro.

    Args:
        imp: impatto (1-4).
        fat: fattibilità (0-3,89).

    Returns:
        Il rischio defuzzificato (0-16) e l'elenco delle regole attivate
        (impatto, fattibilità, rischio, grado di attivazione), per la tracciabilità.
    """
    attivazioni: dict[str, float] = {}
    attivate = []
    for nome_i, mu_i in IMPATTO.items():
        for nome_f, mu_f in FATTIBILITA.items():
            grado = min(mu_i(imp), mu_f(fat))  # AND con il minimo
            if grado > 0:
                uscita = REGOLE[nome_i][nome_f]
                attivate.append((nome_i, nome_f, uscita, grado))
                attivazioni[uscita] = max(attivazioni.get(uscita, 0.0), grado)  # aggregazione con il massimo
    numeratore = denominatore = 0.0
    passi = int(round((RISCHIO_MAX - RISCHIO_MIN) / PASSO))
    for k in range(passi + 1):
        x = RISCHIO_MIN + k * PASSO
        # Clipping di Mamdani: ogni insieme d'uscita è tagliato al grado della sua regola.
        mu = max((min(g, RISCHIO[nome](x)) for nome, g in attivazioni.items()), default=0.0)
        numeratore += x * mu
        denominatore += mu
    if denominatore == 0:
        raise ValueError(f"nessuna regola attivata per impatto={imp}, fattibilità={fat}")
    # Il baricentro è una media dei vertici 0..16: si arrotonda solo l'errore numerico della griglia.
    return min(16.0, max(0.0, numeratore / denominatore)), attivate


#: Campi che il blocco "dopo" di una minaccia può sostituire.
CAMPI_DOPO = ("V", "C", "P", "U", "gravita", "controllabilita")


def con_misure(minaccia: dict) -> dict:
    """Restituisce la minaccia con i valori del blocco "dopo", se presente."""
    dopo = minaccia.get("dopo", {})
    sconosciuti = set(dopo) - set(CAMPI_DOPO) - {"perche"}
    if sconosciuti:
        raise ValueError(f"{minaccia['id']}: campi non ammessi in 'dopo': {sorted(sconosciuti)}")
    return {**minaccia, **{k: v for k, v in dopo.items() if k in CAMPI_DOPO}}


def analizza(dati: dict, dopo: bool = False) -> list[dict]:
    """Calcola fattibilità, impatto e rischio fuzzy di ogni minaccia.

    Args:
        dati: contenuto di fuzzy-input.json.
        dopo: se vero, usa i valori con le misure del piano di trattamento attuate.
    """
    risultati = []
    for originale in dati["minacce"]:
        m = con_misure(originale) if dopo else originale
        fat = fattibilita(m, dati["metriche_cvss"])
        imp = impatto(m)
        rischio, attivate = inferenza(imp, fat)
        nome_livello, fascia = livello(rischio)
        risultati.append({
            "id": m["id"], "nome": m["nome"],
            "vettore": f"V:{m['V']} C:{m['C']} P:{m['P']} U:{m['U']}",
            "fattibilita": fat, "impatto": imp, "rischio": rischio,
            "livello": nome_livello, "fascia": fascia, "regole": attivate,
        })
    return risultati


def verifica_monotonia() -> list[str]:
    """Controlla su una griglia che il rischio non diminuisca mai quando
    aumentano l'impatto o la fattibilità (verifica suggerita dalla Lezione 10).

    Returns:
        Elenco delle violazioni trovate (vuoto se il sistema è monotono).
    """
    impatti = [1 + i * 0.25 for i in range(13)]       # 1, 1.25, ..., 4
    fattibilita_ = [0.1 + j * 0.15 for j in range(26)]  # 0.1 ... 3.85
    tolleranza = 1e-6
    griglia = {(i, f): inferenza(i, f)[0] for i in impatti for f in fattibilita_}
    violazioni = []
    for i in impatti:
        for a, b in zip(fattibilita_, fattibilita_[1:]):
            if griglia[(i, b)] < griglia[(i, a)] - tolleranza:
                violazioni.append(f"impatto {i}: fattibilità {a:.2f}->{b:.2f} riduce il rischio")
    for f in fattibilita_:
        for a, b in zip(impatti, impatti[1:]):
            if griglia[(b, f)] < griglia[(a, f)] - tolleranza:
                violazioni.append(f"fattibilità {f:.2f}: impatto {a}->{b} riduce il rischio")
    return violazioni


def tabella_markdown(dati: dict) -> str:
    """Rende i risultati prima e dopo il piano di trattamento, con le regole attivate."""
    prima = analizza(dati)
    dopo = {r["id"]: r for r in analizza(dati, dopo=True)}
    righe = [
        "# Risultati dell'analisi del rischio fuzzy",
        "",
        "Generato da `rischio_fuzzy.py` a partire da `fuzzy-input.json`. Non modificare a mano: "
        "cambiare gli ingressi e rilanciare lo script.",
        "",
        "Le minacce sono ordinate per rischio prima del piano di trattamento. Le colonne \"dopo\" "
        "differiscono solo per le minacce su cui agiscono le misure del piano.",
        "",
        "| Minaccia | Metriche CVSS | Fattibilità | Impatto prima | Rischio prima | Impatto dopo | Rischio dopo |",
        "|---|---|---|---|---|---|---|",
    ]
    for r in sorted(prima, key=lambda r: -r["rischio"]):
        d = dopo[r["id"]]
        righe.append(
            f"| {r['id']} — {r['nome']} | {r['vettore']} | {r['fattibilita']:.3f} | {r['impatto']:.1f} | "
            f"{r['rischio']:.2f} {r['livello']} (fascia {r['fascia']}) | {d['impatto']:.1f} | "
            f"{d['rischio']:.2f} {d['livello']} (fascia {d['fascia']}) |"
        )
    righe += ["", "## Minacce su cui agisce il piano di trattamento", ""]
    for m in dati["minacce"]:
        if "dopo" in m:
            cambi = ", ".join(f"{k} {m[k]} → {v}" for k, v in m["dopo"].items() if k in CAMPI_DOPO)
            righe.append(f"- **{m['id']}** ({cambi}): {m['dopo']['perche']}")
    righe += ["", "## Regole attivate (prima del piano di trattamento)", ""]
    for r in prima:
        regole = "; ".join(f"{i} e {f} → {u} ({g:.2f})" for i, f, u, g in r["regole"])
        righe.append(f"- **{r['id']}**: {regole}")
    righe += ["", "## Regole attivate con le misure attuate (solo minacce cambiate)", ""]
    for m in dati["minacce"]:
        if "dopo" in m:
            regole = "; ".join(f"{i} e {f} → {u} ({g:.2f})" for i, f, u, g in dopo[m["id"]]["regole"])
            righe.append(f"- **{m['id']}**: {regole}")
    return "\n".join(righe) + "\n"


def main() -> None:
    """Legge gli ingressi, stampa i risultati e, con le opzioni, li salva o verifica il sistema."""
    parser = argparse.ArgumentParser(description="Analisi del rischio fuzzy (Lezione 10).")
    parser.add_argument("--input", default=QUI / "fuzzy-input.json", type=Path)
    parser.add_argument("--scrivi", action="store_true", help="scrive risultati-fuzzy.md")
    parser.add_argument("--verifica", action="store_true", help="controlla la monotonia del sistema")
    args = parser.parse_args()

    if args.verifica:
        violazioni = verifica_monotonia()
        if violazioni:
            print(f"sistema NON monotono: {len(violazioni)} violazioni")
            for v in violazioni[:20]:
                print(" ", v)
            raise SystemExit(1)
        print("sistema monotono: il rischio non diminuisce mai all'aumentare di impatto o fattibilità")
        return

    dati = json.loads(args.input.read_text(encoding="utf-8"))
    testo = tabella_markdown(dati)
    print(testo)
    if args.scrivi:
        uscita = QUI / "risultati-fuzzy.md"
        uscita.write_text(testo, encoding="utf-8")
        print(f"scritto {uscita.name}")


if __name__ == "__main__":
    main()
