/* TrueOG (2026-11-15, reworked 2026-12-06/07): WeKan's sign-in on request and its "Signed out of Staff-Auth" message.
 *
 * Served by nginx at /trueog-signed-out.js (live copy /var/www/trueog-wekan/signed-out.js) and loaded on every WeKan
 * page through the sub_filter in wekan.conf. WeKan signs in only through Staff-Auth.
 *
 * Sign-in on request (operator 2026-12-07: people are signed in to an app only when they open it from the Staff-Auth
 * panel). WeKan's automatic redirect to Staff-Auth is off (OIDC_REDIRECTION_ENABLED=false), so a plain visit shows the
 * sign-in page with its "Sign in with Staff-Auth" button. The panel's WeKan card opens /?trueog-sign-in: this script
 * removes that from the address and, only when the page was opened from the panel (document.referrer, sent by the
 * panel's links), keeps the sign-in page hidden (class trueog-sign-in, style in wekan.conf) and asks the server
 * whether this browser already has a WeKan session; if not, it starts the Staff-Auth sign-in, once. A link from any
 * other site gets the plain sign-in page, so no other site can sign anyone in. Back from Staff-Auth, WeKan shows its
 * sign-in page for a moment while it finishes signing in; "trueog.wekan.signingIn" in sessionStorage (set when this
 * script starts a sign-in, valid 10 minutes, long enough to type a password and code) keeps that page hidden too,
 * until the sign-in lands (at most 3 s).
 *
 * The message. When a Staff-Auth sign-in ends (logout in Staff-Auth or another app, staff access changed),
 * trueog-wekan-authwatch ends the WeKan sessions. WeKan 13.06 keeps its session in an HttpOnly cookie, which the page
 * cannot read, so this script asks Meteor (window.Package.meteor.Meteor.userId()); while someone is signed in it sets
 * "trueog.wekan.signedIn" in localStorage. The message shows when, for SETTLE_MS, nobody is signed in and either
 *   - this tab was signed in (an open tab that is signed out would otherwise keep an empty board), or
 *   - WeKan shows its sign-in page (.auth-layout) while the marker is set: the session ended while no tab was open,
 * and then the server confirms that this browser has no session (/_accounts/cookie/refresh answers 204 or 401; a page
 * load resumes the session from the cookie, slowly on a poor network). If it answers that the browser still has one,
 * this page stops asking until someone signs in here. Showing the message clears the marker, so it shows once.
 * WeKan's own Sign Out (Meteor's Accounts.logout, wrapped below) clears the marker and stops this script in that tab:
 * it ends on Staff-Auth's "Logged out" page, which explains it already.
 */
