# Switching Claude Accounts

How to move work between Dane's Claude accounts, in one place (SP-649). The
engineering detail behind each step is in
[LOOP_ENGINEERING.md](LOOP_ENGINEERING.md), "One token per account, and a
switch". No account name is written here, because this repository is public:
`<account>` stands for the name the account's token was stored under.

There are two separate switches, and neither moves the other:

| What it moves | Where it lives | How many |
|---|---|---|
| **The loops' account**: every lane pass (build, review, intake) and the tracker's title and next-task suggestions | One value in Doppler, `CLAUDE_ACCOUNT` (spirality/dev) | **One**, shared by every machine and project |
| **A machine's own Claude Code sign-in**: sessions you start by hand (Terminal `claude`, VS Code), and a lane pass that finds no token | That machine's keychain | **One per machine**: the Mini and the MacBook each have their own |

So "switch the Mini" and "switch the MacBook" are the same thing for the
loops: the loops run only on the Mini, and they read the one Doppler switch
wherever it was set from.

## 1. Move the loops to another account

Either way works, from any machine:

- **On the tracker:** Settings > Pipeline Controls > **AI Account**. The
  account the loops run on is named at the top. Select another in the table
  and press **Switch to:**. The page shows the new account only after it has
  read it back. (Reporting > API Usage still shows **Account in Use**,
  read-only, and links here.)
  The control stays off (the page says why) until the tracker has a Doppler
  token that may write: the one-time setup is in LOOP_ENGINEERING.md,
  `dopplerWriteTokenFile`. Spirality's manifest names
  `~/.config/spirality/spirality-switch.doppler-token` (SP-695). The token
  in it is made once on the Mini, by Dane (a real secret value):

  ```bash
  mkdir -p ~/.config/spirality && umask 077 && doppler configs tokens create tracker-account-switch --project spirality --config dev --access read/write --plain > ~/.config/spirality/spirality-switch.doppler-token
  ```

  The tracker looks for the file each time the control is read or used, so
  no restart is needed: once the file holds a token, reload Settings and
  switching is on. Until then, use Terminal.
- **In Terminal**, in the Spirality folder (MacBook or Mini):

  ```bash
  cd ~/WebApps/spirality && bash scripts/claude_account_switch.sh <account>
  ```

  When it works you see `Switched: CLAUDE_ACCOUNT is "<account>" in Doppler
  spirality/dev (read back).` It refuses an account with no stored token and
  says so.

Nothing restarts. Each lane's next pass uses the new account, and a lane
paused on the old account's limit starts again within 15 minutes (the
tracker's switch wakes the lanes at once). The tracker's suggestions follow
within three minutes. To check which account a pass used,
look under its START line in the lane's log on the Mini
(`~/loop-logs/<project>-loop-build.log`):
`this pass signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT> (account <account>) ...`.

## 2. Let the loops move by themselves

You rarely need the switch above. Before each pass, the lanes check the
account's usage, and at the cutoff they move to the next stored account
that still has quota:

- **The cutoff** is **Stop at Usage (%)** on the tracker's Settings page,
  set **per project** (50 to 100; 95 by default; 100 turns it off). It looks
  at both the five-hour and the weekly window: whichever reaches the cutoff
  first sends the lanes to the next account until that window resets. Set
  it the same on every project that has the check, since they all spend the
  same accounts.
- **The order:** the account the switch names comes first; the others follow
  in name order. When the switch's account resets, the lanes go back to it.
- **When every account is past the cutoff**, the lanes pause until the
  earliest reset and log `every Claude account is out`.
- **Which projects check:** only those whose `spirality.project.json` says
  `"usageLimitSleep": true`. On 2026-12-19 that was Spirality and StarCaster.
  The others (PressPlay, Normie, Upwork Blaster) do not check usage or move
  accounts: their passes run until the account's limit stops them.

A pass with the check logs `usage check: usage five-hour 35%, weekly 92%,
under the 95% cutoff` under its START line. The **AI Account** table shows
every account's five-hour and weekly usage; **Refresh Usage** reads them again
(each reading is one tiny Haiku run on that account). From Terminal: `node scripts/lib/usageProbe.mjs`.

