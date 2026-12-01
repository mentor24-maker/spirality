## 2026-11-30 — Keep the operator's tracker sign-in out of the lanes' reach (#377)

Dane's own sign-in to the tracker sat in the same Doppler config (a drawer
in the secret store) that the loop lanes read their own sign-ins from. The
Mini's Doppler login opens every drawer, so a lane fooled by the text of a
ticket could have read Dane's sign-in and posted "merge" as if it were him.

This change gives that sign-in a drawer of its own (`dev_operator`) and
gives each lane pass a key that opens only the lanes' drawer. The runner
hands that key to every pass. If the key is missing, the lanes keep working
exactly as before and the log says so, because a mistake here must never
stop every lane. The tools Dane runs by hand (the test text, the sign-in
maker, the doctor check) now look for his sign-in in its new drawer.

Moving the secret is Dane's step, because sessions may not write to Doppler:
`bash scripts/move_operator_token.sh` makes the drawer and the key, moves the
sign-in, and reads every step back. It removes nothing until the copy is
confirmed, and it can safely be run again. It ends with one line saying
where the sign-in now lives.

The protection has one honest limit, written into the tracker's notes. A
pass that deliberately threw its key away would fall back to the Mac's own
login. Closing that completely needs the lanes to run as a separate user on
the Mac.
