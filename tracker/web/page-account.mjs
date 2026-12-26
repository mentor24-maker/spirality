/**
 * The Switch Account form's submit (SP-642, moved here by SP-665): the
 * one copy the Settings page calls, so the control has one behaviour wherever
 * it is drawn. Drawing is renderAccountInUse (render-usage.mjs).
 *
 * The page says it worked only when the server read the switch back, and a
 * failure keeps the old account on screen. No token is ever read or sent:
 * the request names the account, nothing else.
 */
import { api, SignedOut, drawSignIn, showMessage } from './app.mjs';

/**
 * Wire the `form.switch-account` inside `root` (nothing when there is none:
 * not the operator, or no other stored account). `again(message)` draws the
 * account block afresh from the server and shows `message` on the strip.
 */
export function wireSwitchAccount(root, slug, again) {
  const switcher = root.querySelector('form.switch-account');
  switcher?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const wanted = switcher.elements.account.value;
    const button = switcher.querySelector('button[type="submit"]');
    button.disabled = true;
    showMessage({ kind: 'info', text: 'Switching…' }, { inPlace: true });
    let done;
    try {
      done = await api('POST', `/projects/${encodeURIComponent(slug)}/claude-account`, { account: wanted });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; the account was not switched.');
      button.disabled = false;
      return showMessage({ kind: 'error', text: `Not switched: ${err.message}` }, { inPlace: true });
    }
    const named = done.switchAccount ?? null;
    if (!named || named.toLowerCase() !== wanted.toLowerCase()) {
      return again({ kind: 'error', text: `The tracker said the account was switched, but the switch reads ${named ?? 'no account'}, not ${wanted}.` });
    }
    const lanes = Array.isArray(done.woke) ? done.woke : [];
    const missed = lanes.filter((w) => !w.ok).map((w) => w.lane);
    const woke = missed.length ? `${missed.join(', ')} could not be woken and pick the switch up on their next timed pass.` : 'A lane paused on the old account\'s limit starts again.';
    const skipped = done.inUse?.account && done.inUse.account.toLowerCase() !== wanted.toLowerCase() ? ` The lanes will still use ${done.inUse.account} for now, because ${wanted} is out of quota.` : '';
    again({ kind: missed.length ? 'info' : 'success', text: `Switched: the switch now names ${named}, read back from Doppler. ${woke}${skipped}${done.note ? ` ${done.note}` : ''}`, afterSave: true });
  });
}