(function () {
  "use strict";
  var MARKER = "trueog.wekan.signedIn";
  var PANEL_PARAM = "trueog-sign-in";
  var PANEL_ORIGIN = "https://staff-auth.true-og.net/";
  var SIGNING_IN = "trueog.wekan.signingIn";
  var PUBLIC_BOARD = "https://trueog.net/todo-list";
  var SETTLE_MS = 1500;
  var signInRequested = false; // opened from the Staff-Auth panel
  var signedInHere = false;    // someone was signed in while this page was open
  var endedBefore = false;     // the sign-in page showed while the marker was set
  var ownSignOut = false;      // WeKan's Sign Out is running
  var asking = false;          // waiting for the server's answer
  var settled = false;         // the server said this browser still has a session: stop asking
  var since = 0;               // when the current wait began
  var overlay = null;          // the message while it is on screen

  // Storage access itself throws when the browser blocks this site's data
  function get(store, key) { try { return window[store].getItem(key); } catch (e) { return null; } }
  function set(store, key, value) { try { window[store].setItem(key, value); } catch (e) { /* storage blocked */ } }
  function del(store, key) { try { window[store].removeItem(key); } catch (e) { /* storage blocked */ } }

  function pkg(name) { return window.Package && window.Package[name]; }
  function meteor() { return pkg("meteor") && pkg("meteor").Meteor; }

  try {
    var url = new URL(location.href);
    if (url.searchParams.has(PANEL_PARAM)) {
      signInRequested = document.referrer.indexOf(PANEL_ORIGIN) === 0;
      if (signInRequested) document.documentElement.classList.add("trueog-sign-in");
      url.searchParams.delete(PANEL_PARAM);
      history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    }
  } catch (e) { /* old browser: a plain visit */ }
  if (Number(get("sessionStorage", SIGNING_IN)) > Date.now() - 600000) document.documentElement.classList.add("trueog-sign-in");

  // WeKan keeps its sign-in page up for a moment after signing in: it stays hidden until it is gone (at most 3 s)
  function signInDone() {
    signInRequested = false;
    del("sessionStorage", SIGNING_IN);
    if (!document.querySelector(".auth-layout")) document.documentElement.classList.remove("trueog-sign-in");
  }

  // What WeKan's own "Sign in with Staff-Auth" button does
  function signIn() {
    var m = meteor();
    set("sessionStorage", SIGNING_IN, String(Date.now()));
    // Meteor returns to the current address: from the sign-in page, come back to the boards instead
    if (location.pathname === "/sign-in") history.replaceState(history.state, "", "/");
    if (m && typeof m.loginWithOidc === "function") m.loginWithOidc({ loginStyle: "redirect" });
    else location.assign("/sign-in");
  }

  // Meteor.logout and AccountsTemplates.logout both call Accounts.logout.
  function watchOwnSignOut() {
    var accounts = pkg("accounts-base") && pkg("accounts-base").Accounts;
    if (!accounts || accounts.trueogSignOutWatched || typeof accounts.logout !== "function") return;
    var original = accounts.logout;
    accounts.logout = function () {
      ownSignOut = true;
      del("localStorage", MARKER);
      return original.apply(this, arguments);
    };
    accounts.trueogSignOutWatched = true;
  }

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text) n.textContent = text;
    return n;
  }

  function showMessage() {
    overlay = el("div", { id: "trueog-signed-out", role: "dialog", "aria-modal": "true", "aria-labelledby": "trueog-signed-out-title" });
    var card = el("div", { "class": "trueog-so-card" });
    card.appendChild(el("h2", { id: "trueog-signed-out-title" }, "Signed out of Staff-Auth"));
    card.appendChild(el("p", {}, "Your Staff-Auth sign-in has ended: you logged out of Staff-Auth or another TrueOG app, or your staff access changed. Sign in with Staff-Auth again to continue."));
    var actions = el("p", { "class": "trueog-so-actions" });
    var signInButton = el("button", { type: "button", "class": "trueog-so-primary" }, "Sign in with Staff-Auth");
    signInButton.addEventListener("click", signIn);
    var dismiss = el("button", { type: "button", "class": "trueog-so-secondary" }, "Continue without signing in");
    // Operator 2026-12-14: the public board, as people who are not signed in see it
    dismiss.addEventListener("click", function () { location.assign(PUBLIC_BOARD); });
    actions.appendChild(signInButton);
    actions.appendChild(dismiss);
    card.appendChild(actions);
    card.appendChild(el("p", { "class": "trueog-so-small" }, "If Staff-Auth does not let you back in, your staff access was removed. Contact a TrueOG administrator."));
    overlay.appendChild(card);
    var style = el("style", {});
    style.textContent =
      "#trueog-signed-out{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;" +
      "background:rgba(0,0,0,.55);padding:16px;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
      "#trueog-signed-out .trueog-so-card{background:#fff;color:#1f2328;max-width:36rem;width:100%;border-radius:8px;" +
      "padding:24px;box-shadow:0 10px 30px rgba(0,0,0,.3)}" +
      "#trueog-signed-out h2{margin:0 0 12px;font-size:1.35rem}" +
      "#trueog-signed-out p{margin:0 0 14px;line-height:1.5}" +
      "#trueog-signed-out .trueog-so-actions{display:flex;flex-wrap:wrap;gap:10px}" +
      "#trueog-signed-out button{font:inherit;padding:8px 14px;border-radius:6px;cursor:pointer}" +
      "#trueog-signed-out .trueog-so-primary{background:#2185d0;border:1px solid #2185d0;color:#fff}" +
      "#trueog-signed-out .trueog-so-secondary{background:transparent;border:1px solid #8c959f;color:inherit}" +
      "#trueog-signed-out .trueog-so-small{font-size:.875rem;opacity:.8;margin:0}" +
      "@media (prefers-color-scheme:dark){#trueog-signed-out .trueog-so-card{background:#22272e;color:#e6edf3}}";
    overlay.appendChild(style);
    document.body.appendChild(overlay);
    signInButton.focus();
  }

  // Does this browser have a WeKan session? 200 yes (Meteor resumes it), 204 none, 401 an ended one.
  function ask() {
    asking = true;
    fetch("/_accounts/cookie/refresh", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.status; }, function () { return 0; })
      .then(function (status) {
        asking = false;
        since = 0;
        // Signed in already: Meteor resumes it (the sign-in page stays hidden until then, at most 3 s)
        if (status === 200) { settled = true; return; }
        if (status !== 204 && status !== 401) { since = Date.now(); return; }  // unsure: ask again after SETTLE_MS
        var m = meteor();
        if (overlay || ownSignOut || (m && m.userId())) return;
        del("localStorage", MARKER);
        // Once: the page is leaving for Staff-Auth (it stays hidden meanwhile, at most 3 s)
        if (signInRequested) { signInRequested = false; signIn(); } else showMessage();
      });
  }

  function check() {
    watchOwnSignOut();
    // The button's visible text comes from wekan.conf's style; this gives screen readers the same name
    var button = document.getElementById("at-oidc");
    if (button && button.getAttribute("aria-label") !== "Sign in with Staff-Auth") button.setAttribute("aria-label", "Sign in with Staff-Auth");
    var m = meteor();
    // During WeKan's own Sign Out Meteor keeps the user id until the server answers: do not mark again
    if (!m || ownSignOut) return;
    if (m.userId()) {
      signedInHere = true;
      endedBefore = false;
      settled = false;
      since = 0;
      if (signInRequested || document.documentElement.classList.contains("trueog-sign-in")) signInDone();
      set("localStorage", MARKER, "1");
      if (overlay) { overlay.remove(); overlay = null; }  // signed in after all
      return;
    }
    if (overlay || asking || settled || m.loggingIn()) return;
    if (signInRequested) {
      // No settling: the server's answer decides at once (after an unsure answer, wait SETTLE_MS)
      if (!since || Date.now() - since >= SETTLE_MS) ask();
      return;
    }
    if (!endedBefore && get("localStorage", MARKER) === "1" && document.querySelector(".auth-layout")) endedBefore = true;
    if (!signedInHere && !endedBefore) { since = 0; return; }
    if (!since) since = Date.now();
    if (Date.now() - since >= SETTLE_MS) ask();
  }

  function start() {
    check();
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
    setInterval(check, 250);
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
