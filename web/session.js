// This tab's access to the web app (src/web/access.ts). A link from Atelier carries the token; it's
// kept for this address, taken out of the address bar, and sent with every API call.
const KEY = 'atelier.token';
let token = null;

const given = new URLSearchParams(location.search).get('token');
if (given) {
  token = given;
  try {
    localStorage.setItem(KEY, given);
  } catch {
    // storage blocked: this tab keeps it until it's reloaded
  }
  history.replaceState(history.state, '', location.pathname + location.hash);
}

/** Headers for an API call; read afresh, so opening a new link in one tab lets the others back in */
export function apiHeaders(json) {
  let kept = null;
  try {
    kept = localStorage.getItem(KEY);
  } catch {
    // as above
  }
  return { 'X-Atelier-Token': kept ?? token ?? '', ...(json ? { 'Content-Type': 'application/json' } : {}) };
}
