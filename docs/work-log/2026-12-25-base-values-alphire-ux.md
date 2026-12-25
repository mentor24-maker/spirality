## 2026-12-25 — Bring Spirality's base values into line with Alphire UX

The tracker page draws everything from a list of named colours and sizes at the top of its stylesheet. Alphire keeps one shared list so every app looks like a sibling. Spirality's list had drifted: four colours were older, lighter versions, one name pointed at its own copy, and fourteen shared names were missing.

What changed: the grey helper words, the selected tab, and the green and red message strips are a little darker, so words on them read more easily. The missing names now exist and the button, table and close-button rules use them instead of writing the same size out. `--btn-flat-ink` is now `--btn-text`, and the unused `--btn-bg` is gone. The top of the list is split in two: the shared values first, then Spirality's own.

A new check keeps it that way. The test file records which shared version Spirality matches and a fingerprint of the shared names and values; changing one value, in the stylesheet or the list, fails `npm run verify` and names it. The darker colours are also checked for readable contrast. The page looks almost the same; nothing it does has changed.
