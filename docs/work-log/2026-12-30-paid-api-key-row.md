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

### Review round 1 fixes

The review found six ways the paid key's row could tell Dane the wrong thing, and they are fixed. A switch-on that errored after Doppler had already taken the write now reads the switch back and says the key is on (or that it cannot tell), instead of "nothing changed". The "every account is out" line no longer vanishes once a key is stored. Doppler's project and config no longer go to people who are not the operator. The switch is refused when the lanes could not reach the key (no plan account stored, or none chosen). The automatic return no longer switches the key off for an account that is still full. And API Usage now agrees with Settings about which account is in use.

### Review round 2 fixes

Four more ways the row could mislead, now fixed. After a failed press the table is read again, so it no longer says Off while the key is on, and the message says what really happened instead of "Not switched" when the write landed or cannot be known (a landed write also wakes the lanes now). The page no longer says the daily limit is reached when the real trouble is that no plan account is chosen, or that the spend could not be worked out. A switch-off whose delete errored is read back, so one that worked is reported as worked and wakes the lanes. And when the lanes pause the paid key (no credit, the Console spend limit, a refused key) the row and the Currently Running On line say Paused, with the reason, until the pause ends.
