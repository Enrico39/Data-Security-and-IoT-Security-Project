"""Grafici e tabelle delle misure per la relazione.

Legge i file CSV scritti da misura.sh (cartella dati/) e produce, nella
cartella delle figure:

- misure-gas.pdf: gas di anchorBatch, eraseBatch e anchorHead al crescere del
  numero di lotti o teste già registrati;
- tabella-gas.tex: tabella LaTeX del gas di ogni funzione (inclusa dal capitolo 6);
- misure-prove.pdf: hash della prova di inclusione e byte necessari a chi
  verifica, prova contro lotto intero;
- misure-copie.pdf: dimensione e tempi delle copie cifrate;
- misure-consegna.pdf: completamento della consegna degli eventi con la sola
  conferma del broker e con la conferma applicativa;
- tabella-campagne.tex: esito delle campagne d'attacco contro il backend
  (inclusa dal capitolo 10);
- tabella-campagne-broker.tex: esito delle campagne d'attacco contro il broker
  (inclusa dal capitolo 10), se esiste dati/campagne-broker.csv;
- misure-pin.pdf e tabella-pin.tex: attacco al PIN alla porta (blocchi del
  gateway) e sulla copia della scheda di memoria (Argon2id contro SHA-256),
  se esistono i dati di gateway/bench/misura_pin.py;
- ambiente.tex: descrizione del computer su cui sono state fatte le misure.

I numeri delle tabelle e dei grafici sono quelli dei CSV: questo script non
misura nulla, li rappresenta soltanto.

Uso, dalla cartella docs/relazione/analisi/ (con l'ambiente creato da genera.sh):
    python grafici_misure.py [--uscita ../figure]
"""

from __future__ import annotations

import argparse
import csv
from collections import defaultdict
from pathlib import Path
from statistics import median

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

from grafici_rischio import ASSE_VIRGOLA, stile, virgola  # noqa: E402

QUI = Path(__file__).resolve().parent
DATI = QUI / "dati"
C_A, C_B, C_C = "#c0504d", "#4f81bd", "#9bbb59"


def leggi(nome: str) -> list[dict[str, str]]:
    """Legge un CSV della cartella dati/ come elenco di dizionari."""
    with (DATI / nome).open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def migliaia(n: float) -> str:
    """Intero con il punto come separatore delle migliaia (1.558.606)."""
    return f"{int(round(n)):,}".replace(",", ".")


def figura_gas(uscita: Path) -> None:
    """Gas per indice delle funzioni ripetute e tabella LaTeX di tutte le funzioni."""
    righe = leggi("gas.csv")
    serie: dict[tuple[str, str], list[tuple[int, int]]] = defaultdict(list)
    for r in righe:
        serie[(r["contratto"], r["funzione"])].append((int(r["indice"]), int(r["gas"])))

    fig, ax = plt.subplots(figsize=(6.3, 2.6))
    for (contratto, funzione), colore in [(("AuditAnchor", "anchorBatch"), C_A),
                                          (("AuditAnchor", "eraseBatch"), C_B),
                                          (("AdminLogAnchor", "anchorHead"), C_C)]:
        punti = sorted(serie[(contratto, funzione)])
        ax.plot([i for i, _ in punti], [g for _, g in punti], ".", ms=3, color=colore, label=f"{funzione} ({contratto})")
    ax.set(xlabel="Lotti o teste già registrati", ylabel="Gas", ylim=(0, None))
    ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda y, _p: migliaia(y)))
    ax.legend(loc="center right", frameon=True)
    fig.tight_layout()
    fig.savefig(uscita / "misure-gas.pdf")
    plt.close(fig)

    ordine = [("AuditAnchor", "installazione"), ("AuditAnchor", "setPurpose"), ("AuditAnchor", "anchorBatch"),
              ("AuditAnchor", "notifyAccess"), ("AuditAnchor", "eraseBatch"),
              ("AdminLogAnchor", "installazione"), ("AdminLogAnchor", "anchorHead")]
    righe_tex = []
    for contratto, funzione in ordine:
        valori = [g for _, g in serie[(contratto, funzione)]]
        nome = f"\\texttt{{{funzione}}}" if funzione != "installazione" else "installazione"
        intervallo = migliaia(min(valori)) if min(valori) == max(valori) else f"{migliaia(min(valori))}--{migliaia(max(valori))}"
        righe_tex.append(f"\\texttt{{{contratto}}} & {nome} & {len(valori)} & {intervallo} & {migliaia(median(valori))} \\\\")
    (uscita / "tabella-gas.tex").write_text(
        "% File generato da analisi/grafici_misure.py a partire da analisi/dati/gas.csv: non modificare a mano.\n"
        "\\begin{tabular}{@{}llrrr@{}}\n\\toprule\n"
        "Contratto & Operazione & Chiamate & Gas (min--max) & Gas (mediana) \\\\\n\\midrule\n"
        + "\n".join(righe_tex) + "\n\\bottomrule\n\\end{tabular}\n", encoding="utf-8")


