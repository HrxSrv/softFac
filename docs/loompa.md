# Building for loompa

[loompa](https://github.com/bagels-io/loompa) watches how someone works, proposes a small app, and the person approves it. softFac is the factory behind "Approve": it takes the approved idea's PRD and hands back a tested widget for loompa's Apps section.

```
loompa                               softFac                                   loompa
screenshots → notes → idea + PRD     Intake → Triage → Planning →              Apps: the widget in a
              person clicks Approve  Building → Review → Done                  sandboxed iframe
                        │                     ▲        │                             ▲
                        └── GET  /api/factory/next ────┘                             │
                            POST /api/factory/jobs/<id>/status   (each stage, live)  │
                            POST /api/factory/jobs/<id>/result   (widget + manifest) ┘
```

The factory runs wherever a coding agent is signed in (a laptop is fine) and makes every call itself, so loompa's server never needs to reach it.

```sh
bin/factory worker --url https://<loompa host> --token <FACTORY_TOKEN>
```

## What loompa needs to add

Three routes, all checking `Authorization: Bearer <FACTORY_TOKEN>`, and one page change.

### 1. `GET /api/factory/next`

The oldest approved idea that has no build yet. Mark it as building when you return it. `204` when nothing is waiting.

```json
{ "job": {
    "id": 12,
    "name": "Permit checker",
    "blurb": "Checks a building permit application against the zoning limits and drafts the letter.",
    "prd": "## Problem\n...\n## Acceptance checks\n1. ...",
    "evidence": [{ "id": 301, "url": "/api/captures/301/image" }]
} }
```

`prd` is the idea's Markdown PRD as it is. `evidence` is optional.

### 2. `POST /api/factory/jobs/<id>/status`

Sent whenever something changes, at most every 3 seconds. Render `stages` in the Factory panel: these are the real stages, not a progress bar.

```json
{ "stage": "Building", "state": "running", "detail": "Round 1 of 3",
  "stages": [
    { "name": "Intake",   "state": "done",    "detail": "loompa" },
    { "name": "Triage",   "state": "done",    "detail": "9 requirements" },
    { "name": "Planning", "state": "done",    "detail": "47 checks · plan approved" },
    { "name": "Building", "state": "running", "detail": "Round 1 of 3" },
    { "name": "Review",   "state": "waiting", "detail": "" },
    { "name": "Done",     "state": "waiting", "detail": "" } ],
  "checks": { "total": 47, "passed": 31, "failed": 0 },
  "agents": ["Tester · S-R3-02", "Tester · S-R3-03"],
  "updated_at": "2026-12-05T07:10:02.000Z" }
```

`state` is `waiting`, `running`, `done`, `stopped`, `failed` or `skipped`.

### 3. `POST /api/factory/jobs/<id>/result`

Once, at the end. Either the widget:

```json
{ "ok": true,
  "manifest": { "id": "loompa-12", "name": "Permit checker", "description": "...", "version": 1,
                "bytes": 231004,
                "embed": { "sandbox": "allow-scripts allow-forms", "csp": "default-src 'none'; ...",
                           "width": 400, "height": 640, "min_width": 320, "reports_height": true },
                "checks": { "total": 47, "passed": 47 },
                "acceptance": { "total": 3, "passed": 3 },
                "requirements": [{ "id": "R1", "priority": "must", "statement": "..." }],
                "review": { "decision": "ship", "blocking": 0, "advice": 1, "fix_kept": null },
                "scan": { "forbidden_uses_found": 0, "items": [] } },
  "widget_html": "<!doctype html>...",
  "evidence_html": "<!doctype html>...",
  "preview_png_base64": "iVBORw0..." }
```

or an honest failure, which the Factory panel should show as it is:

```json
{ "ok": false, "reason": "held at review: automatic gate: 2 check(s) fail", "evidence_html": "..." }
```

Store `widget_html`, the manifest and `evidence_html` with the idea. `evidence_html` is one self-contained page: every check, its screenshot and what the tester saw. Link it from the app's card ("How we know it works").

### 4. Showing the widget

Serve the stored HTML from its own route with the lock-down header, and frame it:

```ts
// GET /api/apps/<id>/widget
return new Response(widgetHtml, { headers: {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": `sandbox ${manifest.embed.sandbox}; ${manifest.embed.csp}`,
} });
```

```html
<iframe src="/api/apps/12/widget" title="Permit checker" sandbox="allow-scripts allow-forms"
        style="width:100%; max-width:480px; height:640px; border:0"></iframe>
```

The widget tells its frame how tall its content is, so the card can fit it:

```js
addEventListener("message", (e) => {
  const frame = [...document.querySelectorAll("iframe")].find((f) => f.contentWindow === e.source);
  if (frame && e.data?.source === "softfac-widget" && e.data.type === "height") frame.style.height = e.data.height + "px";
});
```

Never add `allow-same-origin` to the sandbox: without it the generated code has no cookies, no storage and no way to call loompa's own routes as the signed-in user.

## What the widget is

- **One HTML file**, everything inline (about 200 to 300 KB): no other files to host.
- **Locked down twice**: the sandbox (scripts and forms only) and a content security policy that lets nothing load from anywhere. A network call, `eval`, storage or a popup is refused by the browser, not by a promise.
- **Tested as shipped**: the factory's testers run every check against this exact file, served with the same header, in a 400 × 640 window. The app is never tested in one form and shipped in another.
- **Looks at home**: built on a small design kit that uses loompa's own colour tokens and radius (`template-widget/src/index.css`).
- **Fits 320 to 480 px wide**, one column, grows downward.

## What the PRD should contain

The factory keeps the PRD word for word and every agent reads it, so exact numbers and wording matter more than length.

- **The rules, with numbers**, and which side of a limit counts ("a value exactly at a limit passes").
- **Exact wording** of anything the app must show or write (a letter template, item wording), in quotes or a code block.
- **Acceptance checks: concrete inputs and the expected result**, taken from what the person actually did. Each becomes a check the widget must pass, reported separately as "acceptance: 3 of 3". Hold one case back if you want to try the widget on something the factory never saw.
- **Only what a browser-only app can do**: no logins, no calls to other systems. The person types the inputs in.

## Who decides what

| Decision | In loompa today | In the factory |
|---|---|---|
| Is this worth building? | The person approves the idea | Triage records the PRD as the request |
| Open questions in the PRD | (not shown) | Triage proposes an answer and marks the requirement "assumed"; the evidence page lists each one |
| The plan | (not shown) | Planning writes it; accepted automatically |
| Ship it? | (not shown) | Automatic and strict: any failing check, unmet must requirement or unfixed blocking review finding holds it, and the result says why |

Run by hand (`bin/factory new --from prd.md --widget`), the same three decisions are asked in the terminal.

## Without the worker

On one machine, the command line does the same and leaves the result in `runs/<id>/widget/` (`widget.html`, `manifest.json`, `preview.png`, `evidence.html`):

```sh
bin/factory new --from prd.md --id permit-checker --widget --yes --name "Permit checker" --description "..."
```
