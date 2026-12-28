# DMX-Controller für den Raspberry Pi

Steuert PARs, LED-Bars, Moving Heads und einen Hazer über ein USB-DMX-Kabel. Bedienung im Browser.
Läuft mit Python 3.9 oder neuer, ohne zusätzliche Pakete. Funktionsumfang: [SPEZIFIKATION.md](SPEZIFIKATION.md).

## Installation

1. Pi vorbereiten: mit dem Raspberry Pi Imager „Raspberry Pi OS Lite“ auf die SD-Karte schreiben.
   In den Einstellungen des Imagers eintragen: Gerätename (hier `dmx`), Benutzer mit Passwort, WLAN
   und Zeitzone; SSH einschalten. Karte in den Pi, Strom an, ein paar Minuten warten.

2. Vom Rechner aus auf dem Pi anmelden (`benutzer` und `dmx` durch die Werte aus Schritt 1
   ersetzen):

   ```bash
   ssh benutzer@dmx.local
   ```

3. Auf dem Pi das Programm von GitHub holen und installieren. Das Skript legt den Dienst
   `dmx-controller` und die USB-Rechte an und fragt dafür ggf. nach dem Passwort:

   ```bash
   sudo apt install -y git
   ```

   ```bash
   git clone https://github.com/LOXZ/DMX-Mini-Raspi.git ~/dmx
   ```

   ```bash
   sh ~/dmx/install.sh
   ```

4. USB-DMX-Kabel einstecken und im Browser `http://dmx.local:8080` öffnen (Handy, Tablet oder PC im
   selben Netz). Ab jetzt startet der Controller bei jedem Einschalten des Pi von selbst.

Der Pi startet mit den 15 Geräten aus der Tabelle unten und ein paar Beispielen. Wer am Rechner
schon etwas eingerichtet hat (Stimmungen, Abläufe, Raum), kann das einmal hinüberkopieren. Am
Rechner im Ordner `DMX Controller`:

```bash
scp data/show.json benutzer@dmx.local:dmx/data/
```

```bash
ssh -t benutzer@dmx.local sudo systemctl restart dmx-controller
```

Das ersetzt die Einstellungen auf dem Pi.

Wird `dmx.local` nicht gefunden (manche Android-Geräte), die IP-Adresse nehmen: `hostname -I` auf
dem Pi zeigt sie, also z. B. `http://192.168.1.50:8080`.

Für die Zeitschaltuhr muss die Zeitzone stimmen:

```bash
sudo timedatectl set-timezone Europe/Berlin
```

### Aktualisieren

Änderungen am Programm zuerst am Rechner auf GitHub hochladen (`git push`). Dann holt der Pi den
neuen Stand und startet neu (vom Rechner aus):

```bash
ssh -t benutzer@dmx.local "git -C ~/dmx pull && sudo systemctl restart dmx-controller"
```

Die Einstellungen im Ordner `data/` auf dem Pi bleiben dabei, wie sie sind. Danach die Seite im
Browser neu laden.

## Geräte verkabeln und einstellen

Pi → USB-DMX-Kabel → Gerät 1 → Gerät 2 → … und am letzten Gerät ein DMX-Abschlusswiderstand.

![Verkabelung: Handy per WLAN zum Pi, Pi per USB zum DMX-Kabel, dann alle Geräte hintereinander bis zum Abschlusswiderstand](docs/bilder/verkabelung.svg)

An jedem Gerät Modus und Startadresse so einstellen wie in der Weboberfläche unter **Einrichten**:

| Gerät | Modus am Gerät | Startadressen | Einstellen |
|---|---|---|---|
| PAR 1–8 (ROOT PAR 6) | 9 Kanäle | 1, 11, 21, 31, 41, 51, 61, 71 | MODE → „DMX address“ bzw. „DMX Mode“, mit ENTER bestätigen |
| Bar 1–4 (BARbara 16) | `24Ch` | 101, 131, 161, 191 | [MODE] bis `dxxx`; [SETUP] wählt den Modus |
| MH 1–2 (SonicPulse 1208) | `19-CH` | 251, 271 | Menü DMX → `Address` bzw. `Channels` |
| Hazer (AFH-600) | – (1 Kanal) | 301 | [FUNC] bis `Addr` |

