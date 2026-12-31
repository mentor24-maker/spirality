## 2026-12-30 — Let the pipeline switch to a paid API key on Settings

Settings now has a Paid API Key row on the AI Account table, beside the plan
accounts. It appears once the key is saved in Doppler, and shows the dollars
spent today and this month against the daily limit, marked as estimates. Until
a key is saved, one line tells the operator where to make it and where to save it.

Pressing Switch to: on that row asks first, naming today's spend and the limit.
It is refused, with nothing changed, while any plan account still has quota or
today's limit is reached, since the loops would not use the key then. When it
goes through, the tracker sets the switch in Doppler, reads it back and wakes
the lanes. Choosing a plan account takes the switch away again. While the key
is on, the tracker also looks every 15 minutes at any plan account whose out
time has ended and switches the key off when one has quota again. Nothing but
the operator's press ever switches it on.

Why it mattered: running out of plan accounts used to stop the loops for hours.
Now Dane can keep them going on the API, with the limit and the refusals as
guard rails and the Console's own spend limit as the backstop.