def figura_prove(uscita: Path) -> None:
    """Hash della prova e byte necessari a verificare un evento."""
    righe = leggi("prove.csv")
    n = [int(r["eventi"]) for r in righe]
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(6.3, 2.6))
    ax1.plot(n, [int(r["hash_max"]) for r in righe], "o-", ms=3, color=C_B, label="Massimo")
    ax1.plot(n, [int(r["hash_min"]) for r in righe], "o", ms=3, color=C_A, label="Minimo")
    ax1.set(xscale="log", xlabel="Eventi nel lotto", ylabel="Hash fratelli nella prova")
    ax1.legend(frameon=True)
    ax2.plot(n, [int(r["byte_lotto"]) / 1024 for r in righe], "o-", ms=3, color=C_A, label="Lotto intero")
    ax2.plot(n, [int(r["byte_prova"]) / 1024 for r in righe], "o-", ms=3, color=C_B, label="Prova di inclusione")
    ax2.set(xscale="log", yscale="log", xlabel="Eventi nel lotto", ylabel="KiB per verificare un evento")
    ax2.legend(frameon=True)
    for ax in (ax1, ax2):
        ax.xaxis.set_major_formatter(ASSE_VIRGOLA)
    ax2.yaxis.set_major_formatter(ASSE_VIRGOLA)
    fig.tight_layout()
    fig.savefig(uscita / "misure-prove.pdf")
    plt.close(fig)


def figura_copie(uscita: Path) -> None:
    """Dimensione del file cifrato e tempi di cifratura e decifratura."""
    righe = leggi("copie.csv")
    n = [int(r["eventi"]) / 1000 for r in righe]
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(6.3, 2.6))
    ax1.plot(n, [int(r["byte_file"]) / 2**20 for r in righe], "o-", ms=3, color=C_B)
    ax1.set(xlabel="Eventi nella copia (migliaia)", ylabel="File cifrato (MiB)")
    ax2.plot(n, [float(r["ms_cifratura"]) / 1000 for r in righe], "o-", ms=3, color=C_A, label="Creazione e cifratura")
    ax2.plot(n, [float(r["ms_decifratura"]) / 1000 for r in righe], "o-", ms=3, color=C_B, label="Decifratura e lettura")
    ax2.set(xlabel="Eventi nella copia (migliaia)", ylabel="Tempo (s)")
    ax2.legend(frameon=True)
    for ax in (ax1, ax2):
        ax.xaxis.set_major_formatter(ASSE_VIRGOLA)
        ax.yaxis.set_major_formatter(ASSE_VIRGOLA)
    fig.tight_layout()
    fig.savefig(uscita / "misure-copie.pdf")
    plt.close(fig)


def figura_consegna(uscita: Path) -> None:
    """Completamento della consegna al variare di perdita e guasti, con intervallo di Wilson."""
    righe = leggi("consegna.csv")
    fig, assi = plt.subplots(1, 2, figsize=(6.3, 2.7), sharey=True)
    for ax, sweep, colonna, etichetta in [(assi[0], "perdita", "p", "Probabilità di perdita di un messaggio"),
                                          (assi[1], "guasto", "c", "Probabilità di guasto prima del salvataggio")]:
        for modo, colore, nome in [("qos1", C_A, "Solo conferma del broker"), ("applicativa", C_B, "Conferma applicativa")]:
            sel = [r for r in righe if r["sweep"] == sweep and r["modo"] == modo]
            x = [float(r[colonna]) for r in sel]
            ax.plot(x, [float(r["tasso"]) for r in sel], "o-", ms=3, color=colore, label=nome)
            ax.fill_between(x, [float(r["wilson_basso"]) for r in sel], [float(r["wilson_alto"]) for r in sel],
                            color=colore, alpha=0.18, lw=0)
        fisso = sel[0]["c"] if sweep == "perdita" else sel[0]["p"]
        ax.set(xlabel=etichetta, ylim=(0, 1.05),
               title=("con c = " if sweep == "perdita" else "con p = ") + virgola(float(fisso)))
        ax.xaxis.set_major_formatter(ASSE_VIRGOLA)
        ax.yaxis.set_major_formatter(ASSE_VIRGOLA)
    assi[0].set_ylabel("Prove con tutti gli eventi salvati")
    assi[1].legend(loc="lower left", frameon=True)
    fig.tight_layout()
    fig.savefig(uscita / "misure-consegna.pdf")
    plt.close(fig)


