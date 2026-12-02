"""Controllo LED rosso/verde del varco simulato su GPIO (o simulato a log)."""

from __future__ import annotations

import logging
import threading
from typing import Callable

log = logging.getLogger("gateway.led")


class LedController:
    """Gestisce il LED del varco: rosso a riposo, verde per 5 secondi su accesso consentito."""

    def __init__(
        self,
        enabled: bool = False,
        red_pin: int = 17,
        green_pin: int = 27,
        unlock_seconds: float = 5.0,
    ) -> None:
        self._unlock_seconds = unlock_seconds
        self._timer: threading.Timer | None = None
        self._lock = threading.Lock()
        self._red = None
        self._green = None

        if enabled:
            try:
                from gpiozero import LED  # type: ignore

                self._red = LED(red_pin)
                self._green = LED(green_pin)
                log.info("LED GPIO attivo (rosso=GPIO%d, verde=GPIO%d)", red_pin, green_pin)
            except Exception as exc:
                log.warning("GPIO non disponibile (%s): uso modalità LED simulata a log", exc)

        self.set_locked()

    def set_locked(self) -> None:
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            if self._red and self._green:
                self._green.off()
                self._red.on()
            else:
                log.info("[LED] ROSSO (varco bloccato)")

    def grant_window(self, on_ended: Callable[[], None] | None = None) -> None:
        """Accende il verde per `unlock_seconds`, poi torna a rosso e invoca `on_ended`."""
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
            if self._red and self._green:
                self._red.off()
                self._green.on()
            else:
                log.info("[LED] VERDE (finestra autorizzata di %.1f s)", self._unlock_seconds)

            def _finish() -> None:
                self.set_locked()
                if on_ended is not None:
                    try:
                        on_ended()
                    except Exception:
                        log.exception("Errore callback fine finestra sblocco")

            self._timer = threading.Timer(self._unlock_seconds, _finish)
            self._timer.daemon = True
            self._timer.start()

    def close(self) -> None:
        self.set_locked()
        if self._red:
            self._red.close()
        if self._green:
            self._green.close()
