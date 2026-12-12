/**
 * The page E1 serves: it pairs the browser and says so. The interface
 * itself comes in E3 (docs/web.md). No inline script or style, so the
 * Content-Security-Policy can allow only this server's own files.
 */
export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Grafeno Agent</title>
<link rel="stylesheet" href="/app.css">
<script src="/app.js" defer></script>
</head>
<body>
<main>
<h1>Grafeno Agent</h1>
<p id="status" role="status" aria-live="polite">Checking this browser…</p>
</main>
</body>
</html>
`;

export const PAGE_CSS = `:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; display: grid; place-items: center; min-height: 100vh; }
main { max-width: 36rem; padding: 2rem; }
h1 { font-size: 1.5rem; margin: 0 0 1rem; }
p { line-height: 1.5; }
code { font-family: ui-monospace, monospace; }
`;

export const PAGE_SCRIPT = `"use strict";
const status = document.getElementById("status");
const say = (text) => { status.textContent = text; };
async function check() {
  const code = new URLSearchParams(location.hash.slice(1)).get("pair");
  if (code) {
    // The code leaves the address bar and the history at once.
    history.replaceState(null, "", location.pathname);
    const paired = await fetch("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!paired.ok) {
      say((await paired.json()).error);
      return;
    }
  }
  const me = await fetch("/api/me");
  if (me.ok) {
    const { device } = await me.json();
    say("This browser is paired with Grafeno Agent (" + device.name + "). The interface itself comes in the next stages.");
  } else {
    say("This browser is not paired. Run grafeno-agent web on this computer and open the link it gives.");
  }
}
const run = () => {
  check().catch(() => {
    say("Grafeno Agent's web server did not answer. Start it with grafeno-agent web.");
  });
};
run();
// A link opened in a tab already on this page changes only the fragment: no new load.
window.addEventListener("hashchange", run);
`;
