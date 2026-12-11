"""Test automatici del gateway (senza hardware Arduino/GPIO/MQTT)."""

from __future__ import annotations

import base64
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

GATEWAY_DIR = Path(__file__).resolve().parents[1]
if str(GATEWAY_DIR) not in sys.path:
    sys.path.insert(0, str(GATEWAY_DIR))

from controller import GatewayController  # noqa: E402
from crypto_utils import (  # noqa: E402
    canonical_bytes,
    canonical_sha256,
    compute_subject,
    hash_pin,
    load_or_create_pseudonym_key,
    load_or_create_signing_key,
)
from db import GatewayStore, format_ts_utc  # noqa: E402


class FakeClock:
    def __init__(self, start: datetime) -> None:
        self.now = start

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **kwargs) -> None:
        self.now += timedelta(**kwargs)


class GatewayControllerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.store = GatewayStore(root / "gateway.db")
        self.signing_key = load_or_create_signing_key(root / "secrets" / "gateway.key")
        self.k_pseud = load_or_create_pseudonym_key(root / "secrets" / "k_pseud.bin")
        # Martedì 2 dicembre 2026 alle 10:00 UTC (11:00 Europe/Rome)
        self.clock = FakeClock(datetime(2026, 12, 2, 10, 0, 0, tzinfo=timezone.utc))
        self.online = True
        self.granted_subjects: list[str] = []

        self.demo_uid = "04AABBCC"
        self.demo_pin = "482917"
        self.demo_subject = compute_subject(self.k_pseud, self.demo_uid)
        self.store.upsert_operator("op-01", self.demo_subject, hash_pin(self.demo_pin))
        self._install_policy(shift_from="08:00", shift_to="16:00", active=True)

        self.ctrl = GatewayController(
            store=self.store,
            signing_key=self.signing_key,
            k_pseud=self.k_pseud,
            gateway_id="gw-01",
            terminal_id="term-01",
            kid="gw-01-k1",
            tz_name="Europe/Rome",
            is_online_fn=lambda: self.online,
            on_access_granted=self.granted_subjects.append,
            now_fn=self.clock,
        )

    def tearDown(self) -> None:
        self.store.close()
        self.tmp.cleanup()

    def _install_policy(
        self,
        shift_from: str = "08:00",
        shift_to: str = "16:00",
        active: bool = True,
        expires_in_hours: int = 24,
        version: int = 1,
    ) -> None:
        policy = {
            "version": version,
            "issued_at": format_ts_utc(self.clock.now),
            "expires_at": format_ts_utc(self.clock.now + timedelta(hours=expires_in_hours)),
            "subjects": {self.demo_subject: {"role": "technician", "active": active}},
            "rules": [
                {
                    "role": "technician",
                    "terminal_id": "term-01",
                    "shifts": [{"days": [1, 2, 3, 4, 5], "from": shift_from, "to": shift_to}],
                }
            ],
        }
        self.store.save_policy(version, canonical_sha256(policy), policy, self.clock.now)

    def _start_session(self) -> str:
        reply = self.ctrl.handle_line("READY")
        assert reply is not None and reply.startswith("ARM ")
        sid = reply.split(" ")[1]
        self.assertIsNone(self.ctrl.handle_line(f"ARMED {sid}"))
        return sid

    def _last_event(self) -> dict:
        pending = self.store.get_unacked_events()
        self.assertGreater(len(pending), 0)
        envelope = json.loads(pending[-1][1])
        # Verifica sempre la firma ECDSA P-256 sulla forma canonica RFC 8785.
        sig_der = base64.b64decode(envelope["sig"]["value"])
        self.signing_key.public_key().verify(
            sig_der, canonical_bytes(envelope["event"]), ec.ECDSA(hashes.SHA256())
        )
        return envelope["event"]

    def test_scenario_1_in_shift_granted(self) -> None:
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
        self.assertEqual(self.ctrl.handle_line(f"PIN {sid} {self.demo_pin}"), f"ALLOW {sid}")
        self.assertEqual(self.granted_subjects, [self.demo_subject])

        ev = self._last_event()
        self.assertEqual(ev["type"], "ACCESS_GRANTED")
        self.assertEqual(ev["factors"], {"badge": "ok", "pin": "ok"})
        self.assertEqual(ev["subject"], self.demo_subject)
        self.assertTrue(ev["online"])
        self.assertNotIn("reason", ev)

    def test_scenario_2_out_of_shift_denied_and_resets_pin_errors(self) -> None:
        # 2 errori PIN precedenti
        for _ in range(2):
            sid = self._start_session()
            self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
            self.assertEqual(self.ctrl.handle_line(f"PIN {sid} 739104"), f"DENY {sid}")

        # Ora fuori turno (turno 18:00-20:00, ora locale 11:00)
        self._install_policy(shift_from="18:00", shift_to="20:00", version=2)
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
        self.assertEqual(self.ctrl.handle_line(f"PIN {sid} {self.demo_pin}"), f"DENY {sid}")

        ev = self._last_event()
        self.assertEqual(ev["type"], "ACCESS_DENIED")
        self.assertEqual(ev["reason"], "OUT_OF_SHIFT")
        self.assertEqual(ev["factors"], {"badge": "ok", "pin": "ok"})
        # Il PIN corretto ha azzerato i tentativi falliti.
        op = self.store.get_operator_by_subject(self.demo_subject)
        assert op is not None
        self.assertEqual(op.failed_attempts, 0)
        self.assertEqual(op.total_failed_attempts, 0)

    def test_scenario_3_offline_queue_and_ack(self) -> None:
        self.online = False
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
        self.assertEqual(self.ctrl.handle_line(f"PIN {sid} {self.demo_pin}"), f"ALLOW {sid}")

        ev = self._last_event()
        self.assertFalse(ev["online"])
        self.assertEqual(len(self.store.get_unacked_events()), 1)

        removed = self.store.mark_acked_up_to(ev["seq"])
        self.assertEqual(removed, 1)
        self.assertEqual(len(self.store.get_unacked_events()), 0)

    def test_pin_lockout_progressive_backoff_and_permanent_lock(self) -> None:
        # 3 errori -> blocco temporaneo 60 s
        for _ in range(3):
            sid = self._start_session()
            self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
            self.assertEqual(self.ctrl.handle_line(f"PIN {sid} 739104"), f"DENY {sid}")

        # Al 4° tentativo entro 60 s viene negato già a BADGE_OK
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"DENY {sid}")
        ev = self._last_event()
        self.assertEqual(ev["reason"], "PIN_LOCKED")
        self.assertEqual(ev["factors"], {"badge": "ok", "pin": "skipped"})

        # Dopo 61 s il blocco temporaneo si sblocca
        self.clock.advance(seconds=61)
        # Errori 4, 5, 6 -> blocco 5 min (300 s)
        for _ in range(3):
            sid = self._start_session()
            self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
            self.assertEqual(self.ctrl.handle_line(f"PIN {sid} 739104"), f"DENY {sid}")
        self.clock.advance(seconds=301)

        # Errori 7, 8, 9 -> blocco 15 min (900 s)
        for _ in range(3):
            sid = self._start_session()
            self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
            self.assertEqual(self.ctrl.handle_line(f"PIN {sid} 739104"), f"DENY {sid}")
        self.clock.advance(seconds=901)

        # 10° errore consecutivo -> blocco definitivo (FIPS 201-3)
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
        self.assertEqual(self.ctrl.handle_line(f"PIN {sid} 739104"), f"DENY {sid}")
        op = self.store.get_operator_by_subject(self.demo_subject)
        assert op is not None
        self.assertTrue(op.permanently_locked)
        self.assertEqual(op.total_failed_attempts, 10)

        # Anche dopo 24 ore resta bloccato
        self.clock.advance(hours=24)
        self._install_policy(version=2, expires_in_hours=48)
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"DENY {sid}")
        self.assertEqual(self._last_event()["reason"], "PIN_LOCKED")

        # Sblocco amministrativo esplicito -> di nuovo abilitato
        self.assertTrue(self.store.unlock_operator(operator_id="op-01"))
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
        self.assertEqual(self.ctrl.handle_line(f"PIN {sid} {self.demo_pin}"), f"ALLOW {sid}")

    def test_pin_format_validation_and_weak_pin_rejection(self) -> None:
        from crypto_utils import generate_secure_pin, validate_pin

        # Controller rifiuta PIN da 4 cifre (vecchio formato)
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
        self.assertEqual(self.ctrl.handle_line(f"PIN {sid} 1234"), f"DENY {sid}")

        # PIN banali rifiutati
        for bad in (
            "1234",      # lunghezza errata
            "1234567",   # lunghezza errata
            "12345a",    # non numerico
            "000000",    # tutte uguali
            "121212",    # varietà <= 2
            "123123",    # pattern ripetuto
            "123456",    # sequenza crescente
            "654321",    # sequenza decrescente
            "789012",    # sequenza ciclica
            "147258",    # colonna tastierino
            "150899",    # data GGMMAA
            "990815",    # data AAMMGG
            "199805",    # data AAAAMM
            "202612",    # data AAAAMM
        ):
            ok, _ = validate_pin(bad)
            self.assertFalse(ok, f"PIN debole accettato erroneamente: {bad}")

        # PIN valido e generatore casuale
        ok, _ = validate_pin("482917")
        self.assertTrue(ok)
        for _ in range(20):
            generated = generate_secure_pin()
            self.assertEqual(len(generated), 6)
            self.assertTrue(generated.isdigit())
            self.assertTrue(validate_pin(generated)[0])

    def test_badge_unknown_revoked_and_policy_expired(self) -> None:
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} DEADBEEF"), f"DENY {sid}")
        self.assertEqual(self._last_event()["reason"], "BADGE_UNKNOWN")

        self._install_policy(active=False, version=2)
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"DENY {sid}")
        self.assertEqual(self._last_event()["reason"], "BADGE_REVOKED")

        self._install_policy(active=True, expires_in_hours=-1, version=3)
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"DENY {sid}")
        self.assertEqual(self._last_event()["reason"], "POLICY_EXPIRED")

    def test_replay_wrong_session_and_cancel_timeout(self) -> None:
        sid = self._start_session()
        # PIN inviato prima del badge -> ignorato
        self.assertIsNone(self.ctrl.handle_line(f"PIN {sid} {self.demo_pin}"))
        # ID sessione diverso -> ignorato
        self.assertIsNone(self.ctrl.handle_line(f"BADGE_OK 0000000000000000 {self.demo_uid}"))

        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"ASK {sid}")
        self.assertIsNone(self.ctrl.handle_line(f"CANCEL {sid}"))
        self.assertEqual(self._last_event()["reason"], "CANCELLED")
        # Replay del PIN dopo CANCEL -> ignorato
        self.assertIsNone(self.ctrl.handle_line(f"PIN {sid} {self.demo_pin}"))

        sid2 = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid2} {self.demo_uid}"), f"ASK {sid2}")
        self.assertIsNone(self.ctrl.handle_line(f"TIMEOUT {sid2}"))
        self.assertEqual(self._last_event()["reason"], "TIMEOUT")

    def test_remote_signed_policy_apply_and_rejections(self) -> None:
        import base64
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec
        from crypto_utils import canonical_bytes

        policy_key = ec.generate_private_key(ec.SECP256R1())
        policy_pub = policy_key.public_key()

        def sign_pol(pol: dict) -> dict:
            der = policy_key.sign(canonical_bytes(pol), ec.ECDSA(hashes.SHA256()))
            return {
                "policy": pol,
                "sig": {"alg": "ES256", "kid": "policy-2026-01", "value": base64.b64encode(der).decode("ascii")},
            }

        now = self.clock.now
        valid_pol = {
            "version": 5,
            "issued_at": format_ts_utc(now),
            "expires_at": format_ts_utc(now + timedelta(hours=12)),
            "subjects": {self.demo_subject: {"role": "technician", "active": False}},
            "rules": [],
        }

        # 1. Firma manomessa -> rifiutata
        bad_env = sign_pol(valid_pol)
        bad_env["policy"] = dict(valid_pol, version=6)
        ok, _ = self.ctrl.apply_remote_policy(bad_env, policy_pub)
        self.assertFalse(ok)
        self.assertEqual(self.store.get_policy().version, 1)

        # 2. Policy già scaduta -> rifiutata
        expired_pol = dict(valid_pol, version=4, expires_at=format_ts_utc(now - timedelta(minutes=1)))
        ok, _ = self.ctrl.apply_remote_policy(sign_pol(expired_pol), policy_pub)
        self.assertFalse(ok)

        # 3. Policy valida (revoca operatore) -> applicata ed emette POLICY_APPLIED
        ok, _ = self.ctrl.apply_remote_policy(sign_pol(valid_pol), policy_pub)
        self.assertTrue(ok)
        self.assertEqual(self.store.get_policy().version, 5)
        self.assertEqual(self._last_event()["type"], "POLICY_APPLIED")
        self.assertEqual(self._last_event()["policy_version"], 5)

        # 4. Rollback (version <= 5) -> rifiutato
        ok, _ = self.ctrl.apply_remote_policy(sign_pol(valid_pol), policy_pub)
        self.assertFalse(ok)

        # 5. L'operatore revocato dalla policy remota ora è subito negato
        sid = self._start_session()
        self.assertEqual(self.ctrl.handle_line(f"BADGE_OK {sid} {self.demo_uid}"), f"DENY {sid}")
        self.assertEqual(self._last_event()["reason"], "BADGE_REVOKED")

    def test_ecdsa_rfc6979_deterministic_signing(self) -> None:
        from crypto_utils import sign_event

        ev = {"v": 1, "gateway_id": "gw-01", "seq": 1, "type": "GATEWAY_STARTED"}
        s1 = sign_event(ev, self.signing_key, "gw-01-k1")["sig"]["value"]
        s2 = sign_event(ev, self.signing_key, "gw-01-k1")["sig"]["value"]
        self.assertEqual(s1, s2)


if __name__ == "__main__":
    unittest.main()
