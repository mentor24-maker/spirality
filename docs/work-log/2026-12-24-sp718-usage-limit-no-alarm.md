## 2026-12-24 — Stop the failed-pass text for passes a usage limit closed

When Claude's usage limit ran out, each lane's pass ended with an error, and the runner reported it as a failure. That posted a "FAILED on mac-mini" alarm, and the tracker texted it. A spent limit is a pause, not a failure, and the runner already works out which one it is.

Now, when the runner's usage-limit check reads a pass as closed by a limit (whether the lanes then pause or move to another stored account), it posts no failure alarm. It writes one dated line in the lane's log saying so. The 6-hour failure reminder is left exactly as it was. Every other non-zero exit is reported as before. The red Pipeline Offline strip on the page now says the quota is out, in place of the texts.
