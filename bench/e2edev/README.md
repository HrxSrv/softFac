# Testing softFac on the E2EDev benchmark

This folder holds everything needed to test softFac on [E2EDev](https://github.com/SCUNLP/E2EDev) on another computer and compare the result with the numbers published in the E2EDev paper.

## What E2EDev is

E2EDev ([paper](https://arxiv.org/abs/2510.14509), ACL 2026) is a benchmark of 46 small web apps in plain HTML, JavaScript and CSS. Each project comes with:

- `prompt.txt`: a summary and a numbered list of fine-grained requirements. Every system in the paper was given this text.
- `requirment_with_tests.json`: behaviour tests for each requirement, written in Gherkin with Selenium steps. 703 tests in all.
- A reference app the tests were written against.

E2EDev's own runner (`run_behave_test.py`) runs every test against a built app in Chrome, and `Metrics/effectiveness.py` turns the results into three scores, each averaged over projects:

| Score | Meaning |
|---|---|
| Req. Acc | Share of requirements whose tests all pass |
| Test Acc | Share of tests that pass |
| Balanced | 0.6 × Req. Acc + 0.4 × Test Acc |

## What we run

- **Projects:** 10 of the 46 (46 requirements, 110 tests), picked at random with a fixed seed before any run. The list and how it was picked are in [projects.json](projects.json).
- **Two systems on each project, same model:**
  1. **softFac:** the numbered requirements from `prompt.txt` become the factory's confirmed requirements, word for word. Then the factory runs as usual: a scenario writer writes checks before any code exists, one builder builds, independent testers check the app in a browser, and failures go back to the builder for up to three rounds.
  2. **One builder alone:** one Claude Code session gets `prompt.txt` word for word and the same technical rules, and nothing else: no scenarios, no tester, no second round.
- **Model:** Claude Haiku 4.5 for every agent, the model in the paper's main table, so the published rows are a like-for-like reference.
- **Scoring:** both sets of apps are scored by E2EDev's own runner and metric, imported from the E2EDev clone. Nothing about the scoring is re-implemented here. The one addition is that a project with no app counts as all tests failed instead of being left out.

softFac's first step, questions to a person, is skipped here, because E2EDev hands over its requirements and has nobody to answer questions. So this measures the scenarios and the build, test and fix loop.

## What you need

- macOS or Linux. On Windows, use WSL.
- Node 24 or newer, Python 3.10 or newer, git, and Google Chrome.
- [Claude Code](https://claude.com/claude-code) installed and signed in, so that `claude` works in a terminal. softFac runs every agent as a headless Claude Code session, so no API key is needed; the runs count against the signed-in plan.
- An internet connection. Selenium downloads the matching ChromeDriver by itself on first use, and some of the benchmark's apps load fonts and libraries from the internet.

## Steps

```sh
# 1. softFac
git clone https://github.com/HrxSrv/softFac.git
cd softFac
npm install

# 2. E2EDev, at the exact commit we used
git clone https://github.com/SCUNLP/E2EDev.git ../E2EDev
git -C ../E2EDev checkout d280dd144fbff30c237af26c1a76948e2f8857fa

# 3. Python packages for E2EDev's tests
python3 -m venv .venv-e2edev
. .venv-e2edev/bin/activate
pip install -r bench/e2edev/requirements.txt

# 4. Check the test setup on the benchmark's own reference apps
python bench/e2edev/score.py --e2edev ../E2EDev --reference

# 5. Build the 10 apps twice: with softFac, and with one builder alone
node bench/e2edev/run.ts --e2edev ../E2EDev --jobs 2

# 6. Score both with E2EDev's tests and compare with the paper
python bench/e2edev/score.py --e2edev ../E2EDev
```

The comparison is written to `bench/e2edev/out/haiku-4-5/RESULTS.md`.

**Do not use Chrome while steps 4 or 6 run, and do not run step 6 while step 5 is still building.** E2EDev's runner closes every Chrome process that starts while one of its tests runs. That includes your own Chrome windows and the browsers softFac's testers use.

### Step 4: what to expect

Chrome windows open and close while the tests run; leave them alone. It takes about 11 minutes. On our machine the reference apps scored:

| Req. Acc | Test Acc | Balanced | Tests passing |
|---|---|---|---|
| 88.83 | 94.08 | 90.93 | 102 of 110 |

Eight of the benchmark's tests fail even on its own reference apps, so this is roughly the ceiling for any system on these 10 projects. If your result is far lower, the test setup is broken: usually Chrome or ChromeDriver, or something else starting Chrome at the same time. Our own first attempt scored 64 because a factory build was running alongside it. Fix that before step 5.

### Step 5: time and usage

In our trial on the smallest project (E2ESD_Bench_603, 2 requirements), softFac took 13 minutes: 1.5 to write 17 scenarios, 5.4 to build, and 5.5 for one round of browser tests. It cost $0.93 at list price. The single builder took 2 minutes and $0.18. The other nine projects have 3 to 6 requirements each, so expect roughly 2 to 3 hours for all ten with `--jobs 2`. The cost at list price is Claude Code's own accounting; on a subscription plan the runs count against the plan's usage limits instead.

- Re-running the same command continues where it stopped: projects that are already built are skipped.
- `--jobs 2` builds two projects at a time in separate processes with separate ports. Use `--jobs 1` if your plan's rate limit is reached.
- `--only E2ESD_Bench_01,E2ESD_Bench_02` builds just those projects. `--systems factory` or `--systems solo` builds one system only.
- `--model claude-opus-5-5` uses another model for every agent. Its results go to `out/opus-5-5/`; score them with `--label opus-5-5`.

## Reading the result

- **The fair comparison is softFac against one builder alone:** same projects, same model, same input, same tests.
- **The published rows are context, not a head-to-head.** They cover all 46 projects averaged over three runs; ours cover 10 projects in one run. With 10 projects, a difference of a few points can be noise.
- **The solo row separates two effects.** The published systems are older frameworks. If the solo builder already beats them, that gap comes from today's agent tooling. The gap between softFac and the solo builder is what the factory adds.

## What keeps it honest

- **Same input.** Both systems get `prompt.txt` exactly as the paper's systems did. The requirements softFac confirms are cut from that file word for word.
- **No access to the answers.** The runner copies `prompt.txt` (and any images or sounds the project ships with) into the run. The agents are never given the E2EDev folder.
- **Access is checked afterwards.** The builder's shell can reach the rest of the disk, so after every builder session the runner reads its transcript and records any command that mentions the E2EDev folder, the tests file or the reference app. `RESULTS.md` reports the outcome, and every transcript is kept in `runs/`.
- **Nothing is dropped.** A project that fails to build is scored as all tests failed.
- **Picked before running.** The 10 projects were chosen by a seeded random draw, recorded in `projects.json`, before any build.

## Where things land

```
bench/e2edev/out/<label>/
  factory/<project>/     the app softFac built, in E2EDev's layout
  solo/<project>/        the app the single builder built
  manifest.json          per project: build status, cost at list price, minutes, softFac's own test result, access check
  scoring/<system>/      E2EDev's runner output: behave_results/*.json, behave_logs/, runner.log
  scores.json            the numbers
  RESULTS.md             the comparison table
runs/e2e-<label>-<project>/   softFac's full record for each project: requirements, scenarios, rounds, evidence, transcripts, report.md
```

## If something goes wrong

- **Every test fails in step 4.** Check that Chrome opens when Selenium starts it: run `python -c "from selenium import webdriver; d = webdriver.Chrome(); d.quit()"` inside the virtual environment.
- **"address already in use".** Another run is still going, or a server was left behind. Stop it, or set `SOFTFAC_PORT_OFFSET=500` before step 5.
- **A project stops with an error.** It is recorded in `manifest.json`. Run step 5 again to retry the projects that did not finish.
