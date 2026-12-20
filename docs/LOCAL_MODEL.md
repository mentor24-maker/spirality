# The Local Model

The tracker's short text jobs (the Add Task box's five title suggestions and
each week's Top Five Developments) ask a model running on the MacBook first,
and run Claude only when the MacBook cannot answer (SP-646). It saves Claude
runs and never stalls anything: an unreachable, asleep, slow or confused
MacBook costs at most the time limit, then Claude answers as it always has.
The code is `tracker/localModel.mjs`.

## What runs where

- The model (Ollama, `qwen3-coder:30b`) runs on the **MacBook** only. The Mini
  (16 GB) cannot run it.
- The tracker on the **Mini** calls it over **Tailscale** (`/api/chat`, a bare
  prompt with no Claude Code in front of it).
- **Ollama has no password.** Whoever can reach its port can use the model, so
  Tailscale (only your own devices) is the only lock. Never open it to the
  whole home network or the internet.

## Steps on the MacBook

1. Find the MacBook's Tailscale address (it starts `100.`): `tailscale ip -4`.
2. Make Ollama listen on that address and nothing else:
   `launchctl setenv OLLAMA_HOST 100.x.y.z:11434` (use the address from step
   1), then quit and reopen the Ollama app. It then answers on that address
   only, so use it in place of `127.0.0.1` in any `curl` on the MacBook.
3. Check the model is installed: `ollama list` shows `qwen3-coder:30b`.

## Check from the Mini

```bash
curl -s --max-time 5 http://<the MacBook's Tailscale name>:11434/api/tags
```

You should see a JSON list naming `qwen3-coder:30b`. Nothing back means
Tailscale is down on one side, the MacBook is asleep, or step 2 was missed.

## Settings on the Mini

Read when the tracker starts; unset means Claude only, as before.

| Variable | Meaning | Default |
| --- | --- | --- |
| `TRACKER_LOCAL_MODEL_URL` | The address, e.g. `http://<Tailscale name>:11434` | none (model off) |
| `TRACKER_LOCAL_MODEL` | The model's name | `qwen3-coder:30b` |
| `TRACKER_LOCAL_MODEL_TIMEOUT_MS` | The whole local attempt's limit | `20000` |

Then restart the tracker (`npm run clickup -- restart-server`).

## Counting the savings

Every run writes one line to the tracker's log: `suggest-titles: answered by
local qwen3-coder:30b`, or `suggest-titles: answered by claude (local:
<reason>)`, with the reason `not-configured`, `unreachable`, `too-slow` or
`bad-answer`. Top Five lines read `top-developments <project>: ...`. Count
the `answered by local` lines for the runs saved.

## Not covered

Next-task suggestions (`tracker/nextSuggest.mjs`) still use Claude: they
explore a copy of the project's code, which a bare prompt cannot do (SP-643).
