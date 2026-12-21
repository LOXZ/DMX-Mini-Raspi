#!/bin/sh
# Richtet den DMX-Controller auf Raspberry Pi OS als Dienst ein, der beim Booten startet.
# Aufruf im Projektordner:  sh install.sh        (anderer Port: PORT=80 sh install.sh)
set -eu
DIR=$(cd "$(dirname "$0")" && pwd)
PORT=${PORT:-8080}
if [ "$(id -u)" -ne 0 ]; then
    exec sudo PORT="$PORT" sh "$DIR/install.sh"
fi
USER_NAME=${SUDO_USER:-root}

# Zugriff auf das USB-DMX-Interface ohne Root-Rechte
cat > /etc/udev/rules.d/99-dmx.rules <<'EOF'
SUBSYSTEM=="usb", ATTR{idVendor}=="16c0", ATTR{idProduct}=="05dc", MODE="0660", GROUP="plugdev"
SUBSYSTEM=="tty", ATTRS{idVendor}=="0403", MODE="0660", GROUP="dialout"
EOF
usermod -aG dialout,plugdev "$USER_NAME"
udevadm control --reload-rules
udevadm trigger

cat > /etc/systemd/system/dmx-controller.service <<EOF
[Unit]
Description=DMX-Controller
After=network.target

[Service]
User=$USER_NAME
SupplementaryGroups=dialout plugdev
WorkingDirectory=$DIR
ExecStart=/usr/bin/python3 "$DIR/run.py" --port $PORT
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable dmx-controller
systemctl restart dmx-controller

echo "Fertig. Im Browser öffnen: http://$(hostname).local:$PORT"