Empfehlung für die Moving Heads: im Gerätemenü `Settings → Dmx Fail` auf `Hold` oder `Off` stellen.

Unter **Einrichten** steht für jedes Gerät, welche Adresse und welcher Modus am Gerät eingestellt
sein müssen. **Finden** lässt das Gerät 5 Sekunden weiß blinken, so sieht man, ob es passt:

![Einrichten: Liste der Geräte mit Adresse, Modus und den Knöpfen Finden und Ändern](docs/bilder/08-einrichten.jpg)

## Bedienung

Die Oberfläche hat fünf Bereiche, auf dem Handy als Leiste am unteren Rand. Das **?** oben rechts
blendet die Kurzanleitung wieder ein.

**Licht** – hier passiert fast alles. Beim ersten Öffnen steht oben eine Kurzanleitung, darunter
die Stimmungen und rechts das Bedienfeld für die gewählte Gruppe:

![Seite Licht: oben die Kurzanleitung, links Stimmungen und Gruppen, rechts Helligkeit und Farben](docs/bilder/01-licht.jpg)

1. **Stimmungen** antippen: Das Licht blendet hinüber. Eine Stimmung merkt sich Farben,
   Helligkeit, Positionen und laufende Farbeffekte und Bewegungen. „Jetzige Stimmung speichern“
   legt eine neue Kachel an, „Bearbeiten“ benennt um, überschreibt oder löscht.
2. **Was möchtest du einstellen?** Eine Gruppe wählen: Alle Lichter, PARs, LED-Bars,
   Moving Heads oder Nebel. Unter „Nur einzelne Geräte einstellen“ geht es auch für einzelne Geräte.
3. Für die gewählte Gruppe:
   - **Helligkeit** mit Regler oder Aus/25 %/50 %/Voll.
   - **Farbe** antippen. Weiß, Amber und UV gibt es auch einzeln. Bei den Moving Heads (Modus
     19 Kanäle) wählt **Bereich** über den Farben, ob die Farbe auf den ganzen Kopf, nur auf den
     inneren Kegel (LED 1) oder nur auf den äußeren Ring (LED 2) geht. So bekommen innen und außen
     verschiedene Farben und mit dem Regler darunter auch eine eigene Helligkeit. Mit **Schwarz**
     bleibt ein Bereich dunkel, zum Beispiel leuchtet dann nur der innere Kegel. Alles das lässt
     sich als Stimmung speichern.
   - **Farbeffekt**: Regenbogen, Farbverlauf, Lauflicht oder Pulsieren, dazu Tempo, Verteilung
     (alle gleich oder als Welle) und die Farben im Effekt. „Aus“ hält die Farben an. Daneben
     stehen die eigenen Farbeffekte aus dem Baukasten (siehe unten).
   - **Bewegung** (Moving Heads): Kreis, Acht, Schwenken, Nicken oder eigene Wegpunkte, mit Tempo,
     Breite, Höhe, Versatz und „Gegenläufig“. **Position** richtet die Köpfe aus.
   - **Profi: einzelne DMX-Kanäle** für alles, was es nur am Gerät gibt (Strobe, Makros).
4. **Gedrückt halten**: Hell, Strobe, Dunkel und Nebel wirken nur, solange man den Knopf hält.

So sieht es aus, wenn die Gruppe PARs gewählt ist und ein Lauflicht läuft. Die Kachel jeder
Gruppe zeigt als Streifen, was ihre Geräte gerade leuchten:

![PARs mit Lauflicht: Regler für Tempo und Verteilung, Auswahl der Farben im Effekt, darunter die Knöpfe zum Gedrückthalten](docs/bilder/02-gruppe.jpg)

Auf dem Handy liegen die Bereiche als Leiste am unteren Rand:

<img src="docs/bilder/03-handy.jpg" alt="Seite Licht auf dem Handy mit Stimmungen und der Leiste am unteren Rand" width="320">

**Eigene Farbeffekte** baust du unter **Licht → Farbeffekt → Eigener …**:

- **Vorlage** wählen, zum Beispiel Lauflicht, Hin und her, Mit Schweif, Zwei Farben, Blinken oder
  Farbwelle. Die Vorlage passt sich an die Zahl der gewählten Lichter an.
- Die **Vorschau** zeigt bewegt, wie der Effekt über deine Lichter läuft. LED-Bars zählen dabei je
  Segment als eigenes Licht.
