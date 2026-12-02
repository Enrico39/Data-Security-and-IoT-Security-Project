"""Persistenza locale SQLite del gateway (operatori, policy, seq e coda offline)."""

from __future__ import annotations

import json
import sqlite3
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

# Backoff progressivo sui tentativi PIN errati consecutivi:
# 3 errori -> 60 s, 6 errori -> 5 min, 9+ errori -> 15 min.
LOCKOUT_STEPS_SECONDS = (60, 300, 900)
MAX_CONSECUTIVE_FAILS = 3


@dataclass(frozen=True)
class OperatorRecord:
    operator_id: str
    subject: str
    pin_hash: str
    failed_attempts: int
    lock_tier: int
    locked_until: datetime | None


@dataclass(frozen=True)
class PolicyRecord:
    version: int
    policy_hash: str
    policy: dict[str, Any]
    expires_at: str


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    return datetime.fromisoformat(value).astimezone(timezone.utc)


def format_ts_utc(dt: datetime) -> str:
    """Formatta un datetime UTC in RFC 3339 con esattamente 3 cifre millisecondi."""
    utc = dt.astimezone(timezone.utc)
    ms = utc.microsecond // 1000
    return utc.strftime("%Y-%m-%dT%H:%M:%S") + f".{ms:03d}Z"


