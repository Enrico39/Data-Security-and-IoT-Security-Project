"""Grafici dell'analisi del rischio per la relazione.

Rilegge gli stessi ingressi degli script di calcolo (cartella
docs/compliance/rischio/) e ne usa le funzioni, così i grafici mostrano
esattamente i valori dei file di risultati. Non ricalcola nulla a modo suo.

Figure prodotte (formato PDF vettoriale, nella cartella di uscita):

- rischio-classico.pdf: matrice impatto x probabilità con i trattamenti e,
  accanto, rischio inerente e residuo prima e dopo il piano di trattamento;
- rischio-fuzzy-insiemi.pdf: funzioni di appartenenza di impatto,
  fattibilità e rischio;
- rischio-fuzzy-superficie.pdf: rischio defuzzificato al variare di impatto
  e fattibilità, con la posizione delle minacce prima e dopo il piano;
- rischio-fuzzy-minacce.pdf: rischio delle 18 minacce prima e dopo il piano.

Uso, dalla cartella docs/relazione/analisi/ (con l'ambiente creato da genera.sh):
    python grafici_rischio.py [--uscita ../figure]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")  # nessuna finestra: solo file
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import FuncFormatter  # noqa: E402
import numpy as np  # noqa: E402

QUI = Path(__file__).resolve().parent
RISCHIO_DIR = QUI.parent.parent / "compliance" / "rischio"
sys.path.insert(0, str(RISCHIO_DIR))

import rischio_classico as rc  # noqa: E402
import rischio_fuzzy as rf  # noqa: E402

#: Colori delle quattro fasce della scala a 8 livelli (Trascurabile, Basso, Medio, Alto).
COLORI_FASCE = {"Trascurabile": "#d9ead3", "Basso": "#fff2cc", "Medio": "#fce5cd", "Alto": "#f4cccc"}
#: Colori delle serie: prima e dopo il piano, rischio inerente.
C_INERENTE, C_PRIMA, C_DOPO = "#9e9e9e", "#c0504d", "#4f81bd"


def virgola(valore: float, cifre: int | None = None) -> str:
    """Scrive un numero con la virgola decimale, come nel testo della relazione.

    Args:
        valore: numero da scrivere.
        cifre: cifre decimali fisse; None per la forma più breve (12, 4,5, 0,25).
    """
    testo = f"{valore:.{cifre}f}" if cifre is not None else f"{valore:g}"
    return testo.replace(".", ",")


#: Formattatore degli assi con la virgola decimale.
ASSE_VIRGOLA = FuncFormatter(lambda x, _pos: virgola(round(x, 6)))


def assi_con_virgola(*assi) -> None:
    """Applica la virgola decimale alle etichette numeriche degli assi indicati."""
    for ax in assi:
        ax.xaxis.set_major_formatter(ASSE_VIRGOLA)
        ax.yaxis.set_major_formatter(ASSE_VIRGOLA)


def stile() -> None:
    """Imposta caratteri e dimensioni comuni a tutte le figure."""
    plt.rcParams.update({
        "font.size": 9, "axes.titlesize": 10, "axes.labelsize": 9,
        "legend.fontsize": 8, "xtick.labelsize": 8, "ytick.labelsize": 8,
        "pdf.fonttype": 42,  # caratteri incorporati come TrueType, testo selezionabile
    })


def fasce_orizzontali(ax, verticale: bool = True) -> None:
    """Colora lo sfondo con le fasce della scala a 8 livelli (0-16).

    Args:
        ax: assi su cui disegnare.
        verticale: True se il rischio è sull'asse y, False se è sull'asse x.
    """
    inizio = 0
    for limite, _nome, fascia in rc.SCALA_8:
        if verticale:
            ax.axhspan(inizio, limite, color=COLORI_FASCE[fascia], zorder=0, lw=0)
        else:
            ax.axvspan(inizio, limite, color=COLORI_FASCE[fascia], zorder=0, lw=0)
        inizio = limite


def figura_classico(dati: dict, uscita: Path) -> None:
    """Matrice impatto x probabilità e confronto inerente/residuo per trattamento."""
    prima = rc.analizza(dati, "valore")
    dopo = {r["id"]: r for r in rc.analizza(dati, "dopo")}
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(6.3, 2.8), gridspec_kw={"width_ratios": [1, 1.25]})

    # Matrice: ogni cella colorata secondo la fascia del prodotto I x P.
    for i in range(1, 5):
        for p in range(1, 5):
            fascia = rc.livello(i * p)[1]
            ax1.add_patch(plt.Rectangle((i - 0.5, p - 0.5), 1, 1, color=COLORI_FASCE[fascia], ec="white", lw=1.5))
            ax1.text(i, p - 0.32, str(i * p), ha="center", va="center", fontsize=7, color="#555555")
    posizioni: dict[tuple[int, int], list[str]] = {}
    for r in prima:
        posizioni.setdefault((r["impatto"], r["probabilita"]), []).append(r["id"])
    for (i, p), ids in posizioni.items():
        ax1.text(i, p + 0.05, ", ".join(ids), ha="center", va="center", fontsize=8, fontweight="bold")
    ax1.set(xlim=(0.5, 4.5), ylim=(0.5, 4.5), xticks=range(1, 5), yticks=range(1, 5),
            xlabel="Impatto", ylabel="Probabilità", title="Rischio inerente (I × P)")
    ax1.set_aspect("equal")

    # Barre: inerente, residuo prima e residuo dopo il piano.
    x = np.arange(len(prima))
    larghezza = 0.26
    serie = [
        ("Inerente", [r["inerente"] for r in prima], C_INERENTE),
        ("Residuo prima", [r["residuo"] for r in prima], C_PRIMA),
        ("Residuo dopo", [dopo[r["id"]]["residuo"] for r in prima], C_DOPO),
    ]
    fasce_orizzontali(ax2)
    for k, (nome, valori, colore) in enumerate(serie):
        barre = ax2.bar(x + (k - 1) * larghezza, valori, larghezza, label=nome, color=colore, zorder=2)
        ax2.bar_label(barre, labels=[virgola(round(v, 2)) for v in valori], fontsize=6.5, padding=1)
    ax2.set(xticks=x, xticklabels=[r["id"] for r in prima], ylim=(0, 16), ylabel="Rischio (0-16)",
            title="Effetto dei controlli")
    ax2.yaxis.set_major_formatter(ASSE_VIRGOLA)
    ax2.legend(loc="upper right", frameon=True)
    fig.tight_layout()
    fig.savefig(uscita / "rischio-classico.pdf")
    plt.close(fig)


def figura_insiemi(uscita: Path) -> None:
    """Funzioni di appartenenza di impatto, fattibilità e rischio."""
    fig, assi = plt.subplots(1, 3, figsize=(6.3, 2.9))
    casi = [
        (assi[0], rf.IMPATTO, np.linspace(1, 4, 301), "Impatto (1-4)"),
        (assi[1], rf.FATTIBILITA, np.linspace(0, 4, 401), "Fattibilità (0-3,89)"),
        (assi[2], rf.RISCHIO, np.linspace(0, 16, 641), "Rischio (0-16)"),
    ]
    for ax, insiemi, xs, etichetta in casi:
        for nome, mu in insiemi.items():
            ax.plot(xs, [mu(x) for x in xs], lw=1.3, label=nome)
        ax.set(xlabel=etichetta, ylim=(0, 1.08), xlim=(xs[0], xs[-1]))
        assi_con_virgola(ax)
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.28), ncol=2, frameon=False, fontsize=6.5)
    assi[0].set_ylabel("Appartenenza")
    fig.subplots_adjust(left=0.08, right=0.98, top=0.95, bottom=0.45, wspace=0.3)
    fig.savefig(uscita / "rischio-fuzzy-insiemi.pdf")
    plt.close(fig)


def figura_superficie(dati: dict, uscita: Path) -> None:
    """Rischio fuzzy al variare di impatto e fattibilità, con le minacce prima e dopo."""
    impatti = np.linspace(1, 4, 61)
    fattibilita = np.linspace(0.1, 3.9, 77)
    griglia = np.array([[rf.inferenza(i, f)[0] for f in fattibilita] for i in impatti])
    prima = {r["id"]: r for r in rf.analizza(dati)}
    dopo = {r["id"]: r for r in rf.analizza(dati, dopo=True)}

    fig, ax = plt.subplots(figsize=(6.3, 3.6))
    livelli = [0] + [limite for limite, _n, _f in rc.SCALA_8]
    mappa = ax.contourf(fattibilita, impatti, griglia, levels=livelli, cmap="RdYlGn_r", alpha=0.85)
    ax.contour(fattibilita, impatti, griglia, levels=livelli, colors="white", linewidths=0.5)
    barra = fig.colorbar(mappa, ax=ax, ticks=livelli)
    barra.set_label("Rischio defuzzificato (le linee separano gli 8 livelli)")
    barra.ax.yaxis.set_major_formatter(ASSE_VIRGOLA)
    assi_con_virgola(ax)
    for id_, r in prima.items():
        ax.plot(r["fattibilita"], r["impatto"], "o", ms=4, color="black", zorder=3)
    # Solo le minacce su cui agisce il piano: freccia dal punto "prima" al punto "dopo".
    # Le frecce sono curve con curvature diverse perché più minacce possono condividere
    # la stessa fattibilità; gli estremi restano nei punti esatti.
    cambiate = [i for i in prima if (dopo[i]["fattibilita"], dopo[i]["impatto"])
                != (prima[i]["fattibilita"], prima[i]["impatto"])]
    for k, id_ in enumerate(sorted(cambiate)):
        r, d = prima[id_], dopo[id_]
        curva = 0.5 * (k - (len(cambiate) - 1) / 2)
        ax.annotate("", xy=(d["fattibilita"], d["impatto"]), xytext=(r["fattibilita"], r["impatto"]),
                    arrowprops={"arrowstyle": "->", "color": "black", "lw": 1,
                                "connectionstyle": f"arc3,rad={curva}"})
        ax.plot(d["fattibilita"], d["impatto"], "o", ms=4, mfc="white", mec="black", zorder=3)
        ax.annotate(id_, (r["fattibilita"], r["impatto"]), xytext=(-24, 2), textcoords="offset points",
                    fontsize=7, fontweight="bold")
    ax.set(xlabel="Fattibilità (sfruttabilità CVSS v3.1)", ylabel="Impatto",
           title="Le 18 minacce prima del piano (pieni) e dopo (vuoti)")
    fig.tight_layout()
    fig.savefig(uscita / "rischio-fuzzy-superficie.pdf")
    plt.close(fig)


def figura_minacce(dati: dict, uscita: Path) -> None:
    """Rischio fuzzy di ogni minaccia, prima e dopo il piano di trattamento."""
    prima = sorted(rf.analizza(dati), key=lambda r: r["rischio"])
    dopo = {r["id"]: r for r in rf.analizza(dati, dopo=True)}
    y = np.arange(len(prima))
    fig, ax = plt.subplots(figsize=(6.3, 4.2))
    fasce_orizzontali(ax, verticale=False)
    ax.barh(y + 0.18, [r["rischio"] for r in prima], 0.36, color=C_PRIMA, label="Prima del piano", zorder=2)
    ax.barh(y - 0.18, [dopo[r["id"]]["rischio"] for r in prima], 0.36, color=C_DOPO, label="Dopo il piano", zorder=2)
    for k, r in enumerate(prima):
        ax.text(r["rischio"] + 0.1, k + 0.18, virgola(r["rischio"], 2), va="center", fontsize=6)
        d = dopo[r["id"]]["rischio"]
        if abs(d - r["rischio"]) > 1e-9:
            ax.text(d + 0.1, k - 0.18, virgola(d, 2), va="center", fontsize=6, fontweight="bold")
    ax.set(yticks=y, yticklabels=[f"{r['id']} {r['nome']}" for r in prima], xlim=(0, 16),
           xlabel="Rischio fuzzy (0-16)")
    ax.tick_params(axis="y", labelsize=6.5)
    ax.xaxis.set_major_formatter(ASSE_VIRGOLA)
    ax.legend(loc="lower right", frameon=True)
    fig.tight_layout()
    fig.savefig(uscita / "rischio-fuzzy-minacce.pdf")
    plt.close(fig)


def main() -> None:
    """Legge gli ingressi dell'analisi del rischio e scrive le figure."""
    parser = argparse.ArgumentParser(description="Grafici dell'analisi del rischio.")
    parser.add_argument("--uscita", type=Path, default=QUI.parent / "figure")
    args = parser.parse_args()
    args.uscita.mkdir(parents=True, exist_ok=True)
    stile()
    classico = json.loads((RISCHIO_DIR / "classico-input.json").read_text(encoding="utf-8"))
    fuzzy = json.loads((RISCHIO_DIR / "fuzzy-input.json").read_text(encoding="utf-8"))
    figura_classico(classico, args.uscita)
    figura_insiemi(args.uscita)
    figura_superficie(fuzzy, args.uscita)
    figura_minacce(fuzzy, args.uscita)
    for nome in sorted(p.name for p in args.uscita.glob("rischio-*.pdf")):
        print(f"scritto figure/{nome}")


if __name__ == "__main__":
    main()