- **Richtung** (vorwärts, rückwärts, hin und her) und **Verteilung** (100 % = einmal über alle
  Lichter, „alle gleich“ = überall dasselbe) gelten für den ganzen Effekt.
- Die **Zeitleiste** zeigt die Schritte, die Breite eines Abschnitts ist seine Dauer. Einen
  Abschnitt antippen, dann Farbe, Dauer und den Übergang zum nächsten Schritt wählen (hart
  umschalten oder weich überblenden). Die Farbe „Aus“ macht dunkel, so entstehen Lauflichter und
  Blitze.

Der fertige Effekt bekommt eine eigene Kachel neben Regenbogen und Co. Tempo, Verteilung und
Richtung lassen sich dort auch während er läuft ändern, „Effekt bearbeiten“ ändert oder löscht ihn.
Als Beispiele sind „Feuer“ und „Blitze“ dabei. Eine Stimmung merkt sich den Effekt so, wie er beim
Speichern war; spätere Änderungen am Effekt ändern gespeicherte Stimmungen nicht. Die Richtung
gibt es auch für die fertigen Effekte.

**Raum** zeigt alles in 3D: Wände, Geräte, Lichtkegel und Lichtflecken, so wie der Controller
gerade ausgibt, also auch laufende Effekte, Abläufe und Bewegungen. Nebel macht die Lichtkegel
sichtbarer. Ziehen dreht die Ansicht, Mausrad oder zwei Finger zoomen; „Von oben“ und „Schräg“
springen zu fertigen Ansichten.

![Raum im Modus Steuern: Moving Heads fahren einen Kreis, PARs leuchten magenta, der Nebel macht die Lichtkegel sichtbar](docs/bilder/04-raum.jpg)

- **Steuern**: Lichter im Bild antippen wählt sie aus, daneben (auf dem Handy darunter) erscheint
  dasselbe Bedienfeld wie unter „Licht“. Für Moving Heads gibt es zusätzlich:
  - **Zielen**: einschalten, dann auf Boden, Wand oder Decke tippen – die Köpfe leuchten genau dorthin.
  - **Punkte setzen**: nacheinander Stellen im Raum antippen. „Bewegung starten“ fährt sie in
    Schleife ab, „Als Programm speichern“ legt daraus ein Bewegungsprogramm unter „Abläufe“ an.
- **Aufbauen**: Geräte antippen und ziehen. Genaue Werte für Platz, Höhe, Richtung, Neigung,
  Lichtkegel und Montage (Moving Head stehend oder hängend) sowie die Raumgröße gibt es als Regler.
  Geräte ohne eigenen Platz stehen zuerst an einem Vorschlag: PARs vorne oben, Bars hinten am
  Boden, Moving Heads auf der Bühne.

![Raum im Modus Aufbauen: alle Geräte mit Namen im Bild, rechts Auswahl der Geräte und Raumgröße](docs/bilder/05-aufbauen.jpg)

Damit das Zielen stimmt, Richtung und Montage der Moving Heads so einstellen, wie sie wirklich
stehen, und unter **Einrichten** „Pan/Tilt umkehren“ passend setzen. Die 3D-Ansicht braucht einen
Browser mit WebGL (alle aktuellen Handys und PCs).

**Abläufe** zeigen Stimmungen nacheinander in Schleife („zeigen 20 s, überblenden 8 s“).
Enthält eine Stimmung einen Effekt, läuft er in ihrem Schritt mit. Eigene Effekt- und
Bewegungsprogramme mit fester Geräteauswahl gibt es unter „Für Fortgeschrittene“.

![Ablauf bearbeiten: drei Stimmungen mit Zeiten zum Zeigen und Überblenden, Knöpfe Speichern und Speichern und Start](docs/bilder/06-ablauf.jpg)

**Zeitplan**: Stimmung, Ablauf oder „Alles aus“ zu festen Uhrzeiten, mit Schalter je Eintrag.

![Neuer Zeitpunkt: Uhrzeit, Wochentage, was passiert und welche Stimmung](docs/bilder/07-zeitplan.jpg)

