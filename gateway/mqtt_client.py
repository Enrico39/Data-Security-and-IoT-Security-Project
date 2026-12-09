"""Client MQTT del gateway: invio QoS 1, coda offline e gestione acked_up_to."""

from __future__ import annotations

import json
import logging
import ssl
import threading
from pathlib import Path
from typing import Any, Callable

from db import GatewayStore

log = logging.getLogger("gateway.mqtt")


class MqttSync:
    """Sincronizza la coda SQLite degli eventi firmati verso Mosquitto."""

    def __init__(
        self,
        store: GatewayStore,
        gateway_id: str,
        host: str,
        port: int,
        username: str,
        password: str,
        enabled: bool = True,
        tls_enabled: bool = False,
        ca_cert: Path | None = None,
        client_cert: Path | None = None,
        client_key: Path | None = None,
        on_policy_message: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self._store = store
        self._gateway_id = gateway_id
        self._enabled = enabled
        self._connected = False
        self._flush_lock = threading.Lock()
        self._events_topic = f"ac/v1/{gateway_id}/events"
        self._ack_topic = f"ac/v1/{gateway_id}/ack"
        self._policy_topic = f"ac/v1/{gateway_id}/policy"
        self._on_policy_message = on_policy_message
        self._client = None

        if not enabled:
            log.info("MQTT disabilitato: il gateway opera in modalità offline locale")
            return

        import paho.mqtt.client as mqtt  # type: ignore

        client = mqtt.Client(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id=gateway_id,
            protocol=mqtt.MQTTv5,
        )
        if tls_enabled:
            if not (ca_cert and client_cert and client_key):
                raise ValueError("mTLS richiede ca_cert, client_cert e client_key")
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            ctx.minimum_version = ssl.TLSVersion.TLSv1_3
            ctx.verify_mode = ssl.CERT_REQUIRED
            ctx.check_hostname = True
            ctx.load_verify_locations(cafile=str(ca_cert))
            ctx.load_cert_chain(certfile=str(client_cert), keyfile=str(client_key))
            client.tls_set_context(ctx)
            log.info("MQTT configurato con TLS 1.3 + mTLS (client cert=%s)", client_cert.name)
        elif username and password:
            client.username_pw_set(username, password)
        client.on_connect = self._on_connect
        client.on_disconnect = self._on_disconnect
        client.on_message = self._on_message
        client.reconnect_delay_set(min_delay=2, max_delay=30)
        self._client = client
        self._host = host
        self._port = port

    @property
    def is_online(self) -> bool:
        return self._enabled and self._connected

    def start(self) -> None:
        if not self._enabled or self._client is None:
            return
        try:
            self._client.connect_async(self._host, self._port, keepalive=30)
            self._client.loop_start()
        except Exception as exc:
            log.warning("Connessione MQTT iniziale non riuscita (%s): continuo offline", exc)

    def stop(self) -> None:
        if self._client is not None:
            self._client.loop_stop()
            self._client.disconnect()

    def _on_connect(self, client, userdata, flags, reason_code, properties) -> None:
        if reason_code == 0:
            self._connected = True
            log.info("Connesso al broker MQTT %s:%d", self._host, self._port)
            client.subscribe(self._ack_topic, qos=1)
            if self._on_policy_message is not None:
                client.subscribe(self._policy_topic, qos=1)
                log.info("Iscritto al topic policy %s", self._policy_topic)
            self.flush_queue()
        else:
            self._connected = False
            log.warning("Connessione MQTT rifiutata: %s", reason_code)

    def _on_disconnect(self, client, userdata, disconnect_flags, reason_code, properties) -> None:
        self._connected = False
        log.warning("Disconnesso dal broker MQTT (%s): eventi in coda locale", reason_code)

    def _on_message(self, client, userdata, msg) -> None:
        if msg.topic == self._ack_topic:
            try:
                payload = json.loads(msg.payload.decode("utf-8"))
                acked_up_to = payload.get("acked_up_to")
                if isinstance(acked_up_to, int) and acked_up_to >= 0:
                    removed = self._store.mark_acked_up_to(acked_up_to)
                    log.info("Conferma backend acked_up_to=%d (rimossi %d dalla coda)", acked_up_to, removed)
            except Exception as exc:
                log.warning("Messaggio ack malformato: %s", exc)
            return

        if msg.topic == self._policy_topic and self._on_policy_message is not None:
            try:
                envelope = json.loads(msg.payload.decode("utf-8"))
                self._on_policy_message(envelope)
            except Exception as exc:
                log.warning("Messaggio policy malformato: %s", exc)

    def flush_queue(self) -> None:
        """Pubblica in ordine di seq tutti gli eventi ancora in coda."""
        if not self.is_online or self._client is None:
            return
        with self._flush_lock:
            pending = self._store.get_unacked_events()
            for seq, envelope_json in pending:
                if not self.is_online:
                    break
                info = self._client.publish(self._events_topic, envelope_json, qos=1, retain=False)
                if info.rc != 0:
                    log.warning("Invio evento seq=%d rimandato (rc=%s)", seq, info.rc)
                    break
                log.info("Pubblicato evento seq=%d su %s", seq, self._events_topic)
