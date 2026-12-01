# Configurazione della rete Besu

Questa cartella contiene i file della rete Besu locale, generati da `../../scripts/setup-besu.sh`:

| File | Contenuto | Versionato |
|---|---|---|
| `genesis.json` | Blocco iniziale della rete QBFT, con validatore e account autorizzati | no |
| `node.key` | Chiave privata del nodo validatore | no |
| `permissions_config.toml` | Account ammessi a inviare transazioni | no |

Ogni componente del gruppo genera la propria rete sul proprio PC: nessuno di questi file va su GitHub. Istruzioni complete nel README del backend, sezione "Rete Besu".
