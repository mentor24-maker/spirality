## 2026-12-04 — Every loop pass runs on Opus whatever the ticket: pick the Claude model per ticket so small jobs spend less of the weekly quota (#420)

Until now every build pass ran on the same model, so a one-line documentation
fix spent as much of the weekly Claude quota as a new feature. The Settings
page now has a "By Ticket" choice for the build lane. When it is on, the
runner looks at the ticket the pass is about to take, reads its type, and picks
the model: Haiku for documentation and operational work, Sonnet for fixes and
untyped tickets, Opus for features. The log's START line says which ticket and
type the choice came from, so the saving can be measured. If the ticket cannot
be read, the pass quietly falls back to Claude's default and logs why. Review
and intake keep their fixed choices, and a lane set to "default" or a fixed
model behaves exactly as before.
