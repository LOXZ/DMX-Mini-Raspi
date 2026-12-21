# DMX-Controller – Spezifikation

Stand: 21.12.2026, aus der Abstimmung mit dem Auftraggeber.

## Rahmen

- Läuft auf einem Raspberry Pi im vorhandenen WLAN/LAN, Bedienung im Browser (Handy, Tablet, PC).
- USB-DMX-Kabel unbekannt: Open DMX (FTDI), DMX USB Pro und uDMX werden automatisch erkannt.
- Python 3.9+, nur Standardbibliothek. Keine Cloud, kein Passwort.

## Geräte

| Anzahl | Gerät | Standardmodus | Startadressen |
|---|---|---|---|
| 8 | Cameo ROOT PAR 6 | 9 Kanäle | 1, 11, 21, 31, 41, 51, 61, 71 |
| 4 | Fun Generation LED BARbara 16 | 24 Kanäle (8 Segmente) | 101, 131, 161, 191 |
| 2 | Stairville SonicPulse MH Wash 1208 | 19 Kanäle | 251, 271 |
| 1 | Stairville AFH-600 Hazer | 1 Kanal | 301 |

Die Kanalbelegungen stammen aus den Herstellerhandbüchern (alle Modi sind hinterlegt).

## Bedienkonzept

Für Laien gedacht, angelehnt an das Prinzip von Lichtpulten wie Wolfmix (eigene Umsetzung):
Gruppen statt einzelner Kanäle, fertige Farb- und Bewegungseffekte mit wenigen Reglern,
Stimmungen als Kacheln und Knöpfe, die nur wirken, solange man sie hält.
Alles Wichtige liegt auf einer Seite („Licht“); Einrichten und Expertenfunktionen sind getrennt.
Alle Begriffe in der Oberfläche sind deutsch und ohne Fachsprache (Stimmung statt Szene,
Ablauf statt Chase, Gesamt statt Master, Dunkel statt Blackout).

## Funktionen

- Gruppen (PARs, LED-Bars, Moving Heads, „Alle Lichter“, eigene Gruppen) oder einzelne Geräte wählen.
- Je Gruppe: Helligkeit, Farbe aus 14 benannten Farben oder frei, Weiß/Amber/UV, einzelne DMX-Kanäle.
- Farbeffekte je Gruppe: Regenbogen, Farbverlauf, Lauflicht, Pulsieren; Tempo, Verteilung, Farben.
- Bewegungen je Gruppe: Kreis, Acht, Schwenken, Nicken, eigene Wegpunkte; Tempo, Breite, Höhe, Versatz, Gegenläufig.
- Stimmungen speichern (Werte, Effekte, Bewegungen) und mit Überblendzeit abrufen; Kachel zeigt die Farben.
- Gedrückt halten: Hell, Strobe, Dunkel, Nebel.
- Abläufe in Schleife: Stimmungen mit Halte- und Überblendzeit, ihre Effekte laufen mit.
- Fortgeschrittene Effekt- und Bewegungsprogramme mit fester Geräteauswahl.
- Gerät finden (blinkt 5 s weiß), Gesamthelligkeit, Dunkel, Alles aus.
- Neue Geräte: Editor im Browser, Import von QLC+ (`.qxf`), Open Fixture Library (JSON) und eigenem JSON, Export als JSON.
- Zeitschaltuhr, Hazer-Intervall, Zustand nach Neustart wiederherstellen.
- 3D-Simulator (Seite „Raum“, eigenes WebGL ohne Bibliotheken, läuft offline): Raumgröße und Platz,
  Höhe, Richtung, Neigung, Lichtkegel und Montage je Gerät; zeigt live Farben, Bar-Segmente,
  Moving-Head-Stellung und Nebel. Lichter im Bild auswählen und steuern, Moving Heads auf Punkte
  im Raum richten, aus angetippten Punkten eine Bewegung oder ein Bewegungsprogramm machen.

## Regeln

- Wer zuletzt etwas einstellt oder startet, gewinnt: Eine feste Farbe, eine Stimmung oder ein neuer Effekt lösen das Gerät aus laufenden Effekten und Abläufen.
- Effekte folgen der Helligkeit des Geräts. Ein neu gestarteter Effekt schaltet dunkle Geräte an.
- „Aus“ beim Farbeffekt hält die Farben an, die gerade zu sehen sind.
- Position verschieben während Kreis/Acht/Schwenken verschiebt die Mitte der Bewegung.
- Zielen im Raum rechnet mit Pan- und Tilt-Bereich aus dem Geräteprofil. Punkte außerhalb der
  Reichweite fährt der Kopf so nah wie möglich an, die Oberfläche sagt das an.
- Die 3D-Ansicht ist eine Vorschau: Stroboskop und Nebel werden angenähert, Gobos und Prismen nicht gezeigt.
- Gedrückt-halten-Knöpfe gehen nach 15 s ohne Rückmeldung vom Browser von selbst aus.
- Der Hazer gehört zu keiner Stimmung und keinem Ablauf. Er schaltet sich nach 3 Stunden selbst ab (einstellbar) und läuft nach einem Neustart nicht wieder an (Handbuch: nicht unbeaufsichtigt betreiben).

## Nicht enthalten

Musiksteuerung, Tap-Tempo, Passwortschutz, eigener WLAN-Hotspot.