def tex(testo: str) -> str:
    """Rende sicuro per LaTeX un testo dei CSV."""
    for a, b in [("\\", ""), ("&", "\\&"), ("%", "\\%"), ("_", "\\_"), ("#", "\\#")]:
        testo = testo.replace(a, b)
    return testo


def tabella_campagne(uscita: Path, nome_csv: str, nome_tex: str) -> None:
    """Tabella LaTeX dell'esito di una campagna d'attacco."""
    righe = leggi(nome_csv)
    corpo = []
    area_precedente = None
    for r in righe:
        if area_precedente is not None and r["area"] != area_precedente:
            corpo.append("\\midrule")
        area_precedente = r["area"]
        corpo.append(f"{r['id']} & {tex(r['attacco'])} & {tex(r['difesa'])} & "
                     f"{r['attacchi_riusciti']}/{r['prove']} & {r['legittime_riuscite']}/{r['prove']} \\\\")
    (uscita / nome_tex).write_text(
        f"% File generato da analisi/grafici_misure.py a partire da analisi/dati/{nome_csv}: non modificare a mano.\n"
        "\\begin{tabularx}{\\textwidth}{@{}lLLcc@{}}\n\\toprule\n"
        " & Attacco & Difesa & Attacco riuscito & Legittima riuscita \\\\\n\\midrule\n"
        + "\n".join(corpo) + "\n\\bottomrule\n\\end{tabularx}\n", encoding="utf-8")


def durata(secondi: float) -> str:
    """Durata leggibile con la virgola decimale (0,4 s; 21 min; 6,8 h; 3,2 giorni)."""
    for limite, divisore, unita in [(60, 1, "s"), (3600, 60, "min"), (86400, 3600, "h")]:
        if secondi < limite:
            valore = secondi / divisore
            return f"{virgola(round(valore, 1 if valore < 10 else 0))} {unita}"
    valore = secondi / 86400
    return f"{virgola(round(valore, 1 if valore < 10 else 0))} giorni"


