# softFac

A software factory, organised by [Mastra's definition](https://mastra.ai/articles/what-is-ai-software-factory): work comes in through a defined intake, becomes a tracked work item, and moves through fixed stages, **Intake → Triage → Planning → Building → Review → Done**, with agents doing the work between checkpoints and a person making the decisions at three of them. It builds a web app, checks it with tests written before the code by an agent that is not the builder, has the code read by a separate reviewer, and ships only when a person says so. After that it takes change requests and bug reports as tickets that go through the same stages. You make the decisions; you do not read code.

```
$ bin/factory new --from spec.md --id coverage

Intake  Work item coverage from spec.md: Let a new ward-office clerk check a house application's coverage...

Triage  Agents look for gaps and contradictions; you answer and confirm the requirements
  4 gap-finders found 14 open decisions
  Question 1 of 3: Is a footprint equal to the limit within the limit?
  All 5 requirements confirmed

Planning  Checks written before any code, then a plan for you to approve
  22 scenarios written (3 are the worked examples from the spec)
  The plan: one screen; rules R1-R3 with the exact numbers
  Approve this plan? Press Enter to approve, or type what to change:

Building  One builder; testers who cannot see the code run every check; failures go back
  Round 1: testing 22 scenarios, 4 at a time
  Round 1 result: 22 of 22 pass

Review  A reviewer who did not write the code reads it; then you decide
  0 blocking, 2 advice
  Ship version 1? Press Enter to ship, or type why not:

Done  Shipped as version 1: 22 of 22 checks pass, 3 of 3 must requirements met
  Worked examples from the request: 3 of 3 give the same result
```

## How it works

| Stage | Who does it | Who decides | What comes out |
|---|---|---|---|
| **Intake** | The script | | A work item: the request saved word for word (`seed.txt`). Requests come as a spec file in the format of [`docs/intake.md`](docs/intake.md), typed text, or a ticket |
| **Triage** | Four gap-finder agents and a spec agent | You confirm the requirements | `spec/requirements.yaml`: each requirement marked as yours or as a guess |
| **Planning** | A check writer that never sees the app, then a planner | You approve the plan | `scenarios/`: at least four checks per requirement, written before any code, one per worked example in the spec; `plan/plan.md`: screens and exact rules |
| **Building** | One builder, tester agents, and a plain script between them | | The best build after at most three rounds, with recorded evidence for every check |
| **Review** | A reviewer in its own session, reading the code; the builder fixes blocking findings once | You decide to ship | `review/review.json`: findings, the fix and its re-test, your decision |
| **Done** | The script | | `final/` and `versions/v1`, `evidence.html`, `report.md` |

The coordinator is ordinary code (`src/`), not an agent. It decides the order of work, what each agent may see, and when to stop. Each agent has one job, a fixed folder and fixed permissions, and every session's transcript is kept (`transcripts/`), so the run is its own audit log. Context follows the work item: everything about it lives in its run folder.

### Triage: nothing is built on a guess

- Four reviewers each look for one kind of gap in the request: inputs, error cases, limits, and who the user is.
- A spec agent drafts requirements. Each is marked `origin: human` (the request said it) or `origin: assumed` (it guessed).
- You get at most five questions, the ones that would change the product most. Enter accepts the proposed answer.
- You see every requirement and confirm the list. Only the script can mark a requirement confirmed.

### Planning: checks and a plan before code

- A separate agent writes checks from the confirmed requirements: what a user does, and what must then be true. Each worked example in the spec becomes a check titled "Worked example: …"; these are the acceptance checks.
- Each expectation is `present` or `absent` (exact text, checked by a script) or `judged` (decided by the tester, with proof).
- If the agent cannot say what should happen, the requirement comes back to you as a question.
- A planner then writes the plan in plain words: the screens, the exact logic of every rule with its numbers, what is kept, what is out of scope, and where a builder is likely to go wrong. You approve it or ask for a change (twice at most). The builder follows it.
- Optionally (`heldBackPerRequirement`), a script holds one check per requirement back from the builder. This is off by default.

### Building: the builder never grades its own work

- One builder builds the whole app in one session. It reads the request word for word, your answers, the requirements, the plan and the checks.
- The script builds the app and serves it. A build error is a failed round.
- Tester agents run every check in a real browser. A tester can run one command (the browser tool) and can read only its own empty folder, so it cannot look at the source.
- The script, not the tester, records the final page: text, element tree, screenshot and console.
- A pass needs proof. For a judged check, the tester must quote words from the page, and the script confirms the quote is on the recorded page.
- A check that fails is run once more by a fresh tester before the builder hears about it.
- Failures go back to the builder with the step, what was seen, what was expected, and the evidence files.
- A failure that survives two rounds goes to a fresh builder session with no memory of the earlier attempts.
- Every check is re-run every round. After at most three rounds the best build goes to review, not the last one.

### Review: a second reader, then your decision

- A reviewer that did not write the code reads all of it in its own session, read-only, against the requirements, the plan and the test results: security (user input written into the page as HTML, `eval`, calls to outside addresses, secrets), every rule against its requirement (limits, boundaries, rounding, dates), crashes on empty or odd input, and requirements not done at all.
- A finding is `blocking` only if it can give a user a wrong result, harm them, or leave a requirement unmet; everything else is advice.
- Blocking findings go back to the builder once. Every check is then run again, and the fix is kept only if nothing that passed before now fails.
- You see the test results and the findings and decide: Enter ships, anything else holds it, with your reason recorded. `factory resume` asks again.

### Done

The work item is done when it ships: the build becomes `final/` and `versions/v1`, and the evidence page and report are written. Acceptance is shown separately from the test count: how many of the spec's worked examples give the same result, and whether every `must` requirement has all its checks passing.

### After the first build: tickets

A product is never finished after one build, so the factory keeps a queue. A ticket is a change you want or a bug you found, in your own words.

```
bin/factory ticket <run> "<a change you want, or a bug you found>"
bin/factory work <run>         # works through the queue, oldest first
bin/factory tickets <run>      # what became of each ticket
```

Each ticket goes through the same six stages as a new product, scaled down to the change:

1. **Intake and triage: what does it change?** An agent works out which requirements are added, reworded or removed, or that it is a bug against an existing requirement, or that there is nothing to do. It asks you at most three questions and you confirm the change.
2. **Planning: checks first.** New scenarios are written for the change before it is built. Checks of a reworded or removed requirement are retired.
3. **Run the new checks on the old version.** A check for something not yet built should fail there. For a bug report, if the new check passes, the bug was not reproduced and nothing is changed.
4. **Building: build, then run everything.** The builder makes the change, and every check the product has is run again, old and new.
5. **The gate, then review.** The change goes to review only if its own checks pass and nothing that passed before now fails. A separate reviewer reads it, blocking findings are fixed once (kept only if nothing regresses), and you decide whether it ships as a new version. Otherwise the product stays on its version, and its requirements and checks are put back as they were.

Every scenario ever written stays in use until its requirement changes, so the checks add up: the tenth ticket has to keep the first nine working.

### Widgets: building for a host app

The factory can ship the app as a widget for another app to show, which is how [loompa](https://github.com/bagels-io/loompa) uses it: loompa watches how someone works and proposes an app, the person approves it, and softFac builds it for loompa's Apps section. The hand-off is in [`docs/loompa.md`](docs/loompa.md).

```
bin/factory new --from prd.md --widget             # one work item, by hand
bin/factory worker --url https://<host>            # keep taking the host's approved ideas
```

- **One file.** The built app is packed into a single HTML file with everything inline (`runs/<id>/widget/widget.html`), plus a manifest, a preview picture and the evidence page.
- **Tested as shipped.** In widget mode the testers do not see the dev build: every check runs against the packed file, served the way the host serves it, in a window the size of the widget (400 × 640 by default). What passes is the thing that ships.
- **Saved data.** A widget that must remember something keeps it in the host's database through a three-line helper (`load`, `save`). Each tester gets its own empty store, so a check that edits a setting, reopens the app and expects it to still be there is a real test, and no tester sees another's data.
- **Two settings** (`"widget": { "lockdown": ... }` in `factory.config.json`). `false`, the setting in this repository, was chosen for the hackathon: no sandbox, saved data allowed, and nothing stops the generated code from calling the host as the signed-in user. `true` ships and tests a sandboxed widget instead: scripts and forms only, under a content security policy that lets nothing load from anywhere, with no saved data; a script scan of the source says whether the code even tries.
- **Strict when nobody is watching.** The worker accepts proposals automatically, so the ship gate is automatic too: a failing check, an unmet must requirement or an unfixed blocking review finding holds the build, and the host is told why.
- **Live stages.** While it works, the worker posts the six stages and the check counts to the host, so the host can show the real state of the build.
- **Its own illustration.** The last step of building draws the picture for the app's tile: an SVG drawn by an agent in the host's design language (`template-widget/art-style.md`: a fixed palette, paper cards, one gold-foil accent, no text), not a generated image. A script checks it is plain, safe SVG; the agent then looks at its own drawing rendered and may correct it once.

### Evidence pages

Every build and every ticket leaves one self-contained HTML page (`evidence.html`) for someone who was not there: what was asked, what you decided, what changed, and for every check its steps, its verdict, who decided it, the quoted proof and the page as the script recorded it. For a ticket it also shows each new check before and after the change, and every earlier check run again. The page is generated from the run's files; no agent writes it.

### Dashboard

```
bin/factory dashboard            # then open http://127.0.0.1:4400
```

A live view of every product the factory is building, organised the way factory dashboards such as [Warp's](https://docs.warp.dev/factories/factory-dashboard/) and [Mastra's](https://factory.mastra.ai/configure/boards-and-rules) are:

| Page | Answers |
|---|---|
| Overview | What is happening now (the work item in progress, its stations and the agents on it), what needs you, three health numbers, and each requirement with its checks |
| Work | Every work item on a board with one column per stage: Intake, Triage, Planning, Building, Review, Done. Open one for the request, the decisions, what it changes and its rounds |
| Checks | Every check grouped by requirement, failures first, with filters and the recorded screenshot |
| Agents | Who is working, the tool and model of each step, and every session with its time, tokens or cost |

It follows Vercel's [Geist design system](https://vercel.com/geist) strictly: its colour tokens, type scale, materials, and the Badge, Status Dot, Tabs, Table and Button rules, with the Geist fonts (SIL OFL) in `dashboard/fonts/`. It only reads the run folders, so it can be opened and closed while the factory works. Light and dark themes.

## What is borrowed and what is ours

The skeleton is published work, and we say so.

| Part | Source | What we changed |
|---|---|---|
| Builder and separate evaluator in rounds | [Anthropic, harness design for long-running apps](https://www.anthropic.com/engineering/harness-design-long-running-apps) | Nothing |
| Scenarios, not code review, decide what ships | [StrongDM's software factory](https://factory.strongdm.ai/) | Written before any code, from requirements a person confirmed. Holding some back from the builder is optional and off by default |
| A queue of tickets on an existing product | [OpenAI Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/), [Stripe Minions](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents) | Each ticket gets its own questions and checks first; all earlier checks are the gate |
| Reproduce a bug before fixing it | [Cloudflare's Astro triage factory](https://blog.cloudflare.com/astro-issue-triage/) | The reproduction is a scenario that must fail on the old version |
| Evidence handed to the person who approves | [Symphony's review packet](https://openai.com/index/open-source-codex-orchestration-symphony/) | One page per build and per ticket, generated by the script |
| Asking before building | [ClarifyGPT](https://arxiv.org/abs/2310.10996), [TiCoder](https://arxiv.org/abs/2404.10100) | Every guess is marked, and the build waits for a person |
| Specialist reviewers | [Porter et al., 1995](https://doi.org/10.1109/32.391380) | Used on the idea, before requirements exist |
| Evidence checked by a script | [JoyFrontBench](https://arxiv.org/abs/2611.14952) | Used inside a build loop, not only for scoring |
| Three rounds, fresh session for stuck bugs | [Repair-loop study](https://arxiv.org/abs/2607.05197), [ICML 2026](https://icml.cc/virtual/2026/77879) | Adapted from single functions to a whole app |

Two things are ours: the build waits on a person's decisions about what the factory had to assume, and the factory measures its own tester.

What it does not have, compared with the factories companies run: agents working in parallel on separate tasks, cloud sandboxes, a code-review agent, deployment, and feedback from production. Unread code is known to degrade over many changes; the checks here guard behaviour, not code quality.

## Benchmark: E2EDev

[E2EDev](https://github.com/SCUNLP/E2EDev) (ACL 2026) scores apps built from written requirements with its own browser tests. We run softFac and a single builder on 10 of its 46 projects, with the same model as the paper's table, and score both with E2EDev's own test runner. Everything needed to repeat it on another computer is in [bench/e2edev/README.md](bench/e2edev/README.md).

## Two measurements

```
bin/factory baseline <run>          # the same idea, one builder, no factory, scored by the same tester
bin/factory plant <run> --bugs 5    # plant bugs in the shipped build and count how many the tester catches
```

The baseline says whether the factory is worth having. The planted-bug count says how far to trust a pass. Browser-testing agents are the weakest part of any setup like this ([WebTestBench](https://arxiv.org/abs/2603.25226)), so we measure ours.

## Run it

Needs macOS or Linux (on Windows, use WSL), Node 24 or newer, Google Chrome, and [Claude Code](https://claude.com/claude-code) signed in. Agents run as headless Claude Code sessions, so no API key is needed.

```
npm install
bin/factory new "<your idea>"            # asks its questions in the terminal
bin/factory resume <run>                 # continue a run that stopped
bin/factory new "<idea>" --yes           # rehearsal: accept every proposal (the report says no person confirmed)
bin/factory new "<idea>" --stack static  # plain HTML, JS and CSS instead of Vite + React
```

To try another model for one run without editing the config: `SOFTFAC_MODELS='{"default":"claude-haiku-4-5"}' bin/factory new "<idea>"`.

Settings are in `factory.config.json`: the model for each step, the number of rounds, how many testers run at once, and whether to hold scenarios back from the builder (`heldBackPerRequirement`, off by default).

### Choosing a model and a tool for each stage

```json
"models": {
  "default": "claude-opus-5-5",
  "triage_find_gaps": null,
  "triage_write_requirements": null,
  "planning_write_checks": null,
  "planning_write_plan": null,
  "building_build_and_fix": null,
  "building_test_in_browser": null,
  "building_draw_art": null,
  "review_read_code": null,
  "extra_plant_bugs": null
}
```

| Setting | Agents it controls |
|---|---|
| `triage_find_gaps` | The four reviewers that find what the request leaves undecided |
| `triage_write_requirements` | The agent that drafts the requirements and the questions for you |
| `planning_write_checks` | The agent that writes the checks before any code exists |
| `planning_write_plan` | The planner that writes the plan you approve |
| `building_build_and_fix` | The builder, its fix rounds, the review fix, and the solo builder in `baseline` |
| `building_test_in_browser` | The testers that run each check in a browser |
| `building_draw_art` | The illustrator that draws a widget's tile picture |
| `review_read_code` | The reviewer that reads the finished code |
| `extra_plant_bugs` | The agent that plants bugs for `plant` |

The older names (`step1_find_gaps` and so on) are still accepted.

`null` means "use `default`". A plain model name runs on Claude Code. Put a tool name in front to use another agent tool:

- `claude-sonnet-5-5` or `claude:claude-sonnet-5-5`: Claude Code
- `agy:gemini-4-neon-high`: [Antigravity CLI](https://antigravity.google/docs/cli/headless) (run `agy models` for the list)

Each tool gets the same limits: a tester may run only the browser tool and read only its own folder, and anything else is refused without asking. Antigravity reports tokens, not cost, so its agents show "not reported" in the report. Adding another tool is one entry in `RUNNERS` in `src/agent.ts`.

For one run only, without editing the file: `SOFTFAC_MODELS='{"building_test_in_browser":"agy:gemini-4-neon-high"}' bin/factory new "<idea>"`.

## What a run leaves behind

```
runs/<id>/
  seed.txt                  intake: the request, exactly as it arrived
  spec/                     triage: open decisions, your answers, the confirmed requirements
  scenarios/                planning: every check in use, plus retired ones
  plan/plan.md              planning: the plan you approved
  rounds/<n>/snapshot/      the code exactly as it was tested
  rounds/<n>/results/       per scenario and attempt: page.txt, snapshot.yml, screenshot.png, console.txt, verdict.yaml
  review/                   review: the code as read, the findings, the fix and its re-test, your decision
  final/                    done: the version in use now
  widget/                   widget runs: widget.html (the one file that ships), manifest.json, art.svg (its tile
                            illustration), preview.png, evidence.html
  versions/v1, v2, ...      every shipped version
  tickets/T001/             one ticket: the request, your answers, the change, its rounds and its evidence page
  transcripts/              everything every agent did
  report.md                 the numbers, all counted by the script
  evidence.html             the first build on one page
```

## Limits

- Products are single-page web apps with no backend: Vite + React + TypeScript by default, or plain HTML, JS and CSS. That keeps every test independent and every result checkable.
- The builder's file tools are confined to its folder, but its shell is not. After each session the script goes through every command the builder ran and reports any that reached for test results or other files it was not given.
- Checks that need judgement still rest on an agent. The quote rule and the re-run reduce wrong verdicts; they do not remove them.
- The questions, the plan approval and the ship decision only help when a person answers. With `--yes` the factory accepts its own proposals, and the report says nobody confirmed them.
- The reviewer reads code; it does not run it. Its findings are an agent's opinion, which is why a fix is kept only if every check still passes, and why a person decides.
