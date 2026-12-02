## 2026-12-01 — Answer a malformed address with an error instead of crashing the tracker (#410)

Anyone who could reach the tracker could stop it with one request for a
garbled address, such as `//[`. The tracker tried to read the address before
it had set up its "something went wrong" handling, so the error escaped and
the whole program quit. The Mini restarted it, but each restart forgot who
was locked out of signing in and dropped any email or text still waiting to
go, and sending the request again kept it down.

Now the address is read inside that handling: a garbled one gets a plain
"400, the address could not be read" answer, and the tracker carries on. As a
second guard, anything else that goes wrong while answering a request is
written to the log and answered with an error, and the tracker keeps running
instead of quitting. Found by the second bug hunt (SP-472).
