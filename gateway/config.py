"""Caricamento della configurazione del gateway da .env / ambiente."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


def _load_dotenv(env_path: Path) -> None:
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class GatewayConfig:
    gateway_id: str
    terminal_id: str
    kid: str
    serial_port: str
    serial_baud: int
    timezone: str
    secrets_dir: Path
    data_dir: Path
    led_enabled: bool
    led_red_pin: int
    led_green_pin: int
    unlock_seconds: float
    mqtt_enabled: bool
    mqtt_host: str
    mqtt_port: int
    mqtt_username: str
    mqtt_password: str
    mqtt_tls_enabled: bool = False
    mqtt_ca_cert: Path | None = None
    mqtt_client_cert: Path | None = None
    mqtt_client_key: Path | None = None
    policy_public_key: Path | None = None


def load_config(env_file: Path | None = None) -> GatewayConfig:
    _load_dotenv(env_file or (BASE_DIR / ".env"))

    gateway_id = os.environ.get("GATEWAY_ID", "gw-01").strip()
    terminal_id = os.environ.get("TERMINAL_ID", "term-01").strip()
    kid = os.environ.get("KEY_ID", f"{gateway_id}-k1").strip()

    secrets_dir = Path(os.environ.get("SECRETS_DIR", "secrets"))
    if not secrets_dir.is_absolute():
        secrets_dir = BASE_DIR / secrets_dir

    data_dir = Path(os.environ.get("DATA_DIR", "data"))
    if not data_dir.is_absolute():
        data_dir = BASE_DIR / data_dir

    mqtt_enabled = _parse_bool(os.environ.get("MQTT_ENABLED"), default=False)
    mqtt_host = os.environ.get("MQTT_HOST", "127.0.0.1").strip()
    mqtt_port = int(os.environ.get("MQTT_PORT", "1884"))
    mqtt_username = os.environ.get("MQTT_USERNAME", "").strip()
    mqtt_password = os.environ.get("MQTT_PASSWORD", "").strip()
    mqtt_tls_enabled = _parse_bool(os.environ.get("MQTT_TLS_ENABLED"), default=False)

    def _opt_path(var_name: str) -> Path | None:
        raw = os.environ.get(var_name, "").strip()
        if not raw:
            return None
        p = Path(raw)
        return p if p.is_absolute() else BASE_DIR / p

    mqtt_ca_cert = _opt_path("MQTT_CA_CERT")
    mqtt_client_cert = _opt_path("MQTT_CLIENT_CERT")
    mqtt_client_key = _opt_path("MQTT_CLIENT_KEY")
    policy_public_key = _opt_path("POLICY_PUBLIC_KEY")

    if mqtt_enabled and mqtt_tls_enabled:
        if not (mqtt_ca_cert and mqtt_client_cert and mqtt_client_key):
            raise ValueError(
                "MQTT_TLS_ENABLED=true richiede MQTT_CA_CERT, MQTT_CLIENT_CERT e MQTT_CLIENT_KEY in .env"
            )
    elif mqtt_enabled and (not mqtt_username or not mqtt_password or mqtt_password == "CHANGE_ME"):
        raise ValueError(
            "MQTT_ENABLED=true ma mancano MQTT_USERNAME o MQTT_PASSWORD validi in .env"
        )

    return GatewayConfig(
        gateway_id=gateway_id,
        terminal_id=terminal_id,
        kid=kid,
        serial_port=os.environ.get("SERIAL_PORT", "/dev/ttyACM0").strip(),
        serial_baud=int(os.environ.get("SERIAL_BAUD", "9600")),
        timezone=os.environ.get("TIMEZONE", "Europe/Rome").strip(),
        secrets_dir=secrets_dir,
        data_dir=data_dir,
        led_enabled=_parse_bool(os.environ.get("LED_ENABLED"), default=False),
        led_red_pin=int(os.environ.get("LED_RED_PIN", "17")),
        led_green_pin=int(os.environ.get("LED_GREEN_PIN", "27")),
        unlock_seconds=float(os.environ.get("UNLOCK_SECONDS", "5")),
        mqtt_enabled=mqtt_enabled,
        mqtt_host=mqtt_host,
        mqtt_port=mqtt_port,
        mqtt_username=mqtt_username,
        mqtt_password=mqtt_password,
        mqtt_tls_enabled=mqtt_tls_enabled,
        mqtt_ca_cert=mqtt_ca_cert,
        mqtt_client_cert=mqtt_client_cert,
        mqtt_client_key=mqtt_client_key,
        policy_public_key=policy_public_key,
    )
