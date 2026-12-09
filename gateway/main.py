"""Avvio del servizio locale sul Raspberry Pi Zero W."""

from __future__ import annotations

import logging
import signal
import sys
import time

import serial

from config import load_config
from controller import GatewayController
from crypto_utils import (
    export_public_key_pem,
    load_or_create_pseudonym_key,
    load_or_create_signing_key,
    load_public_key_pem,
)
from db import GatewayStore
from led import LedController
from mqtt_client import MqttSync

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
log = logging.getLogger("gateway.main")


def main() -> int:
    cfg = load_config()
    signing_key = load_or_create_signing_key(cfg.secrets_dir / "gateway.key")
    k_pseud = load_or_create_pseudonym_key(cfg.secrets_dir / "k_pseud.bin")
    pub_path = export_public_key_pem(signing_key, cfg.data_dir / "public_key.pem")
    log.info("Chiave pubblica esportata in %s (kid=%s)", pub_path, cfg.kid)

    store = GatewayStore(cfg.data_dir / "gateway.db")
    led = LedController(
        enabled=cfg.led_enabled,
        red_pin=cfg.led_red_pin,
        green_pin=cfg.led_green_pin,
        unlock_seconds=cfg.unlock_seconds,
    )
    policy_pub_key = None
    if cfg.policy_public_key is not None:
        policy_pub_key = load_public_key_pem(cfg.policy_public_key)
        log.info("Chiave pubblica policy caricata da %s", cfg.policy_public_key)

    controller: GatewayController

    def _on_policy(envelope: dict) -> None:
        if policy_pub_key is not None:
            controller.apply_remote_policy(envelope, policy_pub_key)

    mqtt_sync = MqttSync(
        store=store,
        gateway_id=cfg.gateway_id,
        host=cfg.mqtt_host,
        port=cfg.mqtt_port,
        username=cfg.mqtt_username,
        password=cfg.mqtt_password,
        enabled=cfg.mqtt_enabled,
        tls_enabled=cfg.mqtt_tls_enabled,
        ca_cert=cfg.mqtt_ca_cert,
        client_cert=cfg.mqtt_client_cert,
        client_key=cfg.mqtt_client_key,
        on_policy_message=_on_policy if policy_pub_key is not None else None,
    )

    def _on_granted(subject: str) -> None:
        led.grant_window(on_ended=lambda: controller.emit_unlock_ended(subject))

    controller = GatewayController(
        store=store,
        signing_key=signing_key,
        k_pseud=k_pseud,
        gateway_id=cfg.gateway_id,
        terminal_id=cfg.terminal_id,
        kid=cfg.kid,
        tz_name=cfg.timezone,
        is_online_fn=lambda: mqtt_sync.is_online,
        on_event_queued=mqtt_sync.flush_queue,
        on_access_granted=_on_granted,
    )

    running = True

    def _handle_stop(_signum, _frame) -> None:
        nonlocal running
        running = False

    signal.signal(signal.SIGINT, _handle_stop)
    signal.signal(signal.SIGTERM, _handle_stop)

    mqtt_sync.start()
    controller.emit_system_event("GATEWAY_STARTED")

    ser: serial.Serial | None = None
    rx_buf = bytearray()
    try:
        while running:
            if ser is None:
                try:
                    ser = serial.Serial(cfg.serial_port, cfg.serial_baud, timeout=0.5)
                    rx_buf.clear()
                    log.info("Seriale aperta su %s (%d baud)", cfg.serial_port, cfg.serial_baud)
                except serial.SerialException as exc:
                    log.warning("In attesa della seriale %s (%s)...", cfg.serial_port, exc)
                    time.sleep(2.0)
                    continue

            try:
                raw = ser.readline()
            except serial.SerialException as exc:
                log.warning("Connessione seriale persa (%s): riconnessione...", exc)
                try:
                    ser.close()
                except Exception:
                    pass
                ser = None
                rx_buf.clear()
                time.sleep(1.0)
                continue

            if not raw:
                continue
            rx_buf.extend(raw)
            if not rx_buf.endswith(b"\n"):
                # Riga ancora parziale (timeout di lettura a metà trasmissione): attende il '\n'.
                if len(rx_buf) > 128:
                    rx_buf.clear()
                continue
            line = rx_buf.decode("ascii", errors="ignore").strip()
            rx_buf.clear()
            if not line:
                continue

            # Non loggare mai PIN o UID in chiaro!
            cmd_name = line.split(" ", 1)[0]
            log.debug("UNO -> PI: %s", cmd_name)

            reply = controller.handle_line(line)
            if reply is not None:
                ser.write((reply + "\n").encode("ascii"))
                log.info("PI -> UNO: %s", reply)
    finally:
        if ser is not None:
            ser.close()
        mqtt_sync.stop()
        led.close()
        store.close()
        log.info("Gateway arrestato in modo pulito.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
