"""DMX-Ausgabe über USB: Open DMX (FTDI), DMX USB Pro, uDMX oder Simulation."""
import ctypes
import glob
import os
import select
import struct
import sys
import threading
import time

try:
    import fcntl
    import termios
except ImportError:  # pragma: no cover - nur Linux/macOS
    fcntl = termios = None

DRIVERS = ("auto", "opendmx", "pro", "udmx", "sim")
LABELS = {"opendmx": "Open DMX (FTDI)", "pro": "DMX USB Pro", "udmx": "uDMX", "sim": "Simulation"}

# Linux-ioctl-Nummern
TCGETS2, TCSETS2 = 0x802C542A, 0x402C542B
TIOCSBRK, TIOCCBRK, TIOCMBIC = 0x5427, 0x5428, 0x5417
TIOCM_DTR, TIOCM_RTS = 0x002, 0x004
BOTHER, CBAUD = 0o010000, 0o010017
TERMIOS2 = "4IB19s2I"


def pro_packet(label, data):
    return bytes((0x7E, label, len(data) & 0xFF, len(data) >> 8)) + data + b"\xe7"


def write_all(fd, data):
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view):]


class SimPort:
    kind, path, interval = "sim", "", 0.1

    def send(self, frame):
        pass

    def close(self):
        pass


class OpenDmxPort:
    """Das Kabel hat keinen eigenen Prozessor: Break und 250 kBaud kommen vom Pi."""
    kind, interval = "opendmx", 0.028

    def __init__(self, path):
        if not sys.platform.startswith("linux"):
            raise OSError("Open DMX wird nur unter Linux unterstützt")
        self.path = path
        self.fd = os.open(path, os.O_WRONLY | os.O_NOCTTY)
        try:
            buf = fcntl.ioctl(self.fd, TCGETS2, bytes(struct.calcsize(TERMIOS2)))
            _i, _o, cflag, _l, line, cc, _is, _os = struct.unpack(TERMIOS2, buf)
            cflag &= ~(CBAUD | termios.PARENB | termios.CSIZE
                       | getattr(termios, "CRTSCTS", 0o20000000000))
            cflag |= BOTHER | termios.CS8 | termios.CSTOPB | termios.CLOCAL
            fcntl.ioctl(self.fd, TCSETS2, struct.pack(TERMIOS2, 0, 0, cflag, 0, line, cc,
                                                      250000, 250000))
            # RTS schaltet bei vielen Kabeln den RS-485-Sender frei
            fcntl.ioctl(self.fd, TIOCMBIC, struct.pack("I", TIOCM_RTS))
        except OSError:
            os.close(self.fd)
            raise

    def send(self, frame):
        fcntl.ioctl(self.fd, TIOCSBRK)
        time.sleep(0.000176)
        fcntl.ioctl(self.fd, TIOCCBRK)
        time.sleep(0.000016)
        start = time.monotonic()
        write_all(self.fd, b"\x00" + frame)
        termios.tcdrain(self.fd)
        # Sicherstellen, dass alles gesendet ist, bevor der nächste Break kommt
        rest = (len(frame) + 1) * 0.000044 - (time.monotonic() - start)
        if rest > 0:
            time.sleep(rest)

    def close(self):
        os.close(self.fd)


class ProPort:
    kind, interval = "pro", 0.025

    def __init__(self, path):
        self.path = path
        self.fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        try:
            attrs = termios.tcgetattr(self.fd)
            attrs[0] = attrs[1] = attrs[3] = 0
            attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
            attrs[4] = attrs[5] = termios.B57600
            attrs[6][termios.VMIN] = 0
            attrs[6][termios.VTIME] = 0
            termios.tcsetattr(self.fd, termios.TCSANOW, attrs)
            os.set_blocking(self.fd, True)
        except (OSError, termios.error) as e:
            os.close(self.fd)
            raise OSError(str(e))

    def probe(self, timeout=0.5):
        """Fragt die Geräteparameter ab. Nur ein Pro-Interface antwortet."""
        termios.tcflush(self.fd, termios.TCIFLUSH)
        write_all(self.fd, pro_packet(3, b"\x00\x00"))
        deadline, reply = time.monotonic() + timeout, b""
        while time.monotonic() < deadline:
            if select.select([self.fd], [], [], 0.05)[0]:
                reply += os.read(self.fd, 256)
                if b"\x7e\x03" in reply:
                    return True
        return False

    def send(self, frame):
        write_all(self.fd, pro_packet(6, b"\x00" + frame))

    def close(self):
        os.close(self.fd)


class _CtrlTransfer(ctypes.Structure):
    _fields_ = [("bRequestType", ctypes.c_uint8), ("bRequest", ctypes.c_uint8),
                ("wValue", ctypes.c_uint16), ("wIndex", ctypes.c_uint16),
                ("wLength", ctypes.c_uint16), ("timeout", ctypes.c_uint32),
                ("data", ctypes.c_void_p)]


