"""An alert when an inverter that was reporting goes silent, and a word when it is back.

An automation does nothing without its readings, so when a reader dies or a cable comes out the
low battery alert goes quiet with them. This needs no automation, and nothing to be set up: an
inverter is watched from its first reading on, also after a restart of this service.

Silence is only counted while this service could have heard something. When its own connection to
the broker is lost, or it stood still itself, it starts counting again once that is over.

Standard library only.
"""

import json
import os
import re
import threading
import time

import automations

# A reader sends every 5 seconds, and gives up and starts again after 60 without success. Five
# minutes leaves room for that, and for a restart of its machine or the broker, and is still soon
# next to how long a battery lasts.
SILENT = 300
BACK = 60  # seconds that readings have to keep coming, or a loose cable would send alert after alert
GAP = automations.FRESH["own"]  # seconds without a reading after which an automation does nothing
EVERY = 5
SAVE = 600  # seconds between two tries to save when the disk refuses


class Silence:
    def __init__(self, path, readings, connected, tell):
        """connected: -> whether the broker can be heard. tell: title, message, urgent; raises when it could not be sent."""
        self.path, self.readings, self.connected, self.tell = path, readings, connected, tell
        self.told = {}  # every inverter that ever reported -> whether its silence was told
        self.unsaved, self.tried = False, None
        self.at = {}  # inverter -> the time on its last reading, only to see that there is a new one
        self.heard = {}  # inverter -> when its last reading came, and the first of that run without a gap
        self.since = self.ticked = None  # listening without a break since, and the last look
        try:
            with open(path, encoding="utf-8") as file:
                self.told = {int(inverter): bool(told) for inverter, told in json.load(file).items()}
        except FileNotFoundError:
            pass
        except (ValueError, AttributeError) as exc:
            os.replace(path, f"{path}.broken")
            print(f"silence: the file is broken, starting without: {exc!r}", flush=True)

    def latest(self):
        """Inverter -> the time on its newest reading. Not of its battery: another reader may send that."""
        found = {}
        with self.readings.lock:
            for key, (_, at) in self.readings.heard.items():
                if isinstance(key, str) and (inverter := re.fullmatch(r"inverter_(\d+)/.+", key)):
                    number = int(inverter[1])
                    found[number] = max(at, found.get(number, at))
        return found

    def tick(self, now=None):
        """now: for the tests. Not the time of day: that jumps when a clock is put right."""
        now = time.monotonic() if now is None else now
        connected = self.connected()
        if not connected or self.ticked is None or now - self.ticked > GAP:
            self.since, self.heard = now, {}
        self.ticked = now
        if connected:
            self.listen(now)
            self.judge(now)
        if self.unsaved and (self.tried is None or now - self.tried >= SAVE):
            self.tried = now
            automations.write_whole(self.path, self.told)
            self.unsaved = False

    def listen(self, now):
        for inverter, at in self.latest().items():
            if at != self.at.get(inverter):
                self.at[inverter] = at
                last, first = self.heard.get(inverter, (now, now))
                self.heard[inverter] = now, first if now - last <= GAP else now
                if inverter not in self.told:
                    self.mark(inverter, False)

    def judge(self, now):
        for inverter, told in list(self.told.items()):
            last, first = self.heard.get(inverter, (self.since, None))
            if not told and now - last >= SILENT:
                # Urgent: only urgent alerts reach a phone, and the one for a low battery will not come now.
                self.tell(f"Inverter {inverter} stopped reporting", f"No readings for {SILENT // 60} minutes. Look at its reader and cable. "
                          "Until they are back, its automations and their alerts do nothing.", True)
                self.mark(inverter, True)
            elif told and first is not None and now - last <= GAP and last - first >= BACK:
                self.tell(f"Inverter {inverter} is reporting again", "Its readings are back.", False)
                self.mark(inverter, False)

    def mark(self, inverter, told):
        self.told[inverter], self.unsaved, self.tried = told, True, None

    def run(self):
        while True:
            try:
                self.tick()
            except Exception as exc:  # the alert is tried again, as it was not marked as told
                print(f"silence: {exc!r}", flush=True)
            time.sleep(EVERY)
