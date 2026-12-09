"""Valutazione della policy locale di accesso (docs/event-schema.md §6)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo


@dataclass(frozen=True)
class PolicyDecision:
    allowed: bool
    reason: str | None = None
    role: str | None = None


def _parse_iso_utc(value: str) -> datetime:
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _time_to_minutes(hhmm: str) -> int:
    hour_s, min_s = hhmm.split(":", 1)
    return int(hour_s) * 60 + int(min_s)


def _in_shift(local_now: datetime, shifts: list[dict[str, Any]]) -> bool:
    iso_day = local_now.isoweekday()  # 1=Lunedì .. 7=Domenica
    now_minutes = local_now.hour * 60 + local_now.minute
    for shift in shifts:
        days = shift.get("days", [])
        if iso_day not in days:
            continue
        start_m = _time_to_minutes(shift["from"])
        end_m = _time_to_minutes(shift["to"])
        if start_m <= end_m:
            if start_m <= now_minutes < end_m:
                return True
        else:
            # Turno che attraversa la mezzanotte (es. 22:00 -> 06:00).
            if now_minutes >= start_m or now_minutes < end_m:
                return True
    return False


def is_policy_expired(policy: dict[str, Any], now_utc: datetime) -> bool:
    expires_at = _parse_iso_utc(policy["expires_at"])
    return now_utc >= expires_at


def validate_policy_update(
    policy: dict[str, Any],
    current_version: int,
    now_utc: datetime,
) -> tuple[bool, str]:
    """Controlla struttura, anti-rollback (version) e scadenza (expires_at > now)."""
    if not isinstance(policy, dict):
        return False, "policy non è un oggetto JSON"
    version = policy.get("version")
    if not isinstance(version, int) or isinstance(version, bool) or version <= current_version:
        return False, f"versione non crescente (ricevuta={version}, attuale={current_version})"
    expires_raw = policy.get("expires_at")
    if not isinstance(expires_raw, str) or not expires_raw:
        return False, "manca expires_at"
    try:
        expires_at = _parse_iso_utc(expires_raw)
    except ValueError:
        return False, "expires_at non è un timestamp ISO 8601 valido"
    if now_utc >= expires_at:
        return False, "policy già scaduta"
    if not isinstance(policy.get("subjects"), dict):
        return False, "campo subjects mancante o non valido"
    if not isinstance(policy.get("rules"), list):
        return False, "campo rules mancante o non valido"
    return True, "ok"


def check_subject_status(policy: dict[str, Any], subject: str, now_utc: datetime) -> PolicyDecision:
    """Controllo preliminare dopo BADGE_OK: scadenza policy e revoca."""
    if is_policy_expired(policy, now_utc):
        return PolicyDecision(allowed=False, reason="POLICY_EXPIRED")

    subjects = policy.get("subjects", {})
    entry = subjects.get(subject)
    if entry is None:
        return PolicyDecision(allowed=False, reason="BADGE_REVOKED")
    if not entry.get("active", False):
        return PolicyDecision(allowed=False, reason="BADGE_REVOKED", role=entry.get("role"))
    return PolicyDecision(allowed=True, role=entry.get("role"))


def evaluate_access(
    policy: dict[str, Any],
    subject: str,
    terminal_id: str,
    now_utc: datetime,
    tz_name: str = "Europe/Rome",
) -> PolicyDecision:
    """Valutazione completa dopo badge + PIN corretti: scadenza, revoca, ruolo e turno."""
    prelim = check_subject_status(policy, subject, now_utc)
    if not prelim.allowed:
        return prelim

    role = prelim.role
    matching_rules = [
        rule
        for rule in policy.get("rules", [])
        if rule.get("role") == role and rule.get("terminal_id") == terminal_id
    ]
    if not matching_rules:
        return PolicyDecision(allowed=False, reason="ROLE_NOT_ALLOWED", role=role)

    local_now = now_utc.astimezone(ZoneInfo(tz_name))
    for rule in matching_rules:
        if _in_shift(local_now, rule.get("shifts", [])):
            return PolicyDecision(allowed=True, role=role)

    return PolicyDecision(allowed=False, reason="OUT_OF_SHIFT", role=role)