**Einrichten**: Geräte mit Adresse und Modus, **Finden** lässt ein Gerät 5 Sekunden weiß blinken.
**Neues Rig …** fängt mit einem anderen Aufbau neu an: Für jeden Gerätetyp Anzahl und Modus wählen,
die Adressen werden der Reihe nach vergeben (auf Wunsch auf glatten Zehnern: 1, 11, 21 …). Die
Vorschau zeigt, welche Adressen herauskommen und ob alles in die 512 DMX-Kanäle passt. Gruppen und
Beispiel-Stimmungen entstehen neu, Anschluss-Einstellungen und eigene Farbeffekte bleiben. Die
bisherige Konfiguration wird vorher im Ordner `data/` als `show.json.vorher-…` gesichert; zum
Zurückholen den Controller stoppen und die Datei wieder in `show.json` umbenennen. Fehlt ein
Gerätetyp, ihn zuerst unter „Geräteprofile“ anlegen oder importieren.
Dazu Gruppen, USB-DMX-Anschluss, Nebel-Abschaltung, Wiederherstellen nach Neustart und Geräteprofile.

Oben immer sichtbar: **Gesamt** dimmt alles Licht, **Dunkel** schaltet dunkel (Abläufe laufen weiter),
**Alles aus** stoppt Abläufe, Effekte, Licht und Nebel.

Nebel: Dauerausstoß, Nebelstoß oder Intervall. Nach 3 Stunden schaltet er sich selbst ab.

Es gilt immer: Was man zuletzt einstellt, gewinnt. Eine feste Farbe beendet den Farbeffekt auf diesen
Geräten, eine andere Helligkeit nicht.

### Neue Geräte

- QLC+ Gerätedateien (`.qxf`): im Ordner `resources/fixtures` des QLC+-Projekts.
- Open Fixture Library: auf open-fixture-library.org beim Gerät als „Open Fixture Library JSON“ laden.
- Selbst anlegen: **Einrichten → Geräteprofile → Neues Profil**, Kanäle aus dem Handbuch abtippen.

Nach einem Import lohnt ein Test über **Licht → Profi: einzelne DMX-Kanäle**: Exoten (Farbräder,
umschaltende Kanäle) landen als „Sonstiges“ und lassen sich nur dort bedienen.

## Sicherung

Alle eigenen Einstellungen liegen im Ordner `data/`. Er wird nicht auf GitHub hochgeladen. Zum
Sichern diesen Ordner kopieren, z. B. vom Pi auf den Rechner:

```bash
scp -r benutzer@dmx.local:dmx/data dmx-sicherung
```

## Wenn etwas nicht geht

Oben in der Oberfläche steht, welches Interface erkannt wurde.

| Problem | Prüfen |
|---|---|
| „Kein Interface“ | Steckt das Kabel? `lsusb` zeigt `0403:6001` (FTDI) oder `16c0:05dc` (uDMX) |
| Interface erkannt, Geräte reagieren nicht | Adresse und Modus am Gerät; mit **Einrichten → Finden** prüfen; unter **Einrichten → Anschluss** den Typ fest wählen |
| Flackern | Abschlusswiderstand, echtes DMX-Kabel (kein Mikrofonkabel) |
| Seite nicht erreichbar | `sudo systemctl status dmx-controller` |

Protokoll ansehen:

```bash
journalctl -u dmx-controller -f
```

Die Oberfläche hat kein Passwort. Jeder im selben Netz kann die Geräte steuern; den Port nicht im
Router nach außen freigeben.

## Ohne Hardware ausprobieren und testen

```bash
python3 run.py --driver sim
```

```bash
python3 -m unittest discover -s tests
```

## Aufbau

| Pfad | Inhalt |
|---|---|
| `dmx/engine.py` | Überblendungen, Effekte, Bewegungen, Hazer, Zeitplan |
| `dmx/output.py` | Treiber für Open DMX, DMX USB Pro, uDMX |
| `dmx/importers.py` | Import von QLC+ und Open Fixture Library |
| `dmx/server.py` | Webserver und API |
| `fixtures/` | fest hinterlegte Geräteprofile |
| `web/` | Weboberfläche, `web/stage3d.js` ist die 3D-Ansicht |
| `docs/bilder/` | Bilder für diese Anleitung |

## Lizenz

Dieses Projekt steht unter der GNU General Public License, Version 3 (GPLv3). Den vollständigen Text findest du in [`LICENSE`](LICENSE).
