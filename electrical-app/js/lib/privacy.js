// The privacy policy, one tap from sign-in, Account and anything that asks to share data.
import { isNativeApp, openExternal } from './native.js';

export const PRIVACY_URL = 'https://fishtapehq.com/privacy';

/** Opens in a new tab on the web and in a Safari sheet over the iOS app. */
export function openPrivacy() {
  if (isNativeApp()) return openExternal(PRIVACY_URL);
  window.open(PRIVACY_URL, '_blank', 'noopener');
  return Promise.resolve();
}

/** The link as text, for a sentence or the bottom of a form. */
export function privacyLink(ui, label = 'Privacy policy') {
  return ui.h('a', { class: 'privacy-link', href: PRIVACY_URL, target: '_blank', rel: 'noopener', onClick: (e) => { e.preventDefault(); openPrivacy().catch((err) => ui.toast(err.message, 'error')); } }, label);
}
