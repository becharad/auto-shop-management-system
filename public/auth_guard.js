/* /public/auth_guard.js — Smart redirect (TTL) + shared session promise
   Last Revised: 2025-11-09 */

(function () {
  if (window.__AUTH_GUARD_INSTALLED__) return;
  window.__AUTH_GUARD_INSTALLED__ = true;

  // ---------- route checks ----------
  var p = location.pathname || "/";
  var isLogin = /\/public\/login\.html$/i.test(p);

  // Treat pages with .html, root "/", or extensionless paths as HTML navigations
  var looksHtml = /\.html?$/i.test(p) || p === "/" || !/\.[a-z0-9]+$/i.test(p);
  var isProtected = looksHtml && !isLogin;

  // ---------- tiny helpers ----------
  var REDIR_KEY = "relia.auth.redirected.v2";
  var REDIR_TTL_MS = 2000; // suppress only immediate re-bounce loops

  function getRec() { try { return JSON.parse(sessionStorage.getItem(REDIR_KEY) || "null"); } catch (e) { return null; } }
  function setRec(obj) { try { sessionStorage.setItem(REDIR_KEY, JSON.stringify(obj)); } catch (e) {} }
  function clearRec() { try { sessionStorage.removeItem(REDIR_KEY); } catch (e) {} }

  function goLoginSmart() {
    var next = (location.pathname || "/") + (location.search || "");
    var now = Date.now();
    var rec = getRec();
    var fresh = rec && rec.next === next && (now - rec.t) < REDIR_TTL_MS;
    if (fresh) return; // avoid thrash but never open a door
    setRec({ next: next, t: now });
    location.replace("/public/login.html?next=" + encodeURIComponent(next));
  }

  // ---------- shared session fetch (deduped) ----------
  function getSessionShared() {
    var now = Date.now();
    var cache = window.__SESSION_CACHE__;
    if (cache && cache.p && (now - cache.t) < 1500) return cache.p;

    var prom = fetch("/api/auth.php?action=session", {
      credentials: "same-origin",
      cache: "no-store"
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && d.user) {
          window.Auth = d;
          clearRec(); // logged in -> ensure future redirects work on logout
        }
        try { window.dispatchEvent(new CustomEvent("auth:ready", { detail: d })); } catch (e) {}
        return d;
      })
      .catch(function () { return null; });

    window.__SESSION_CACHE__ = { p: prom, t: now };
    return prom;
  }

  // expose for topbar/pages
  window.__getSessionShared = getSessionShared;

  // ---------- main ----------
  function run() {
    if (!isProtected) return;
    getSessionShared().then(function (sess) {
      if (!sess || !sess.user) goLoginSmart();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
