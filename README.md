# softFac

A software factory. You type an idea and answer a few questions. It builds a web app and checks the app with tests the builder did not write and partly never saw. You make the decisions; you do not read code.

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
  38 scenarios (11 happy, 18 edge, 9 negative); 8 hidden from the builder, one per requirement

Step 3  Build, test, fix
  Round 1: the builder is building the whole app (it sees 30 of 38 scenarios)
  Round 1: testing 38 scenarios, 4 at a time
  ...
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
- A script picks one scenario per requirement at random and holds it back from the builder.
- If the agent cannot say what should happen, the requirement comes back to you as a question.

### Step 3: the builder never grades its own work

- One builder builds the whole app in one session. It reads your exact words, your answers, the requirements and the scenarios it is allowed to see.
- The script builds the app and serves it. A build error is a failed round.
- Tester agents run every scenario in a real browser. A tester can run one command (the browser tool) and can read only its own empty folder, so it cannot look at the source.
- The script, not the tester, records the final page: text, element tree, screenshot and console.
- A pass needs proof. For a judged check, the tester must quote words from the page, and the script confirms the quote is on the recorded page.
- A scenario that fails is run once more by a fresh tester before the builder hears about it.
- Failures go back to the builder with the step, what was seen, what was expected, and the evidence files. A held-back scenario that fails is shown in full.
- A failure that survives two rounds goes to a fresh builder session with no memory of the earlier attempts.
- Every scenario is re-run every round. After at most three rounds the best build ships, not the last one.
- Done means every `must` requirement has all its scenarios passing.

## What is borrowed and what is ours

The skeleton is published work, and we say so.

| Part | Source | What we changed |
|---|---|---|
| Builder and separate evaluator in rounds | [Anthropic, harness design for long-running apps](https://www.anthropic.com/engineering/harness-design-long-running-apps) | Nothing |
| Scenarios the builder does not see | [StrongDM's software factory](https://factory.strongdm.ai/) | Written before any code, from requirements a person confirmed; one held back per requirement |
| Asking before building | [ClarifyGPT](https://arxiv.org/abs/2310.10996), [TiCoder](https://arxiv.org/abs/2404.10100) | Every guess is marked, and the build waits for a person |
| Specialist reviewers | [Porter et al., 1995](https://doi.org/10.1109/32.391380) | Used on the idea, before requirements exist |
| Evidence checked by a script | [JoyFrontBench](https://arxiv.org/abs/2611.14952) | Used inside a build loop, not only for scoring |
| Three rounds, fresh session for stuck bugs | [Repair-loop study](https://arxiv.org/abs/2607.05197), [ICML 2026](https://icml.cc/virtual/2026/77879) | Adapted from single functions to a whole app |

Two things are ours: the build waits on a person's decisions about what the factory had to assume, and the factory measures its own tester.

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

Settings are in `factory.config.json`: the model per agent, the number of rounds, and how many testers run at once.

## What a run leaves behind

```
runs/<id>/
  seed.txt                  your idea, exactly as typed
  spec/                     open decisions, your answers, the confirmed requirements
  scenarios/visible|hidden  every scenario; hidden ones are copied in when the run ends
  rounds/<n>/snapshot/      the code exactly as it was tested
  rounds/<n>/results/       per scenario and attempt: page.txt, snapshot.yml, screenshot.png, console.txt, verdict.yaml
  final/                    the shipped app
  transcripts/              everything every agent did
  report.md                 the numbers, all counted by the script
```

## Limits

- Products are single-page web apps with no backend: Vite + React + TypeScript by default, or plain HTML, JS and CSS. That keeps every test independent and every result checkable.
- The builder's file tools are confined to its folder, but its shell is not. The script reads the builder's transcript after each session and reports any command that reached for held-back scenarios or test results.
- Checks that need judgement still rest on an agent. The quote rule and the re-run reduce wrong verdicts; they do not remove them.
- The questions step only helps when a person answers. With `--yes` the factory builds on its own guesses.
