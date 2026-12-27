## 2026-12-27 — Manage AI accounts from a table on the Settings page (second review round)

Review found more holes in the AI Account table, and this round closes them.

- **Delete is safer.** A record of which account another project's loops use that exists but cannot be read now stops the delete and names the project. Only a record that is simply not there counts as "not in use". The refusal also says that a paused project's loops must run once on the new account before it can be deleted.
- **Cancel really cancels.** If you press Cancel while Claude is still checking the code, nothing is stored and the old sign-in stays. Once the save to Doppler has begun, Cancel is refused and says so.
- **Late answers no longer close the wrong form.** A save that finishes after you opened another row's form leaves that form, and what you typed, alone.
- **Refresh Usage tells the truth.** If the table cannot be read again, the page says so and the button comes back.
- **A new sign-in never inherits an old usage reading.** A reading begun on the old sign-in is dropped, not saved as the new one's.
