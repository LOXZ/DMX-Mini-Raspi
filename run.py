#!/usr/bin/env python3
"""Startet den DMX-Controller: python3 run.py"""
import argparse
import errno
import signal
import socket
import sys
from pathlib import Path

from dmx.output import DRIVERS
from dmx.server import App, make_server


def main():
    parser = argparse.ArgumentParser(description="Einfacher DMX-Controller")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--data", default=str(Path(__file__).resolve().parent / "data"),
                        help="Ordner für Konfiguration und eigene Geräte")
    parser.add_argument("--driver", choices=DRIVERS, help="Interface-Typ statt Einstellung")
    parser.add_argument("--device", help="Gerätedatei, z. B. /dev/ttyUSB0")
    args = parser.parse_args()

    app = App(args.data, args.driver, args.device)
    try:
        server = make_server(app, args.host, args.port)
    except OSError as error:
        if error.errno != errno.EADDRINUSE:
            raise
        sys.exit("Port %d ist schon belegt. Meist läuft der Controller schon in einem anderen "
                 "Terminal-Fenster: dort mit Strg+C beenden und hier neu starten. "
                 "Oder einen anderen Port wählen, z. B. --port 8081." % args.port)

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    app.start()
    print("DMX-Controller läuft auf http://%s.local:%d" % (
        socket.gethostname().split(".")[0], args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        app.shutdown()


if __name__ == "__main__":
    main()