USBDEVFS_CONTROL = (3 << 30) | (ctypes.sizeof(_CtrlTransfer) << 16) | (ord("U") << 8)


class UdmxPort:
    kind, interval = "udmx", 0.03

    def __init__(self, path):
        self.path = path
        self.fd = os.open(path, os.O_RDWR)

    def send(self, frame):
        n = len(frame)
        data = (ctypes.c_uint8 * n).from_buffer_copy(frame)
        # Vendor-Request 2 = SetChannelRange, ab Kanal 0
        transfer = _CtrlTransfer(0x40, 2, n, 0, n, 500, ctypes.addressof(data))
        fcntl.ioctl(self.fd, USBDEVFS_CONTROL, transfer)

    def close(self):
        os.close(self.fd)


def _read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ""


def find_udmx(sys_root="/sys/bus/usb/devices"):
    for device in glob.glob(os.path.join(sys_root, "*")):
        if (_read(os.path.join(device, "idVendor")) == "16c0"
                and _read(os.path.join(device, "idProduct")) == "05dc"):
            bus, dev = _read(os.path.join(device, "busnum")), _read(os.path.join(device, "devnum"))
            if bus and dev:
                return "/dev/bus/usb/%03d/%03d" % (int(bus), int(dev))
    return None


def serial_candidates():
    paths = glob.glob("/dev/ttyUSB*") + glob.glob("/dev/ttyACM*") \
        + glob.glob("/dev/cu.usbserial*") + glob.glob("/dev/cu.usbmodem*")
    return sorted(paths)


def is_ftdi(path):
    device = os.path.realpath("/sys/class/tty/%s/device" % os.path.basename(path))
    for _ in range(4):
        vendor = _read(os.path.join(device, "idVendor"))
        if vendor:
            return vendor == "0403"
        device = os.path.dirname(device)
    return False


def open_port(driver="auto", path=""):
    """Öffnet das Interface oder wirft OSError."""
    if driver == "sim":
        return SimPort()
    if driver in ("auto", "udmx"):
        found = path if driver == "udmx" and path else find_udmx()
        if found:
            return UdmxPort(found)
        if driver == "udmx":
            raise OSError("Kein uDMX-Gerät gefunden")
    paths = [path] if path else serial_candidates()
    if driver == "opendmx":
        ftdi = [p for p in paths if path or is_ftdi(p)]
        if not ftdi:
            raise OSError("Kein FTDI-Kabel gefunden")
        return OpenDmxPort(ftdi[0])
    errors = []
    for candidate in paths:
        try:
            port = ProPort(candidate)
            if port.probe():
                return port
            port.close()
            if driver == "auto" and is_ftdi(candidate):
                return OpenDmxPort(candidate)
        except OSError as e:
            errors.append("%s: %s" % (candidate, e.strerror or e))
    raise OSError("; ".join(errors) or "Kein USB-DMX-Interface gefunden")


class Output(threading.Thread):
    """Sendet fortlaufend den aktuellen Frame und verbindet sich bei Bedarf neu."""

    def __init__(self, get_frame, driver="auto", path=""):
        super().__init__(daemon=True, name="dmx-output")
        self.get_frame = get_frame
        self.config = (driver, path)
        self.status = {"driver": "", "label": "Suche Interface …", "path": "",
                       "ok": False, "error": ""}
        self._changed = threading.Event()
        self._stop_event = threading.Event()

    def configure(self, driver, path):
        if (driver, path) != self.config:
            self.config = (driver, path)
            self._changed.set()

    def stop(self):
        self._stop_event.set()

    def run(self):
        port = None
        while not self._stop_event.is_set():
            if self._changed.is_set() and port:
                port.close()
                port = None
            if port is None:
                self._changed.clear()
                try:
                    port = open_port(*self.config)
                    self.status = {"driver": port.kind, "label": LABELS[port.kind],
                                   "path": port.path, "ok": port.kind != "sim", "error": ""}
                except (OSError, ValueError) as e:
                    self.status = {"driver": "", "label": "Kein Interface", "path": "",
                                   "ok": False, "error": str(e)}
                    self._changed.wait(2)
                    continue
            start = time.monotonic()
            try:
                port.send(self.get_frame())
            except Exception as e:  # abgezogenes Kabel u. ä.: neu verbinden
                self.status = {"driver": "", "label": "Verbindung verloren", "path": "",
                               "ok": False, "error": str(e)}
                try:
                    port.close()
                except OSError:
                    pass
                port = None
                self._stop_event.wait(1)
                continue
            self._stop_event.wait(max(0.001, port.interval - (time.monotonic() - start)))
        if port:
            port.close()