class GatewayStore:
    """Archivio SQLite thread-safe in modalità WAL."""

    def __init__(self, db_path: Path) -> None:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(str(db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA synchronous=FULL;")
            self._init_schema()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _init_schema(self) -> None:
        self._conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS operators (
                operator_id TEXT PRIMARY KEY,
                subject TEXT NOT NULL UNIQUE,
                pin_hash TEXT NOT NULL,
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                lock_tier INTEGER NOT NULL DEFAULT 0,
                locked_until TEXT
            );

            CREATE TABLE IF NOT EXISTS policy_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                version INTEGER NOT NULL,
                policy_hash TEXT NOT NULL,
                policy_json TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                applied_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS gateway_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS event_queue (
                seq INTEGER PRIMARY KEY,
                envelope_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                acked INTEGER NOT NULL DEFAULT 0
            );
            """
        )
        self._conn.execute(
            "INSERT OR IGNORE INTO gateway_meta (key, value) VALUES ('last_seq', '0')"
        )
        self._conn.commit()

    # --- Operatori e throttling ---

    def upsert_operator(self, operator_id: str, subject: str, pin_hash: str) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO operators (operator_id, subject, pin_hash, failed_attempts, lock_tier, locked_until)
                VALUES (?, ?, ?, 0, 0, NULL)
                ON CONFLICT(operator_id) DO UPDATE SET
                    subject = excluded.subject,
                    pin_hash = excluded.pin_hash,
                    failed_attempts = 0,
                    lock_tier = 0,
                    locked_until = NULL
                """,
                (operator_id, subject, pin_hash),
            )
            self._conn.commit()

    def get_operator_by_subject(self, subject: str) -> OperatorRecord | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM operators WHERE subject = ?", (subject,)
            ).fetchone()
        if not row:
            return None
        return OperatorRecord(
            operator_id=row["operator_id"],
            subject=row["subject"],
            pin_hash=row["pin_hash"],
            failed_attempts=row["failed_attempts"],
            lock_tier=row["lock_tier"],
            locked_until=_parse_dt(row["locked_until"]),
        )

    def is_operator_locked(self, operator_id: str, now_utc: datetime) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT locked_until FROM operators WHERE operator_id = ?",
                (operator_id,),
            ).fetchone()
            if not row or not row["locked_until"]:
                return False
            until = _parse_dt(row["locked_until"])
            if until is not None and now_utc < until:
                return True
            # Blocco scaduto: libera il campo ma mantiene lock_tier fino a un PIN corretto.
            self._conn.execute(
                "UPDATE operators SET locked_until = NULL, failed_attempts = 0 WHERE operator_id = ?",
                (operator_id,),
            )
            self._conn.commit()
            return False

    def record_pin_failure(self, operator_id: str, now_utc: datetime) -> tuple[int, datetime | None]:
        """Incrementa gli errori consecutivi e applica il backoff progressivo alla soglia."""
        with self._lock:
            row = self._conn.execute(
                "SELECT failed_attempts, lock_tier FROM operators WHERE operator_id = ?",
                (operator_id,),
            ).fetchone()
            if not row:
                return 0, None
            fails = row["failed_attempts"] + 1
            tier = row["lock_tier"]
            locked_until: datetime | None = None
            if fails >= MAX_CONSECUTIVE_FAILS:
                duration_s = LOCKOUT_STEPS_SECONDS[min(tier, len(LOCKOUT_STEPS_SECONDS) - 1)]
                locked_until = now_utc + timedelta(seconds=duration_s)
                fails = 0
                tier = min(tier + 1, len(LOCKOUT_STEPS_SECONDS) - 1)
            self._conn.execute(
                """
                UPDATE operators
                SET failed_attempts = ?, lock_tier = ?, locked_until = ?
                WHERE operator_id = ?
                """,
                (
                    fails,
                    tier,
                    format_ts_utc(locked_until) if locked_until else None,
                    operator_id,
                ),
            )
            self._conn.commit()
            return fails, locked_until

    def reset_pin_failures(self, operator_id: str) -> None:
        with self._lock:
            self._conn.execute(
                """
                UPDATE operators
                SET failed_attempts = 0, lock_tier = 0, locked_until = NULL
                WHERE operator_id = ?
                """,
                (operator_id,),
            )
            self._conn.commit()

    # --- Policy locale ---

    def save_policy(
        self, version: int, policy_hash: str, policy: dict[str, Any], now_utc: datetime
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO policy_state (id, version, policy_hash, policy_json, expires_at, applied_at)
                VALUES (1, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    version = excluded.version,
                    policy_hash = excluded.policy_hash,
                    policy_json = excluded.policy_json,
                    expires_at = excluded.expires_at,
                    applied_at = excluded.applied_at
                """,
                (
                    version,
                    policy_hash,
                    json.dumps(policy, separators=(",", ":")),
                    policy["expires_at"],
                    format_ts_utc(now_utc),
                ),
            )
            self._conn.commit()

    def get_policy(self) -> PolicyRecord | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM policy_state WHERE id = 1").fetchone()
        if not row:
            return None
        return PolicyRecord(
            version=row["version"],
            policy_hash=row["policy_hash"],
            policy=json.loads(row["policy_json"]),
            expires_at=row["expires_at"],
        )

    # --- Sequenza persistente e coda offline ---

    def allocate_seq_and_enqueue(
        self, build_envelope_fn, now_utc: datetime
    ) -> tuple[int, dict[str, Any]]:
        """Assegna il prossimo seq e salva la busta firmata in un'unica transazione."""
        with self._lock:
            row = self._conn.execute(
                "SELECT value FROM gateway_meta WHERE key = 'last_seq'"
            ).fetchone()
            next_seq = int(row["value"]) + 1
            envelope = build_envelope_fn(next_seq)
            self._conn.execute(
                "UPDATE gateway_meta SET value = ? WHERE key = 'last_seq'",
                (str(next_seq),),
            )
            self._conn.execute(
                """
                INSERT INTO event_queue (seq, envelope_json, created_at, acked)
                VALUES (?, ?, ?, 0)
                """,
                (
                    next_seq,
                    json.dumps(envelope, separators=(",", ":")),
                    format_ts_utc(now_utc),
                ),
            )
            self._conn.commit()
            return next_seq, envelope

    def get_unacked_events(self) -> list[tuple[int, str]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT seq, envelope_json FROM event_queue WHERE acked = 0 ORDER BY seq ASC"
            ).fetchall()
        return [(row["seq"], row["envelope_json"]) for row in rows]

    def mark_acked_up_to(self, acked_up_to: int) -> int:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM event_queue WHERE seq <= ?", (acked_up_to,)
            )
            self._conn.commit()
            return cur.rowcount
