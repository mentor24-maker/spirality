## 2026-12-30 — Pipeline video: stops leave nothing behind

Review found that stopping a film at the wrong moment could leave browsers
running, and four smaller faults. Now a stopping run refuses to start any new
browser and keeps stopping until none it started is left; a browser that
freezes fails the run after two minutes instead of holding the lock for ever;
a failed run can no longer be overwritten with "making"; a full disk ends with
its own exit code; a project's name is drawn as text, not page code, and the
film's local server hands out only the drawing, timeline and logos. Smaller:
two runs over a dead lock cannot both take it, a video whose record cannot be
written is removed, SVG logos keep their type, and a project with only guessed
moves is marked approximate.
