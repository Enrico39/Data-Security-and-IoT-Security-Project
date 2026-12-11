"""Strumento CLI locale di provisioning e preparazione scenari demo sul Raspberry Pi."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone

from config import load_config
from crypto_utils import (
    canonical_sha256,
    compute_subject,
    export_public_key_pem,
    generate_secure_pin,
    hash_pin,
    load_or_create_pseudonym_key,
    load_or_create_signing_key,
    validate_pin,
)
from db import GatewayStore, format_ts_utc


def _make_default_policy(terminal_id: str, valid_hours: int) -> dict:
    now = datetime.now(timezone.utc)
    return {
        "version": 1,
        "issued_at": format_ts_utc(now),
        "expires_at": format_ts_utc(now + timedelta(hours=valid_hours)),
        "subjects": {},
        "rules": [
            {
                "role": "technician",
                "terminal_id": terminal_id,
                "shifts": [
                    {"days": [1, 2, 3, 4, 5, 6, 7], "from": "00:00", "to": "23:59"}
                ],
            }
        ],
    }


def _save_updated_policy(store: GatewayStore, policy: dict, bump_version: bool = True) -> None:
    now = datetime.now(timezone.utc)
    if bump_version:
        policy["version"] = int(policy.get("version", 0)) + 1
    policy["issued_at"] = format_ts_utc(now)
    policy_hash = canonical_sha256(policy)
    store.save_policy(policy["version"], policy_hash, policy, now)
    print(f"Policy salvata: version={policy['version']} hash={policy_hash[:16]}... expires_at={policy['expires_at']}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Provisioning locale del gateway 2FA")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_init = sub.add_parser("init", help="Genera chiavi locali e inizializza SQLite + policy demo")
    p_init.add_argument("--valid-hours", type=int, default=24)

    p_add = sub.add_parser("add-operator", help="Registra un operatore (badge + PIN Argon2id + ruolo)")
    p_add.add_argument("--id", required=True, help="ID operatore stabile (es. op-01)")
    p_add.add_argument("--uid", required=True, help="UID del badge in hex (es. 04AABBCC)")
    p_add.add_argument(
        "--pin",
        help="PIN di 6 cifre non banale (se omesso viene generato casualmente)",
    )
    p_add.add_argument(
        "--generate-pin",
        action="store_true",
        help="Genera casualmente un PIN crittografico di 6 cifre",
    )
    p_add.add_argument("--role", default="technician", help="Ruolo nella policy (default: technician)")

    p_shift = sub.add_parser("set-shift", help="Imposta i turni di un ruolo (per Scenario 1 / Scenario 2)")
    p_shift.add_argument("--role", default="technician")
    p_shift.add_argument("--from", dest="from_time", default="00:00", help="Inizio HH:MM")
    p_shift.add_argument("--to", dest="to_time", default="23:59", help="Fine HH:MM")
    p_shift.add_argument("--closed", action="store_true", help="Rimuove tutti i turni (simula fuori turno)")

    p_rev = sub.add_parser("revoke", help="Revoca un operatore per UID del badge")
    p_rev.add_argument("--uid", required=True)

    p_unlock = sub.add_parser("unlock", help="Sblocca un operatore dopo blocco PIN temporaneo o definitivo")
    unlock_group = p_unlock.add_mutually_exclusive_group(required=True)
    unlock_group.add_argument("--id", help="ID operatore (es. op-01)")
    unlock_group.add_argument("--uid", help="UID del badge in hex (es. 04AABBCC)")

    sub.add_parser("queue", help="Mostra il numero di eventi firmati in coda locale")

    args = parser.parse_args()
    cfg = load_config()
    signing_key = load_or_create_signing_key(cfg.secrets_dir / "gateway.key")
    k_pseud = load_or_create_pseudonym_key(cfg.secrets_dir / "k_pseud.bin")
    pub_path = export_public_key_pem(signing_key, cfg.data_dir / "public_key.pem")
    store = GatewayStore(cfg.data_dir / "gateway.db")

    try:
        if args.cmd == "init":
            if store.get_policy() is None:
                policy = _make_default_policy(cfg.terminal_id, args.valid_hours)
                _save_updated_policy(store, policy, bump_version=False)
            else:
                print("Policy già presente nel database.")
            print(f"Chiavi pronte. Chiave pubblica per il backend: {pub_path}")
            return 0

        if args.cmd == "add-operator":
            if args.pin and args.generate_pin:
                print("Errore: specifica --pin oppure --generate-pin, non entrambi.", file=sys.stderr)
                return 1
            generated = args.generate_pin or not args.pin
            if generated:
                pin_value = generate_secure_pin()
            else:
                pin_value = args.pin
                ok, reason = validate_pin(pin_value)
                if not ok:
                    print(f"Errore: {reason}.", file=sys.stderr)
                    return 1
            subject = compute_subject(k_pseud, args.uid)
            pin_hash = hash_pin(pin_value)
            store.upsert_operator(args.id, subject, pin_hash)
            policy_rec = store.get_policy()
            policy = policy_rec.policy if policy_rec else _make_default_policy(cfg.terminal_id, 24)
            policy.setdefault("subjects", {})[subject] = {"role": args.role, "active": True}
            _save_updated_policy(store, policy, bump_version=policy_rec is not None)
            print(f"Operatore {args.id} registrato (subject={subject[:16]}..., role={args.role}).")
            if generated:
                print(f"PIN generato (mostrato una sola volta, non salvato in chiaro): {pin_value}")
            return 0

        if args.cmd == "set-shift":
            policy_rec = store.get_policy()
            if policy_rec is None:
                print("Errore: esegui prima 'provision.py init'.", file=sys.stderr)
                return 1
            policy = policy_rec.policy
            shifts = [] if args.closed else [
                {"days": [1, 2, 3, 4, 5, 6, 7], "from": args.from_time, "to": args.to_time}
            ]
            updated = False
            for rule in policy.get("rules", []):
                if rule.get("role") == args.role and rule.get("terminal_id") == cfg.terminal_id:
                    rule["shifts"] = shifts
                    updated = True
            if not updated:
                policy.setdefault("rules", []).append(
                    {"role": args.role, "terminal_id": cfg.terminal_id, "shifts": shifts}
                )
            _save_updated_policy(store, policy)
            return 0

        if args.cmd == "revoke":
            policy_rec = store.get_policy()
            if policy_rec is None:
                print("Errore: nessuna policy presente.", file=sys.stderr)
                return 1
            subject = compute_subject(k_pseud, args.uid)
            policy = policy_rec.policy
            if subject in policy.get("subjects", {}):
                policy["subjects"][subject]["active"] = False
                _save_updated_policy(store, policy)
                print(f"Operatore revocato (subject={subject[:16]}...).")
            else:
                print("Nessun operatore trovato nella policy per questo badge.")
            return 0

        if args.cmd == "unlock":
            if args.id:
                unlocked = store.unlock_operator(operator_id=args.id)
                label = args.id
            else:
                subject = compute_subject(k_pseud, args.uid)
                unlocked = store.unlock_operator(subject=subject)
                label = f"subject={subject[:16]}..."
            if unlocked:
                print(f"Operatore sbloccato ({label}).")
                return 0
            print(f"Nessun operatore trovato ({label}).", file=sys.stderr)
            return 1

        if args.cmd == "queue":
            pending = store.get_unacked_events()
            print(f"Eventi in coda locale non ancora confermati: {len(pending)}")
            for seq, raw in pending[-5:]:
                ev = json.loads(raw)["event"]
                print(f"  seq={seq} type={ev['type']} reason={ev.get('reason', '-')} online={ev['online']}")
            return 0
    finally:
        store.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