def figura_pin(uscita: Path) -> None:
    """Attacco al PIN: tentativi alla porta nel tempo e ricerca offline su tutti i PIN ammessi."""
    online = leggi("pin-online.csv")
    offline = {r["funzione"]: r for r in leggi("pin-offline.csv")}
    spazio = {r["categoria"]: int(r["pin"]) for r in leggi("pin-spazio.csv")}
    ammessi = spazio["ammessi"]
    thread = int(offline["Argon2id"]["thread"])

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(6.3, 2.6), gridspec_kw={"width_ratios": [1, 1.25]})
    minuti = [int(r["istante_s"]) / 60 for r in online]
    numeri = [int(r["tentativo"]) for r in online]
    ax1.step(minuti, numeri, where="post", color=C_B, lw=1)
    ax1.plot(minuti, numeri, "o", ms=3, color=C_B)
    ax1.plot([minuti[-1]], [numeri[-1]], "o", ms=5, color=C_A)
    ax1.annotate("blocco definitivo", (minuti[-1], numeri[-1]), xytext=(-6, -30), textcoords="offset points",
                 ha="right", fontsize=8, color=C_A)
    ax1.set(xlabel="Minuti dal primo tentativo", ylabel="Tentativi alla porta", ylim=(0, numeri[-1] + 1))
    ax1.xaxis.set_major_formatter(ASSE_VIRGOLA)

    barre = [("SHA-256, 1 thread", float(offline["SHA-256"]["s_tutti_un_thread"]), C_C),
             ("Argon2id, 1 thread", float(offline["Argon2id"]["s_tutti_un_thread"]), C_A),
             (f"Argon2id, {thread} thread", float(offline["Argon2id"]["s_tutti_tutti_thread"]), C_A)]
    y = list(range(len(barre)))[::-1]
    ax2.barh(y, [b[1] for b in barre], color=[b[2] for b in barre], height=0.55)
    for yi, (_nome, sec, _c) in zip(y, barre):
        ax2.text(sec * 1.3, yi, durata(sec), va="center", fontsize=8)
    ax2.set_yticks(y, [b[0] for b in barre])
    ax2.set(xscale="log", xlabel=f"Tempo per provare tutti i {migliaia(ammessi)} PIN (s)",
            xlim=(min(b[1] for b in barre) / 3, max(b[1] for b in barre) * 30))
    fig.tight_layout()
    fig.savefig(uscita / "misure-pin.pdf")
    plt.close(fig)

    tentativi = numeri[-1]
    righe = [
        ("PIN di sei cifre ammessi", f"{migliaia(ammessi)} su {migliaia(10 ** 6)}"),
        ("Tentativi alla porta prima del blocco definitivo", str(tentativi)),
        ("Tempo minimo per farli tutti", durata(int(online[-1]["istante_s"]))),
        ("Probabilità di indovinare il PIN con un badge clonato", f"1 su {migliaia(ammessi / tentativi)}"),
        ("Tutti i PIN con SHA-256 (1 thread)", durata(float(offline["SHA-256"]["s_tutti_un_thread"]))),
        ("Tutti i PIN con Argon2id (1 thread)", durata(float(offline["Argon2id"]["s_tutti_un_thread"]))),
        (f"Tutti i PIN con Argon2id ({thread} thread)", durata(float(offline["Argon2id"]["s_tutti_tutti_thread"]))),
    ]
    corpo = "\n".join(f"{tex(a)} & {tex(b)} \\\\" for a, b in righe[:4])
    corpo += "\n\\midrule\n" + "\n".join(f"{tex(a)} & {tex(b)} \\\\" for a, b in righe[4:])
    (uscita / "tabella-pin.tex").write_text(
        "% File generato da analisi/grafici_misure.py a partire da analisi/dati/pin-*.csv: non modificare a mano.\n"
        "\\begin{tabular}{@{}lr@{}}\n\\toprule\nGrandezza & Valore \\\\\n\\midrule\n"
        + corpo + "\n\\bottomrule\n\\end{tabular}\n", encoding="utf-8")


def scrivi_ambiente(uscita: Path) -> None:
    """Macro LaTeX con la descrizione del computer delle misure."""
    testo = (DATI / "ambiente.txt").read_text(encoding="utf-8").strip() if (DATI / "ambiente.txt").exists() else "non indicato"
    testo = testo.replace("\\", "").replace("_", "\\_").replace("%", "\\%").replace("#", "\\#").replace("&", "\\&")
    (uscita / "ambiente.tex").write_text(
        "% File generato da analisi/grafici_misure.py a partire da analisi/dati/ambiente.txt: non modificare a mano.\n"
        f"\\newcommand{{\\AmbienteMisure}}{{{testo}}}\n", encoding="utf-8")


def main() -> None:
    """Legge i dati delle misure e scrive figure e tabelle."""
    parser = argparse.ArgumentParser(description="Grafici e tabelle delle misure.")
    parser.add_argument("--uscita", type=Path, default=QUI.parent / "figure")
    args = parser.parse_args()
    args.uscita.mkdir(parents=True, exist_ok=True)
    stile()
    figura_gas(args.uscita)
    figura_prove(args.uscita)
    figura_copie(args.uscita)
    figura_consegna(args.uscita)
    tabella_campagne(args.uscita, "campagne.csv", "tabella-campagne.tex")
    scritti = ["misure-gas.pdf", "tabella-gas.tex", "misure-prove.pdf", "misure-copie.pdf", "misure-consegna.pdf", "tabella-campagne.tex"]
    # La campagna sul broker richiede Docker: la tabella si rigenera solo se ci sono i dati.
    if (DATI / "campagne-broker.csv").exists():
        tabella_campagne(args.uscita, "campagne-broker.csv", "tabella-campagne-broker.tex")
        scritti.append("tabella-campagne-broker.tex")
    # Le misure sul PIN vengono da gateway/bench/misura_pin.py, con le dipendenze del gateway.
    if all((DATI / n).exists() for n in ("pin-spazio.csv", "pin-online.csv", "pin-offline.csv")):
        figura_pin(args.uscita)
        scritti += ["misure-pin.pdf", "tabella-pin.tex"]
    scrivi_ambiente(args.uscita)
    for nome in scritti + ["ambiente.tex"]:
        print(f"scritto figure/{nome}")


if __name__ == "__main__":
    main()
