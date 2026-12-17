## 2026-12-17 — Dane's "close it" is refused when a card has an extra line of # marks above Your move: make the card check refuse such a card (#536)

When a card's ask had a stray row of # marks just above "Your move: Close", the relay and the ticket page stopped reading there and never saw the move, so Dane's "close it" on SP-609 was refused. `ask` now refuses such a card before it is posted and names the line to remove. Rows inside code blocks and the SQL block are left alone.
