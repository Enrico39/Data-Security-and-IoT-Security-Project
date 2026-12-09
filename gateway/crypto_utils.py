"""Primitive crittografiche del gateway Raspberry Pi.

Usa esclusivamente librerie standard:
- ECDSA P-256 (SECP256R1) + SHA-256 + DER/base64 + RFC 8785 per firmare eventi;
- HMAC-SHA256 con chiave K_pseud (32 byte) per pseudonimizzare l'UID del badge;
- Argon2id (19 MiB, t=2, p=1 — misurato ~2,0 s su Pi Zero W) per il PIN.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
from pathlib import Path
from typing import Any

import rfc8785
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHash, VerificationError, VerifyMismatchError
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

SIGNATURE_ALG = "ES256"

# Parametri Argon2id tarati sul Raspberry Pi Zero W (minimo OWASP: 19 MiB, t=2, p=1).
PIN_HASHER = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1)


def _write_secret_file(path: Path, content: bytes) -> None:
    """Crea un file segreto con permessi 0600 fin dall'apertura."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, content)
    finally:
        os.close(fd)


def load_or_create_signing_key(private_key_path: Path) -> ec.EllipticCurvePrivateKey:
    """Carica la chiave privata ECDSA P-256 o la genera se assente."""
    if private_key_path.exists():
        key = serialization.load_pem_private_key(private_key_path.read_bytes(), password=None)
        if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
            raise ValueError(f"{private_key_path} non contiene una chiave privata EC P-256")
        return key

    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    _write_secret_file(private_key_path, pem)
    return key


def export_public_key_pem(private_key: ec.EllipticCurvePrivateKey, public_key_path: Path) -> Path:
    """Esporta la chiave pubblica PEM (SubjectPublicKeyInfo) per il backend."""
    public_key_path.parent.mkdir(parents=True, exist_ok=True)
    pem = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    public_key_path.write_bytes(pem)
    return public_key_path


def load_or_create_pseudonym_key(key_path: Path) -> bytes:
    """Carica K_pseud (32 byte) o la genera se assente."""
    if key_path.exists():
        raw = key_path.read_bytes()
        if len(raw) != 32:
            raise ValueError(f"{key_path} deve contenere esattamente 32 byte")
        return raw
    raw = secrets.token_bytes(32)
    _write_secret_file(key_path, raw)
    return raw


def compute_subject(k_pseud: bytes, badge_uid: str) -> str:
    """Calcola subject = hex(HMAC-SHA256(K_pseud, UID_MAIUSCOLO))."""
    normalized = badge_uid.strip().upper().encode("ascii")
    return hmac.new(k_pseud, normalized, hashlib.sha256).hexdigest()


def canonical_bytes(value: Any) -> bytes:
    """Serializza in forma canonica JSON UTF-8 secondo RFC 8785."""
    return rfc8785.dumps(value)


def canonical_sha256(value: Any) -> str:
    """Calcola SHA-256 esadecimale della forma canonica RFC 8785."""
    return hashlib.sha256(canonical_bytes(value)).hexdigest()


def sign_event(event: dict[str, Any], private_key: ec.EllipticCurvePrivateKey, kid: str) -> dict[str, Any]:
    """Firma l'oggetto `event` con ECDSA P-256 deterministico (RFC 6979) su RFC 8785."""
    der_sig = private_key.sign(
        canonical_bytes(event),
        ec.ECDSA(hashes.SHA256(), deterministic_signing=True),
    )
    return {
        "event": event,
        "sig": {
            "alg": SIGNATURE_ALG,
            "kid": kid,
            "value": base64.b64encode(der_sig).decode("ascii"),
        },
    }


def load_public_key_pem(public_key_path: Path) -> ec.EllipticCurvePublicKey:
    """Carica una chiave pubblica ECDSA P-256 (SubjectPublicKeyInfo PEM)."""
    key = serialization.load_pem_public_key(public_key_path.read_bytes())
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        raise ValueError(f"{public_key_path} non contiene una chiave pubblica EC P-256")
    return key


def verify_policy_envelope(
    envelope: dict[str, Any],
    public_key: ec.EllipticCurvePublicKey,
) -> bool:
    """Verifica la firma ES256 su `envelope['policy']` in forma canonica RFC 8785."""
    if not isinstance(envelope, dict):
        return False
    policy = envelope.get("policy")
    sig = envelope.get("sig")
    if not isinstance(policy, dict) or not isinstance(sig, dict):
        return False
    if sig.get("alg") != SIGNATURE_ALG:
        return False
    val = sig.get("value")
    if not isinstance(val, str) or not val:
        return False
    try:
        der_sig = base64.b64decode(val, validate=True)
        public_key.verify(der_sig, canonical_bytes(policy), ec.ECDSA(hashes.SHA256()))
        return True
    except (ValueError, InvalidSignature):
        return False


def hash_pin(pin: str) -> str:
    """Deriva il verificatore Argon2id con salt casuale per il PIN."""
    return PIN_HASHER.hash(pin)


def verify_pin(pin_hash: str, pin: str) -> bool:
    """Verifica il PIN contro il verificatore Argon2id."""
    try:
        return PIN_HASHER.verify(pin_hash, pin)
    except (VerifyMismatchError, VerificationError, InvalidHash):
        return False
