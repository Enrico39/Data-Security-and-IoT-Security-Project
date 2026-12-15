# Analisi del rischio

Questa cartella contiene l'analisi del rischio del varco con i due metodi della Lezione 10 del corso di Sicurezza dei Dati: classico e fuzzy. I valori di ingresso sono giudizi del titolare, scritti e motivati in file JSON. I risultati sono calcolati dagli script, non a mano, così chiunque può ripetere il calcolo o cambiare un giudizio e vederne l'effetto.

| File | Contenuto |
|---|---|
| `classico-input.json` | Impatto e probabilità dei trattamenti T1, T2 e T3; valutazione dei 14 controlli ISO/IEC 27001 e dei 4 controlli per il cartaceo. |
| `rischio_classico.py` | Calcolo del metodo classico. |
| `fuzzy-input.json` | Metriche CVSS, gravità e controllabilità delle 18 minacce del [modello delle minacce](../04-modello-minacce.md). |
| `rischio_fuzzy.py` | Calcolo del metodo fuzzy e verifica della monotonia. |
| `risultati-classico.md`, `risultati-fuzzy.md` | Risultati, generati dagli script. |

## Come si esegue

Serve solo Python 3.9 o successivo, senza librerie esterne. Dalla cartella `docs/compliance/rischio/`:

```bash
python3 rischio_classico.py --scrivi    # calcola e scrive risultati-classico.md
python3 rischio_fuzzy.py --verifica     # controlla che il sistema fuzzy sia monotono
python3 rischio_fuzzy.py --scrivi       # calcola e scrive risultati-fuzzy.md
```

Per cambiare un giudizio si modifica il file JSON, motivandolo nel campo `perche`, e si rilancia lo script. I file dei risultati non vanno modificati a mano.

## Prima e dopo il piano di trattamento

Entrambi gli script calcolano il rischio due volte, come richiede la fase di trattamento del rischio della [DPIA](../05-dpia.md):

- **prima** del piano di trattamento, con i valori dei campi principali;
- **dopo**, con le misure del piano attuate. Nel metodo classico ogni controllo può avere un campo `dopo` con il nuovo punteggio e il motivo in `dopo_perche`; nel metodo fuzzy ogni minaccia può avere un blocco `dopo` con i soli valori che cambiano (metriche CVSS, gravità, controllabilità) e il motivo in `perche`. Se il campo manca, il valore non cambia.

Le misure del piano agiscono soprattutto su minacce specifiche (consultazione impropria, amministratore infedele, perdita del database). Per questo il metodo fuzzy, che lavora per minaccia, ne mostra l'effetto più del metodo classico, che lavora per dominio ISO: un dominio resta "parziale" finché resta anche una sola lacuna.

## Metodo classico

È applicato **per trattamento**, come nella Lezione 10:

1. **Rischio inerente** = Impatto × Probabilità, su scala 1–4 (risultato fra 1 e 16). L'impatto misura l'effetto di una divulgazione dei dati per l'interessato; la probabilità è la frequenza con cui il trattamento avviene.
2. **Livello di controllo**: media a peso uniforme dei controlli, valutati 0, 0,5 o 1.
   - Trattamenti elettronici: i 14 domini di ISO/IEC 27001:2013. A.15 (fornitori) non è applicabile, perché non ci sono responsabili esterni, e viene escluso.
   - Trattamenti cartacei: i 4 controlli della lezione.
   - T3 è sia cartaceo sia elettronico, perché l'elenco degli addetti può essere tenuto anche su carta: si prende il minore dei due livelli.
3. **Rischio residuo** = Rischio inerente × (1 − Livello di controllo).
4. Il rischio residuo è ricondotto alla **scala a 8 livelli** della lezione. Gli intervalli della tabella sono contigui (0–2, 2–4, …); qui sono chiusi a destra, quindi un valore di confine appartiene al livello inferiore.

I punteggi dei controlli seguono lo stato delle misure nel documento sull'[art. 32](../03-misure-art32.md): "Attuata" vale 1; "Parziale" e "Organizzativa" valgono 0,5, perché nel prototipo una misura organizzativa è dichiarata ma non verificabile; "Da attuare" vale 0.

## Metodo fuzzy

È applicato **per minaccia**, secondo lo schema della Lezione 10 (slide "Fuzzy Logic per Valutazioni Humane"):

1. **Fattibilità** = 8,22 × V × C × P × U. È la formula della sfruttabilità di CVSS v3.1: si usano i valori ufficiali delle metriche (vettore d'attacco, complessità, privilegi richiesti, interazione dell'utente).
2. **Impatto** = (Controllabilità + Gravità) / 2, entrambe su scala 1–4. La gravità considera sia i dati degli addetti sia la biosicurezza.
3. **Fuzzificazione**:
   - fattibilità in quattro insiemi (molto bassa, bassa, media, alta), con le soglie della classificazione CVSS di ISO/SAE 21434, Allegato G (1,05; 1,99; 2,95) e una zona di transizione di ±0,2;
   - impatto in quattro triangoli centrati su 1, 2, 3 e 4.
4. **Inferenza di Mamdani**: premesse in AND con il minimo, implicazione con il minimo, aggregazione con il massimo.
5. **Regole**: il livello di rischio (sette livelli, da Trascurabile a Molto alto) è la somma degli indici di impatto e fattibilità. La matrice cresce strettamente lungo righe e colonne.
6. **Defuzzificazione con il baricentro** e riconduzione alla scala a 8 livelli del metodo classico, per confrontare i due metodi.

**Monotonia.** La lezione suggerisce di verificare che un aumento dell'impatto non riduca mai il rischio. `--verifica` lo controlla su una griglia di 338 punti. Due scelte servono a garantirla:

- il baricentro è calcolato su un universo esteso oltre 0 e 16, così gli insiemi agli estremi non vengono tagliati;
- la matrice delle regole cresce strettamente.

Con regole vicine che danno la stessa uscita, o con gli insiemi estremi tagliati, il test trova violazioni.

## Limite del metodo fuzzy per un varco fisico

La formula di fattibilità viene da CVSS, che misura quanto è facile sfruttare una vulnerabilità **tecnica**, pensando soprattutto ad attacchi remoti e ripetibili su larga scala. Per questo il vettore fisico ha il peso più basso (0,2), e un attacco fisico non supera mai una fattibilità di circa 0,92, cioè "molto bassa".

Nel varco di un laboratorio di contenimento le minacce più gravi sono proprio fisiche: PIN osservato (M-02), furto della microSD (M-04), ingresso al seguito (M-15). Il metodo fuzzy le colloca quindi più in basso di quanto meritino per la biosicurezza, e in alcuni casi sotto minacce di rete meno gravi. Per questo:

- i risultati fuzzy si leggono insieme al metodo classico e al rischio residuo qualitativo del modello delle minacce;
- nella valutazione d'impatto (DPIA), per le minacce alla biosicurezza si considera il giudizio più prudente fra i tre.

## Fonti

- Lezione 10 del corso di Sicurezza dei Dati, sezioni "Risk Assessment" e "Fuzzy Logic per Valutazioni Humane".
- ISO/IEC 27001:2013, Allegato A.
- FIRST, *Common Vulnerability Scoring System v3.1: Specification Document*, sezione 7.4.
- ISO/SAE 21434:2021, *Road vehicles — Cybersecurity engineering*, Allegato G (valutazione della fattibilità basata su CVSS).
- E. H. Mamdani, S. Assilian, *An experiment in linguistic synthesis with a fuzzy logic controller*, International Journal of Man-Machine Studies, 1975.
