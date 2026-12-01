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

The protection has two honest limits, written into the docs. A pass that
deliberately threw its key away would fall back to the Mac's own login;
closing that completely needs the lanes to run as a separate user on the
Mac. And only Spirality's own lanes get the narrow key so far: StarCaster's
and WaveCenter's lanes still use the Mac's login, and their log says so on
every pass.

Review sent it back once. Doppler's new drawer starts out seeing a copy of
everything in the lanes' drawer, so the first version of the script could
have believed the sign-in was already moved, and then lost it when the
lanes' copy was removed. The script now always writes its own copy first,
and if anything goes wrong after the removal it puts the sign-in back in the
lanes' drawer before stopping, so it is never in neither. The hand tools
also keep working, with a warning, in the time between this merging and
Dane running the script, and the doctor check now flags a copy left behind
in the lanes' drawer.
