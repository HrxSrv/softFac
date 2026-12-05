# Building for loompa

[loompa](https://github.com/bagels-io/loompa) watches how someone works, proposes a small app, and the person approves it. softFac is the factory behind "Approve": it takes the approved idea's PRD and hands back a tested widget for loompa's Apps section.

```
loompa                               softFac                                   loompa
screenshots → notes → idea + PRD     Intake → Triage → Planning →              Apps: the widget in an
              person clicks Approve  Building → Review → Done                  iframe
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

Three routes for the factory, all checking `Authorization: Bearer <FACTORY_TOKEN>`, one route that serves a widget, and one that keeps an app's saved data.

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
                "embed": { "locked": false, "width": 400, "height": 640, "min_width": 320, "reports_height": true },
                "uses_saved_data": true,
                "checks": { "total": 47, "passed": 47 },
                "acceptance": { "total": 3, "passed": 3 },
                "requirements": [{ "id": "R1", "priority": "must", "statement": "..." }],
                "review": { "decision": "ship", "blocking": 0, "advice": 1, "fix_kept": null },
                "scan": { "forbidden_uses_found": 0, "items": [] } },
  "widget_html": "<!doctype html>...",
  "art_svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 320 200\">...</svg>",
  "preview_png_base64": "iVBORw0..." }
```

`art_svg` is the app's illustration for its tile (see "The tile illustration" below); it can be null.

or an honest failure, which the Factory panel should show as it is:

```json
{ "ok": false, "reason": "held at review: automatic gate: 2 check(s) fail" }
```

### 3b. `POST /api/factory/jobs/<id>/evidence`

Right after the result, with the evidence page as the body (`content-type: text/html`). It is one self-contained page: every check, its screenshot and what the tester saw, a few megabytes. It is sent on its own so a host that cannot take a body that large still gets the widget. Link it from the app's card ("How it was checked").

### 4. Showing the widget

Serve the stored HTML at `/api/apps/<id>/widget` and frame that address. Use this exact shape of address, and do not use `srcdoc`: the widget reaches its saved data at `data/<key>` next to its own address.

```ts
// GET /api/apps/<id>/widget
return new Response(widgetHtml, { headers: { "content-type": "text/html; charset=utf-8" } });
```

```html
<iframe src="/api/apps/12/widget" title="Permit checker" style="width:100%; max-width:480px; height:640px; border:0"></iframe>
```

The widget tells its frame how tall its content is, so the card can fit it. It says so whenever its size changes, and answers `{ source: "softfac-host", type: "height?" }` posted to it:

```js
addEventListener("message", (e) => {
  const frame = [...document.querySelectorAll("iframe")].find((f) => f.contentWindow === e.source);
  if (frame && e.data?.source === "softfac-widget" && e.data.type === "height") frame.style.height = e.data.height + "px";
});
```

### 5. Saved data for apps

An app that has to remember something (an edited rules table, a history) keeps it in loompa's database, one row per app, user and key. The widget calls these with the signed-in user's session:

| Call | Body | Answer |
|---|---|---|
| `GET /api/apps/<id>/data/<key>` | | `200 { "value": ... }`, or `404` when nothing is saved |
| `PUT /api/apps/<id>/data/<key>` | `{ "value": ... }` (any JSON) | `200 {}` |
| `DELETE /api/apps/<id>/data/<key>` | | `200 {}` |

`manifest.uses_saved_data` says whether this widget calls them.

### Tables

One way to store all of the above (SQLite):

```sql
-- One build per approved idea. Its id is the job id the factory uses.
CREATE TABLE builds (
  id INTEGER PRIMARY KEY,
  idea_id INTEGER NOT NULL REFERENCES ideas(id),
  user_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',      -- queued | building | done | failed
  stages TEXT NOT NULL DEFAULT '[]',          -- the latest status post, as JSON
  checks TEXT NOT NULL DEFAULT 'null',
  reason TEXT NOT NULL DEFAULT '',            -- why it was not published
  manifest TEXT NOT NULL DEFAULT '',
  widget_html TEXT NOT NULL DEFAULT '',
  evidence_html TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- What each app has saved for each user.
CREATE TABLE app_data (
  build_id INTEGER NOT NULL REFERENCES builds(id),
  user_email TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (build_id, user_email, key)
);
```

Approving an idea inserts a `queued` build; `/api/factory/next` hands out the oldest one; the Apps section lists builds that are `done`.

## Running the factory in the cloud

The worker runs on any machine that has:

- Node 24 or newer, git, and Google Chrome (or `npx playwright-cli install-browser`);
- a coding agent's command line, signed in: [Claude Code](https://claude.com/claude-code) (an account sign-in or an API key), or Antigravity (`agy`), set per stage in `factory.config.json`.

```sh
git clone https://github.com/HrxSrv/softFac && cd softFac && npm install
bin/factory worker --url https://<loompa host> --token <FACTORY_TOKEN>
# to keep it running: pm2 start "bin/factory worker --url ... --token ..." --name softfac-worker
```

On a small machine, lower `"testers"` in `factory.config.json` (each tester is one headless browser; the default is 4) and `"minScenariosPerRequirement"` (default 4) to trade checks for speed. A build of a small app took 8 to 15 minutes on a laptop with 4 testers.

It makes no difference to loompa where the worker runs: a laptop today, a server tomorrow. The apps, their saved data and the evidence live in loompa's database either way. The worker's own `runs/` folder keeps the full record of each build (every agent's transcript, every screenshot).

## What the widget is

- **One HTML file**, everything inline (about 200 to 300 KB): nothing else to host.
- **Tested as shipped**: the factory's testers run every check against this exact file, in a 400 × 640 window, each tester with its own empty saved data. The app is never tested in one form and shipped in another.
- **Looks at home**: built on a small design kit that uses loompa's own colour tokens and radius (`template-widget/src/index.css`).
- **Fits 320 to 480 px wide**, one column, grows downward.
- **Not sandboxed in this setting.** `"lockdown": false` in `factory.config.json` is the hackathon setting: the widget runs same-origin so it can save data, and nothing stops its code from calling loompa's other routes as the signed-in user. With `"lockdown": true` the factory ships and tests a sandboxed widget instead (scripts and forms only, a content security policy that lets nothing load, no saved data): `manifest.embed` then carries the `sandbox` and `csp` values to serve it with.

## The tile illustration

As the last step of building, an illustrator agent draws a small picture that stands for the app in the library: an SVG, 320 by 200, drawn by hand in loompa's own design language rather than generated as an image. The design language is written down in `template-widget/art-style.md`: the cream surface and soft orange glow of loompa's pages, pale grey paper cards with marks in soft grey like the document in loompa's icon, a fixed palette, and exactly one gold-foil accent on a corner. It forbids text, people, gradients (other than the glow) and anything outside the palette, so every app's picture belongs to one family.

- A script checks the drawing before it ships: only basic shape elements, no scripts, styles, links, images or outside references, a size limit, and the fixed canvas. A drawing that fails goes back to the agent with the reason, twice at most; if it never passes, the app ships without art.
- The agent then sees its own drawing rendered and may correct it once.
- Show it as an image (`<img src="/api/apps/<id>/art">`), never inline in the page: it is generated content.
- `bin/factory art <run>` draws it again.

## What the PRD should contain

The factory keeps the PRD word for word and every agent reads it, so exact numbers and wording matter more than length.

- **The rules, with numbers**, and which side of a limit counts ("a value exactly at a limit passes").
- **Exact wording** of anything the app must show or write (a letter template, item wording), in quotes or a code block.
- **Acceptance checks: concrete inputs and the expected result**, taken from what the person actually did. Each becomes a check the widget must pass, reported separately as "acceptance: 3 of 3". Hold one case back if you want to try the widget on something the factory never saw.
- **Only what a small app can do**: no logins, no calls to other systems. The person types the inputs in. It can remember things (say what must be kept).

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