## 3. Switch a machine's own sign-in

For the sessions you run by hand. Do it on each machine you want changed:

1. Open Terminal on that machine (for the Mini, from the MacBook:
   `ssh -t mac-mini.local`).
2. Run `claude`, then type `/logout`.
3. Type `/login` and sign in to the account you want in the browser it opens.

This does not move the loops (section 1 does).

## 4. Add, renew, edit or delete an account

All on Settings > Pipeline Controls > **AI Account**, from any computer
(SP-798). It needs the write token from section 1.

**Add:** press **Add Account**, give it a short name (letters, digits and _)
and press **Get Sign-In Link**. Then:

1. Make sure your browser is signed in to claude.ai **as that account**. The
   sign-in takes whichever account the browser has, and cannot say whose it is.
2. Press **Open Claude Sign-In** and approve.
3. Copy the code Claude shows, paste it under **Sign-In Code** and press
   **Save Account**.

The tracker runs `claude setup-token` itself, stores the sign-in in Doppler as
`CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>` and reads it back. It never reaches your
browser. The new account then joins the automatic order in section 2. If its
usage matches another account's exactly, the page says so: the browser was
probably signed in to the other one.

When this page went live (2026-12-27), no sign-in with a real Claude account
had been completed through it: only a made-up code had been tried, and it was
refused. The first time, check that the page says it worked and that the
account's row shows its usage. If it does not, use Terminal, below.

**Renew** (a sign-in lasts about a year): press the pencil, then **Sign In
Again**. **Sign-In Expires** reads "Not recorded" for a sign-in made before
this page existed, or stored from Terminal.

**Edit** changes the name shown and the note, not the stored name. **Clone**
opens Add Account with the model and note filled in; the new account still
needs its own sign-in. **Delete** takes the sign-in out of Doppler; the
account the loops use is refused. Finish any open sign-in first, even one for
another account: deleting closes it. Claude itself still honours a deleted
sign-in until it expires or is revoked in that account's claude.ai settings.

**From Terminal**, when the page is not available, at the Mini: sign the
browser in as that account, run `claude setup-token`, then
`bash scripts/claude_token_to_doppler.sh`.

## 5. The paid API key

When every plan account is out, the loops can run on a pay-per-use Anthropic
API key instead. It is one more row on the **AI Account** table, **Paid API
Key**, and it spends real money, so only your press moves the loops onto it.

**Set it up once:**

1. Make a key in the [Claude Console](https://platform.claude.com/settings/keys),
   buy credit there and set a spend limit there too. That limit is the real
   backstop.
2. Save the key in the Doppler dashboard, in the project and config the loops
   use, under the name `CLAUDE_PAID_API_KEY`. Never paste it into the tracker
   or a ticket. Until it is stored, the page shows one line saying this and no
   row.

**Use it:** the row shows the dollars spent today and this month against the
**Daily API Limit ($)** (Settings > Pipeline Controls > Paid API Key), marked
as estimates at Anthropic's list prices. Pick the row and press **Switch to:**;
it asks first, naming today's spend and the limit, and then sets
`CLAUDE_PAID_API` to `on` in Doppler and reads it back. It is refused, and
changes nothing, while a plan account still has quota (the message names it)
or while today's limit is reached: the loops would not use the key in either
case. Even switched on, a loop uses the key only while every plan account is
out and the limit has room, and **Currently Running On** says when the limit
has paused them. When the key has no credit left, hits the Console's own
spend limit or is refused, a loop pauses paid passes for a while and the row
reads **Paused** with the reason until that time passes.

**Coming off it:** choosing any plan account on the Settings page takes `CLAUDE_PAID_API` away
again, read back. The tracker also does it by itself: while the key is on, it
checks every 15 minutes any plan account whose out time has ended, and when
one reads under the Stop at Usage cutoff it switches the key off and logs it.
A check that fails leaves the key on (the loops prefer a plan account anyway).
The tracker never switches the key **on**.

There is no Edit, Clone or Delete on this row. Change or remove the key in
Doppler. `paid_api` cannot be used as a plan account's name.

**Other projects:** a project's loops run a pinned release, so a project on a
release from before the paid key keeps using plan accounts until its next
release, whatever this row says.
