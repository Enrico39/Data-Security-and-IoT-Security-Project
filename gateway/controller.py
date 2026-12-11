"""Macchina a stati del gateway: dialogo con Arduino Uno, verifica 2FA, policy ed eventi."""

from __future__ import annotations

import logging
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable

from cryptography.hazmat.primitives.asymmetric import ec

from crypto_utils import canonical_sha256, compute_subject, sign_event, verify_pin, verify_policy_envelope
from db import GatewayStore, format_ts_utc
from policy import check_subject_status, evaluate_access, validate_policy_update

log = logging.getLogger("gateway.controller")

PROTOCOL_CONTEXT = "unisa-ac/event/v1"
SCHEMA_VERSION = 1
UID_RE = re.compile(r"^[0-9A-F]{8}$|^[0-9A-F]{14}$|^[0-9A-F]{20}$")
PIN_RE = re.compile(r"^\d{6}$")


@dataclass
class ActiveSession:
    session_id: str
    phase: str  # "armed" | "awaiting_pin"
    subject: str | None = None
    operator_id: str | None = None


class GatewayController:
    """Gestisce una sessione alla volta sul terminale e produce eventi firmati."""

    def __init__(
        self,
        store: GatewayStore,
        signing_key: ec.EllipticCurvePrivateKey,
        k_pseud: bytes,
        gateway_id: str,
        terminal_id: str,
        kid: str,
        tz_name: str = "Europe/Rome",
        is_online_fn: Callable[[], bool] | None = None,
        on_event_queued: Callable[[], None] | None = None,
        on_access_granted: Callable[[str], None] | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._store = store
        self._signing_key = signing_key
        self._k_pseud = k_pseud
        self._gateway_id = gateway_id
        self._terminal_id = terminal_id
        self._kid = kid
        self._tz_name = tz_name
        self._is_online_fn = is_online_fn or (lambda: False)
        self._on_event_queued = on_event_queued or (lambda: None)
        self._on_access_granted = on_access_granted or (lambda _subject: None)
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))
        self._session: ActiveSession | None = None

    @property
    def current_session(self) -> ActiveSession | None:
        return self._session

    def emit_system_event(self, event_type: str) -> int:
        """Registra un evento di sistema (GATEWAY_STARTED o POLICY_APPLIED)."""
        return self._record_event(event_type=event_type)

    def emit_unlock_ended(self, subject: str) -> int:
        """Registra la fine della finestra di sblocco simulata (5 s)."""
        return self._record_event(event_type="SIMULATED_UNLOCK_ENDED", subject=subject)

    def apply_remote_policy(
        self,
        envelope: dict[str, Any],
        policy_public_key: ec.EllipticCurvePublicKey,
    ) -> tuple[bool, str]:
        """Verifica firma ES256, anti-rollback e scadenza; applica la policy ed emette POLICY_APPLIED."""
        if not verify_policy_envelope(envelope, policy_public_key):
            log.warning("Policy remota scartata: firma ES256 non valida")
            return False, "firma non valida"

        policy = envelope["policy"]
        current = self._store.get_policy()
        current_version = current.version if current else 0
        now = self._now_fn()
        ok, reason = validate_policy_update(policy, current_version, now)
        if not ok:
            log.warning("Policy remota scartata: %s", reason)
            return False, reason

        policy_hash = canonical_sha256(policy)
        self._store.save_policy(
            version=policy["version"],
            policy_hash=policy_hash,
            policy=policy,
            now_utc=now,
        )
        seq = self.emit_system_event("POLICY_APPLIED")
        log.info(
            "Policy remota applicata: version=%d hash=%s... (evento POLICY_APPLIED seq=%d)",
            policy["version"],
            policy_hash[:16],
            seq,
        )
        return True, "ok"

    def _record_event(
        self,
        event_type: str,
        subject: str | None = None,
        factors: dict[str, str] | None = None,
        reason: str | None = None,
    ) -> int:
        now = self._now_fn()
        policy_rec = self._store.get_policy()
        policy_version = policy_rec.version if policy_rec else 0
        policy_hash = policy_rec.policy_hash if policy_rec else ("0" * 64)

        def _build(seq: int) -> dict[str, Any]:
            event: dict[str, Any] = {
                "ctx": PROTOCOL_CONTEXT,
                "v": SCHEMA_VERSION,
                "gateway_id": self._gateway_id,
                "terminal_id": self._terminal_id,
                "seq": seq,
                "ts": format_ts_utc(now),
                "type": event_type,
                "policy_version": policy_version,
                "policy_hash": policy_hash,
                "online": bool(self._is_online_fn()),
            }
            if subject is not None:
                event["subject"] = subject
            if factors is not None:
                event["factors"] = factors
            if reason is not None:
                event["reason"] = reason
            return sign_event(event, self._signing_key, self._kid)

        seq, _ = self._store.allocate_seq_and_enqueue(_build, now)
        log.info(
            "Evento firmato seq=%d type=%s reason=%s online=%s",
            seq,
            event_type,
            reason or "-",
            bool(self._is_online_fn()),
        )
        self._on_event_queued()
        return seq

    def handle_line(self, raw_line: str) -> str | None:
        """Elabora una riga ricevuta dall'Arduino Uno e restituisce l'eventuale comando di risposta."""
        line = raw_line.strip()
        if not line:
            return None
        parts = line.split(" ")
        cmd = parts[0]

        if cmd == "ERROR":
            log.error("Errore hardware segnalato dal terminale: %s", line)
            self._session = None
            return None

        if cmd == "READY" and len(parts) == 1:
            sid = secrets.token_hex(8).upper()
            self._session = ActiveSession(session_id=sid, phase="armed")
            return f"ARM {sid}"

        # Tutti gli altri comandi richiedono una sessione attiva e l'ID corrispondente.
        if self._session is None or len(parts) < 2 or parts[1] != self._session.session_id:
            log.warning("Messaggio ignorato (sessione assente o ID non valido): %s", cmd)
            return None

        sid = self._session.session_id

        if cmd == "ARMED" and len(parts) == 2:
            return None

        if cmd == "BADGE_FAIL" and len(parts) == 2:
            log.warning("Challenge badge fallita sul terminale (sessione chiusa)")
            self._session = None
            return None

        if cmd == "CANCEL" and len(parts) == 2:
            if self._session.phase == "awaiting_pin" and self._session.subject:
                self._record_event(
                    event_type="ACCESS_DENIED",
                    subject=self._session.subject,
                    factors={"badge": "ok", "pin": "skipped"},
                    reason="CANCELLED",
                )
            self._session = None
            return None

        if cmd == "TIMEOUT" and len(parts) == 2:
            if self._session.phase == "awaiting_pin" and self._session.subject:
                self._record_event(
                    event_type="ACCESS_DENIED",
                    subject=self._session.subject,
                    factors={"badge": "ok", "pin": "skipped"},
                    reason="TIMEOUT",
                )
            self._session = None
            return None

        if cmd == "BADGE_OK" and len(parts) == 3 and self._session.phase == "armed":
            return self._handle_badge_ok(sid, parts[2].upper())

        if cmd == "PIN" and len(parts) == 3 and self._session.phase == "awaiting_pin":
            return self._handle_pin(sid, parts[2])

        log.warning("Comando fuori fase o malformato ignorato: %s (fase=%s)", cmd, self._session.phase)
        return None

    def _handle_badge_ok(self, sid: str, uid_hex: str) -> str:
        if not UID_RE.match(uid_hex):
            log.warning("Formato UID non valido ricevuto dal terminale")
            self._session = None
            return f"DENY {sid}"

        now = self._now_fn()
        subject = compute_subject(self._k_pseud, uid_hex)
        operator = self._store.get_operator_by_subject(subject)
        if operator is None:
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": "fail", "pin": "skipped"},
                reason="BADGE_UNKNOWN",
            )
            self._session = None
            return f"DENY {sid}"

        policy_rec = self._store.get_policy()
        if policy_rec is None:
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": "ok", "pin": "skipped"},
                reason="POLICY_EXPIRED",
            )
            self._session = None
            return f"DENY {sid}"

        prelim = check_subject_status(policy_rec.policy, subject, now)
        if not prelim.allowed:
            badge_outcome = "fail" if prelim.reason == "BADGE_REVOKED" else "ok"
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": badge_outcome, "pin": "skipped"},
                reason=prelim.reason,
            )
            self._session = None
            return f"DENY {sid}"

        if self._store.is_operator_locked(operator.operator_id, now):
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": "ok", "pin": "skipped"},
                reason="PIN_LOCKED",
            )
            self._session = None
            return f"DENY {sid}"

        self._session.phase = "awaiting_pin"
        self._session.subject = subject
        self._session.operator_id = operator.operator_id
        return f"ASK {sid}"

    def _handle_pin(self, sid: str, pin_digits: str) -> str:
        assert self._session is not None
        subject = self._session.subject
        operator_id = self._session.operator_id
        # Consuma sempre la sessione: una sessione consente una sola verifica PIN.
        self._session = None

        if not subject or not operator_id or not PIN_RE.match(pin_digits):
            return f"DENY {sid}"

        now = self._now_fn()
        operator = self._store.get_operator_by_subject(subject)
        if operator is None:
            return f"DENY {sid}"

        if self._store.is_operator_locked(operator_id, now):
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": "ok", "pin": "skipped"},
                reason="PIN_LOCKED",
            )
            return f"DENY {sid}"

        pin_ok = verify_pin(operator.pin_hash, pin_digits)
        if not pin_ok:
            total_fails, _locked_until, permanently_locked = self._store.record_pin_failure(operator_id, now)
            if permanently_locked:
                log.warning(
                    "Operatore %s bloccato definitivamente dopo %d errori PIN consecutivi",
                    operator_id,
                    total_fails,
                )
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": "ok", "pin": "fail"},
                reason="PIN_WRONG",
            )
            return f"DENY {sid}"

        # PIN corretto: azzera gli errori consecutivi anche se la policy dovesse negare l'accesso.
        self._store.reset_pin_failures(operator_id)

        policy_rec = self._store.get_policy()
        if policy_rec is None:
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": "ok", "pin": "ok"},
                reason="POLICY_EXPIRED",
            )
            return f"DENY {sid}"

        decision = evaluate_access(
            policy_rec.policy,
            subject=subject,
            terminal_id=self._terminal_id,
            now_utc=now,
            tz_name=self._tz_name,
        )
        if not decision.allowed:
            self._record_event(
                event_type="ACCESS_DENIED",
                subject=subject,
                factors={"badge": "ok", "pin": "ok"},
                reason=decision.reason,
            )
            return f"DENY {sid}"

        self._record_event(
            event_type="ACCESS_GRANTED",
            subject=subject,
            factors={"badge": "ok", "pin": "ok"},
        )
        self._on_access_granted(subject)
        return f"ALLOW {sid}"
