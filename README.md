# softFac

A software factory. You type an idea and answer a few questions. It builds a web app and checks it with tests that were written before the code, by an agent that is not the builder. After that it takes change requests and bug reports as tickets, and ships a change only when every earlier check still passes. You make the decisions; you do not read code.

```
$ bin/factory new "A library late fee checker. I type the due date of a book and it tells me
                   if the book is overdue and how much I owe. 50 yen per day, never more than 1000 yen."

Step 1  Requirements
  4 gap-finders found 20 open decisions
  Draft: 8 requirements, 3 from your words, 5 assumed
  Question 1 of 5: If the due date is the 10th and today is the 11th, is that 1 day late?
  ...
  All 8 requirements confirmed

Step 2  Scenarios
  38 scenarios (11 happy, 18 edge, 9 negative)

Step 3  Build, test, fix
  Round 1: the builder is building the whole app (it sees all 38 scenarios)
  Round 1: testing 38 scenarios, 4 at a time
  ...
  Shipped round 1 as version 1: 38 of 38 scenarios pass, 5 of 5 "must" requirements met

$ bin/factory ticket latefee "Also show the date the fee reaches the 1000 yen cap." --work

Ticket T001  Also show the date the fee reaches the 1000 yen cap.
  + new [should] (yours)   When the book is overdue but under the cap, the app shall show ...
  4 new check(s) for this ticket
  Before the change: 4 of 4 fail, as a check for something not yet built should
  Round 1: the builder is making the change (42 checks in all: 4 new, 38 from before)
  Shipped as version 2: 4 of 4 new checks pass, 38 of 38 earlier checks still pass
```

## How it works

| Step | Who does it | What comes out |
|---|---|---|
| 1. Requirements | Four gap-finder agents, a spec agent, and you | `spec/requirements.yaml`: each requirement marked as yours or as a guess, all confirmed by you |
| 2. Scenarios | A scenario agent that never sees the app | `scenarios/`: at least four checks per requirement, written before any code exists |
| 3. Build, test, fix | One builder agent, tester agents, and a plain script between them | `final/`: the best build, with recorded evidence for every check |

The coordinator is ordinary code (`src/`), not an agent. It decides the order of work, what each agent may see, and when to stop.

### Step 1: nothing is built on a guess

- Four reviewers each look for one kind of gap in your idea: inputs, error cases, limits, and who the user is.
- A spec agent drafts requirements. Each is marked `origin: human` (you said it) or `origin: assumed` (it guessed).
- You get at most five questions, the ones that would change the product most. Enter accepts the proposed answer.
- You see every requirement and confirm the list. Only the script can mark a requirement confirmed.

### Step 2: checks come before code

- A separate agent writes scenarios from the confirmed requirements: what a user does, and what must then be true.
- Each expectation is `present` or `absent` (exact text, checked by a script) or `judged` (decided by the tester, with proof).
- Optionally (`heldBackPerRequirement`), a script holds one scenario per requirement back from the builder, to show it built to the requirement and not to the examples. This is off by default.
- If the agent cannot say what should happen, the requirement comes back to you as a question.

### Step 3: the builder never grades its own work

- One builder builds the whole app in one session. It reads your exact words, your answers, the requirements and the scenarios it is allowed to see.
- The script builds the app and serves it. A build error is a failed round.
- Tester agents run every scenario in a real browser. A tester can run one command (the browser tool) and can read only its own empty folder, so it cannot look at the source.
- The script, not the tester, records the final page: text, element tree, screenshot and console.
- A pass needs proof. For a judged check, the tester must quote words from the page, and the script confirms the quote is on the recorded page.
- A scenario that fails is run once more by a fresh tester before the builder hears about it.
- Failures go back to the builder with the step, what was seen, what was expected, and the evidence files.
- A failure that survives two rounds goes to a fresh builder session with no memory of the earlier attempts.
- Every scenario is re-run every round. After at most three rounds the best build ships, not the last one.
- Done means every `must` requirement has all its scenarios passing.

### After the first build: tickets

A product is never finished after one build, so the factory keeps a queue. A ticket is a change you want or a bug you found, in your own words.

```
bin/factory ticket <run> "<a change you want, or a bug you found>"
bin/factory work <run>         # works through the queue, oldest first
bin/factory tickets <run>      # what became of each ticket
```

Each ticket goes through the same stations as a new product, scaled down to the change:

1. **What does it change?** An agent works out which requirements are added, reworded or removed, or that it is a bug against an existing requirement, or that there is nothing to do. It asks you at most three questions and you confirm the change.
2. **Checks first.** New scenarios are written for the change before it is built. Checks of a reworded or removed requirement are retired.
3. **Run the new checks on the old version.** A check for something not yet built should fail there. For a bug report, if the new check passes, the bug was not reproduced and nothing is changed.
4. **Build, then run everything.** The builder makes the change, and every check the product has is run again, old and new.
5. **The gate.** The change ships as a new version only if its own checks pass and nothing that passed before now fails. Otherwise the product stays on its version, and its requirements and checks are put back as they were.

Every scenario ever written stays in use until its requirement changes, so the checks add up: the tenth ticket has to keep the first nine working.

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
| Work | Every work item on a board: the first build and each ticket, from Queued to Shipped or Not Shipped. Open one for the request, the decisions, what it changes and its rounds |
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

### Choosing a model and a tool for each step

```json
"models": {
  "default": "claude-opus-5-5",
  "step1_find_gaps": null,
  "step1_write_requirements": null,
  "step2_write_scenarios": null,
  "step3_build_and_fix": null,
  "step3_test_in_browser": null,
  "extra_plant_bugs": null
}
```

| Setting | Agents it controls |
|---|---|
| `step1_find_gaps` | The four reviewers that find what your idea leaves undecided |
| `step1_write_requirements` | The agent that drafts the requirements and the questions for you |
| `step2_write_scenarios` | The agent that writes the checks before any code exists |
| `step3_build_and_fix` | The builder, its fix rounds, and the solo builder in `baseline` |
| `step3_test_in_browser` | The testers that run each scenario in a browser |
| `extra_plant_bugs` | The agent that plants bugs for `plant` |

`null` means "use `default`". A plain model name runs on Claude Code. Put a tool name in front to use another agent tool:

- `claude-sonnet-5-5` or `claude:claude-sonnet-5-5`: Claude Code
- `agy:gemini-4-neon-high`: [Antigravity CLI](https://antigravity.google/docs/cli/headless) (run `agy models` for the list)

Each tool gets the same limits: a tester may run only the browser tool and read only its own folder, and anything else is refused without asking. Antigravity reports tokens, not cost, so its agents show "not reported" in the report. Adding another tool is one entry in `RUNNERS` in `src/agent.ts`.

For one run only, without editing the file: `SOFTFAC_MODELS='{"step3_test_in_browser":"agy:gemini-4-neon-high"}' bin/factory new "<idea>"`.

## What a run leaves behind

```
runs/<id>/
  seed.txt                  your idea, exactly as typed
  spec/                     open decisions, your answers, the confirmed requirements
  scenarios/                every scenario in use, plus retired ones
  rounds/<n>/snapshot/      the code exactly as it was tested
  rounds/<n>/results/       per scenario and attempt: page.txt, snapshot.yml, screenshot.png, console.txt, verdict.yaml
  final/                    the version in use now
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
- The questions step only helps when a person answers. With `--yes` the factory builds on its own guesses.
