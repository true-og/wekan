/* TrueOG (2026-11-15, reworked 2026-12-06): WeKan's version of Gitea's "Signed out of Staff-Auth" page.
 *
 * Served by nginx at /trueog-signed-out.js (live copy /var/www/trueog-wekan/signed-out.js) and loaded on every WeKan
 * page through the sub_filter in wekan.conf. WeKan signs in only through Staff-Auth; when that sign-in ends
 * (Staff-Auth logout, staff access changed), trueog-wekan-authwatch ends the WeKan sessions. This script explains
 * what happened, once; afterwards the signed-out site behaves normally.
 *
 * Detection: WeKan 13.06 keeps its session in an HttpOnly cookie, which the page cannot read, so this script asks
 * Meteor (window.Package.meteor.Meteor.userId()). While someone is signed in it sets "trueog.wekan.signedIn" in
 * localStorage. The message shows when, for SETTLE_MS, nobody is signed in and either
 *   - this tab was signed in (an open tab that is signed out would otherwise keep an empty board), or
 *   - WeKan shows its sign-in page (.auth-layout) while the marker is set: the session ended while no tab was open,
 * and then the server confirms that this browser has no session (/_accounts/cookie/refresh answers 204 or 401; a page
 * load resumes the session from the cookie, slowly on a poor network). If it answers that the browser still has one,
 * this page stops asking (until someone signs in here) and lets WeKan redirect again. Showing the message clears the
 * marker, so it shows once.
 * WeKan's own Sign Out (Meteor's Accounts.logout, wrapped below) clears the marker and stops this script in that tab:
 * it ends on Staff-Auth's "Logged out" page, which explains it already. WeKan sends a signed-out sign-in page to
 * Staff-Auth by itself (one automatic try per tab, flag "wekan-oidc-auto-redirect-pending" in sessionStorage, cleared
 * by WeKan at its next sign-in); setting that flag keeps the message on screen.
 */
(function () {
  "use strict";
  var MARKER = "trueog.wekan.signedIn";
  var REDIRECT_FLAG = "wekan-oidc-auto-redirect-pending";
  var SETTLE_MS = 1500;
  var signedInHere = false;   // someone was signed in while this page was open
  var endedBefore = false;    // the sign-in page showed while the marker was set
  var ownSignOut = false;     // WeKan's Sign Out is running
  var asking = false;         // waiting for the server's answer
  var settled = false;        // the server said this browser still has a session: stop asking
  var since = 0;              // when the signed-out state was first seen
  var overlay = null;         // the message while it is on screen

  // Storage access itself throws when the browser blocks this site's data
  function get(store, key) { try { return window[store].getItem(key); } catch (e) { return null; } }
  function set(store, key, value) { try { window[store].setItem(key, value); } catch (e) { /* storage blocked */ } }
  function del(store, key) { try { window[store].removeItem(key); } catch (e) { /* storage blocked */ } }

  function pkg(name) { return window.Package && window.Package[name]; }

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
    var signIn = el("button", { type: "button", "class": "trueog-so-primary" }, "Sign in with Staff-Auth");
    // The sign-in page, where WeKan's own redirect to Staff-Auth runs again
    signIn.addEventListener("click", function () { del("sessionStorage", REDIRECT_FLAG); location.assign("/sign-in"); });
    var dismiss = el("button", { type: "button", "class": "trueog-so-secondary" }, "Continue without signing in");
    // This page as a signed-out visitor sees it (a tab signed out while open still shows the empty board)
    dismiss.addEventListener("click", function () { location.reload(); });
    actions.appendChild(signIn);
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
    signIn.focus();
  }

  function meteor() { return pkg("meteor") && pkg("meteor").Meteor; }

  function check() {
    watchOwnSignOut();
    var m = meteor();
    // During WeKan's own Sign Out Meteor keeps the user id until the server answers: do not mark again
    if (!m || ownSignOut) return;
    if (m.userId()) {
      signedInHere = true;
      endedBefore = false;
      settled = false;
      since = 0;
      set("localStorage", MARKER, "1");
      if (overlay) { overlay.remove(); overlay = null; }  // signed in after all
      return;
    }
    if (overlay || asking || settled || m.loggingIn()) { since = 0; return; }
    if (!endedBefore && get("localStorage", MARKER) === "1" && document.querySelector(".auth-layout")) endedBefore = true;
    if (!signedInHere && !endedBefore) { since = 0; return; }
    // Hold WeKan's automatic redirect while waiting; a sign-in that still completes clears the flag
    set("sessionStorage", REDIRECT_FLAG, "1");
    if (!since) since = Date.now();
    if (Date.now() - since < SETTLE_MS) return;
    asking = true;
    fetch("/_accounts/cookie/refresh", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.status; }, function () { return 0; })
      .then(function (status) {
        asking = false;
        since = 0;
        // Still signed in (Meteor resumes, or gave up and a reload signs in): no message, WeKan's redirect allowed
        if (status === 200) { settled = true; del("sessionStorage", REDIRECT_FLAG); return; }
        // 204 no session, 401 an ended one; anything else (unsure): look again later
        if ((status !== 204 && status !== 401) || overlay || ownSignOut || meteor().userId()) return;
        del("localStorage", MARKER);
        showMessage();
      });
  }

  function start() {
    check();
    // The sign-in page appears on a DOM change; WeKan's redirect waits for a server reply, so this runs first
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
    setInterval(check, 250);
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
