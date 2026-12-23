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

- **On the tracker:** Settings > Pipeline Controls. **Claude Account** shows the
  account the lanes sign in with; pick another under **Switch Account**.
  (Reporting > API Usage still shows **Account in Use**, read-only, and links
  here.)
  The page shows the new account only after it has read it back.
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
  Switch Account is on. Until then, use Terminal.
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
under the 95% cutoff` under its START line. To read an account's usage by
hand: `node scripts/lib/usageProbe.mjs`.

## 3. Switch a machine's own sign-in

For the sessions you run by hand. Do it on each machine you want changed:

1. Open Terminal on that machine (for the Mini, from the MacBook:
   `ssh -t mac-mini.local`).
2. Run `claude`, then type `/logout`.
3. Type `/login` and sign in to the account you want in the browser it opens.

This does not move the loops (section 1 does).

## 4. Add an account

An account needs a stored token before either switch can use it. At the
Mini, once per account, about once a year:

1. In the Mini's browser, sign in to claude.ai as that account. The token
   takes its account from the browser, not from Claude Code's sign-in.
2. Run `claude setup-token`. It opens the browser and prints a token.
3. Run `bash scripts/claude_token_to_doppler.sh`. It asks which account the
   token is for, then the token (not shown), and stores it as
   `CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>`.

The new account then appears under **Switch Account** and joins the
automatic order in section 2.
