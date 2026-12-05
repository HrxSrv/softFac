// Step 3: build, test, fix. One builder, independent testers, at most cfg.maxRounds rounds, coordinated by this script.
// The same loop builds a new product (buildLoop) and carries out a change to an existing one (ticket.ts).
import fs from "node:fs";
import path from "node:path";
import { runAgent } from "./agent.ts";
import type { AgentResult } from "./agent.ts";
import { buildApp, freePort, installDeps, serve, sh } from "./app.ts";
import { ROOT, cfg, copyDir, exists, getStack, isWidget, loadState, log, prompt, read, readJson, saveState, templateDir, toYaml, write, writeJson, writeYaml } from "./util.ts";
import { keepWidget, locked, packWidget, serveWidget } from "./widget.ts";
import type { Run } from "./util.ts";
import type { Spec } from "./step1.ts";
import type { Loaded, Scenario } from "./step2.ts";
import { summarize, testAll } from "./tester.ts";
import { reviewStep } from "./review.ts";
import { planPaths } from "./plan.ts";
import type { ScenarioResult, Summary } from "./tester.ts";

export const BUILDER_TOOLS = "Bash,Read,Edit,Write,Glob,Grep";
export const BUILDER_ALLOWED = ["Bash", "Read", "Edit", "Write", "Glob", "Grep"];

/** Fresh workspace from the fixed starter app, plus any files the product needs (images, sounds) from `assets`. */
export async function newWorkspace(dir: string, assets?: string) {
  fs.rmSync(dir, { recursive: true, force: true });
  copyDir(templateDir(), dir);
  if (isWidget() && getStack() === "vite") {
    copyDir(path.join(ROOT, "template-widget"), dir); // the widget design kit, and the saved-data helper
    if (locked()) fs.rmSync(path.join(dir, "src", "store.ts"), { force: true }); // a locked widget cannot save anything
  }
  if (assets && exists(assets)) copyDir(assets, dir);
  const pkg = readJson(path.join(dir, "package.json"));
  if (!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length) return;
  const r = await installDeps(dir);
  if (r.code !== 0) throw new Error(`npm install failed in ${dir}:\n${r.out.slice(-800)}`);
}

/** Put the workspace back to the version in use (final/), keeping installed packages. */
export async function restoreWorkspace(run: Run) {
  fs.mkdirSync(run.workspace, { recursive: true });
  for (const e of fs.readdirSync(run.workspace)) if (e !== "node_modules") fs.rmSync(path.join(run.workspace, e), { recursive: true, force: true });
  copyDir(run.final, run.workspace);
  const pkg = readJson(path.join(run.workspace, "package.json"));
  if (Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length && !exists(path.join(run.workspace, "node_modules"))) await installDeps(run.workspace);
}

/** After a builder session: stop anything it left running, and check what it touched. */
export async function afterBuilder(run: Run, res: AgentResult, port: number, session: string, secret: string[]) {
  freePort(port);
  await sh(path.join(ROOT, "bin", "pw"), ["close"], run.dir, { env: { SOFTFAC_ROOT: ROOT, PW_SESSION: session }, timeoutMs: 30_000 });
  // Access audit. The builder's file tools are confined to its folder; its shell is not, so the script goes through
  // every tool call it made and looks for any that reaches for the run's private folders or a scenario still held back.
  const reach: string[] = [];
  const markers = [".softfac", "E2EDev", "source_projcet", "requirment_with_tests", path.join(run.dir, "rounds"), path.join(run.dir, "tickets"), path.join(run.dir, "scenarios"), path.join(run.dir, "transcripts"), "../rounds", "../tickets", "../scenarios", "../transcripts", ...secret];
  for (const c of res.calls) {
    const hit = markers.find((m) => c.input.includes(m));
    if (hit) reach.push(`${c.tool}: ${c.input.slice(0, 200)} [matched ${hit}]`);
  }
  return { refused_actions: res.denials.length, reached_outside: reach };
}

/** Everything one build-test-fix loop needs. A new product and a ticket differ only in these values. */
export type LoopCtx = {
  run: Run;
  spec: Spec;
  scenarios: Scenario[]; // every scenario, run in full each round
  hiddenIds: string[]; // scenarios the builder has not been shown (usually none)
  roundsDir: string; // where rounds/<n>/ are kept
  tag: string; // unique name for browser sessions, e.g. "movein" or "movein-T002"
  labelPrefix: string; // prefix for transcript names, "" or "T002-"
  failDir: (round: number) => string; // folder under spec/failures/ where a round's evidence is put for the builder
  state: any; // { rounds, audit, revealed, failStreak, builderSession }, kept by the caller
  save: () => void;
  describeFirst: string; // what to print when round 1 starts
  firstBuild: () => Promise<AgentResult>; // prepares the workspace and runs the builder for round 1
};

function feedbackFor(prev: Summary, results: Record<string, ScenarioResult> | null, scenarios: Scenario[], newlyShown: string[], failDir: string): string {
  if (!prev.build_ok) return `The build failed, so nothing could be tested. Output of \`npm run build\`:\n\n\`\`\`\n${prev.build_output}\n\`\`\``;
  const out = [`Round ${prev.round}: ${prev.passed} of ${prev.total} scenarios pass.`];
  for (const s of scenarios) {
    const r = results?.[s.id];
    if (!r || r.verdict !== "fail") continue;
    const a = [...r.attempts].reverse().find((x) => x.verdict === "fail") ?? r.attempts[r.attempts.length - 1];
    out.push(`\n### FAILED ${s.id}: ${s.title} (requirement ${s.requirement})${newlyShown.includes(s.id) ? "  [newly shown to you]" : ""}`);
    out.push("```yaml\n" + toYaml(s).trim() + "\n```");
    if (a.observed) out.push(`What the tester saw at the end: ${a.observed}`);
    if (a.reason) out.push(`Result: ${a.reason}`);
    for (const c of a.checks.filter((c) => c.result !== "pass")) {
      if (c.type === "present") out.push(`- Expected this text on the final page, and it was not there: "${c.text}"`);
      else if (c.type === "absent") out.push(`- This text must not be on the final page, and it was: "${c.text}"`);
      else out.push(`- Not met: ${c.text}${c.note ? ` (tester: ${c.note})` : ""}`);
    }
    if (a.console_errors) out.push(`- The browser console showed ${a.console_errors} error(s).`);
    out.push(`Evidence: spec/failures/${failDir}/${s.id}/ (page.txt, screenshot.png, console.txt)`);
  }
  return out.join("\n");
}

/** Build the workspace, serve it, and run the given scenarios against it. Used for a round and for a "before" check. */
export async function testWorkspace(ctx: Pick<LoopCtx, "run" | "spec" | "hiddenIds">, scenarios: Scenario[], name: number | string, tag: string, dir: string): Promise<Summary> {
  const started = Date.now();
  const secs = () => Math.round((Date.now() - started) / 1000);
  const b = await buildApp(ctx.run.workspace);
  if (b.code !== 0) {
    log("  The build failed; nothing could be tested.");
    return summarize(name, ctx.spec, scenarios, ctx.hiddenIds, null, { ok: false, output: b.out }, secs());
  }
  // A widget is tested as the one packed file that ships, in the same locked-down frame the host uses.
  let app: Awaited<ReturnType<typeof serve>>;
  if (isWidget()) {
    const packed = packWidget(ctx.run.workspace);
    if (packed.notes.length) {
      log(`  The widget could not be packed into one file: ${packed.notes.join("; ")}`);
      return summarize(name, ctx.spec, scenarios, ctx.hiddenIds, null, { ok: false, output: `The app built, but it cannot be packed into one self-contained file: ${packed.notes.join("; ")}. A widget must not depend on separate files: inline what it needs.` }, secs());
    }
    write(path.join(dir, "widget.html"), packed.html);
    app = await serveWidget(path.join(dir, "widget.html"), cfg.ports.test);
  } else app = await serve(ctx.run.workspace, cfg.ports.test);
  if (!app.ok) {
    log("  The app did not start; nothing could be tested.");
    return summarize(name, ctx.spec, scenarios, ctx.hiddenIds, null, { ok: false, output: `The app built but did not start with npm run preview:\n${app.out}` }, secs());
  }
  try {
    const results = await testAll({ tag, url: app.url, outDir: path.join(dir, "results"), transcripts: ctx.run.transcripts, spec: ctx.spec }, scenarios);
    writeJson(path.join(dir, "results.json"), results);
    return summarize(name, ctx.spec, scenarios, ctx.hiddenIds, results, { ok: true }, secs());
  } finally {
    app.stop();
  }
}

async function testRound(ctx: LoopCtx, round: number, rdir: string): Promise<Summary> {
  fs.rmSync(path.join(rdir, "snapshot"), { recursive: true, force: true });
  copyDir(ctx.run.workspace, path.join(rdir, "snapshot")); // the code exactly as it was tested
  log(`  Round ${round}: testing ${ctx.scenarios.length} scenarios, ${cfg.testers} at a time`);
  return testWorkspace(ctx, ctx.scenarios, round, `${ctx.tag}-r${round}`, rdir);
}

export function line(s: Summary) {
  return `${s.passed} of ${s.total} scenarios pass, ${s.must_met} of ${s.must_total} "must" requirements met${s.invalid ? `, ${s.invalid} could not be judged` : ""}${s.flaky ? `, ${s.flaky} passed only on the re-run` : ""}`;
}

/** The loop itself: build, test everything, send failures back, stop when nothing fails or the rounds run out. */
export async function runLoop(ctx: LoopCtx): Promise<{ summaries: Summary[]; best: Summary }> {
  const { run, state } = ctx;
  state.rounds ??= {};
  state.audit ??= [];
  state.revealed ??= {};
  state.failStreak ??= {};
  const stillHidden = () => ctx.hiddenIds.filter((id) => !Object.values(state.revealed).flat().includes(id));
  const session = `b-${ctx.tag}`;
  const summaries: Summary[] = [];

  for (let round = 1; round <= cfg.maxRounds; round++) {
    const rdir = path.join(ctx.roundsDir, String(round));
    const sumFile = path.join(rdir, "summary.json");
    if (!exists(sumFile)) {
      const rs = (state.rounds[round] ??= {});
      if (!rs.built) {
        const started = Date.now();
        let res: AgentResult;
        if (round === 1) {
          log(ctx.describeFirst);
          res = await ctx.firstBuild();
        } else {
          const prev = summaries[summaries.length - 1];
          const prevDir = path.join(ctx.roundsDir, String(round - 1));
          const prevResults: Record<string, ScenarioResult> | null = exists(path.join(prevDir, "results.json")) ? readJson(path.join(prevDir, "results.json")) : null;
          const failed = ctx.scenarios.filter((s) => prev.scenarios[s.id].verdict === "fail" && prev.build_ok);
          // A held-back scenario that fails has done its job. The builder now gets it in full, because vague feedback repairs badly.
          const newlyShown = failed.filter((s) => stillHidden().includes(s.id)).map((s) => s.id);
          state.revealed[round] = newlyShown;
          const failDir = ctx.failDir(round - 1);
          for (const s of failed) {
            if (newlyShown.includes(s.id)) writeYaml(path.join(run.workspace, "spec", "scenarios", `${s.id}.yaml`), s);
            const a = prevResults?.[s.id]?.attempts.slice().reverse().find((x) => x.verdict === "fail");
            if (a && exists(a.dir)) {
              const dst = path.join(run.workspace, "spec", "failures", failDir, s.id);
              fs.mkdirSync(dst, { recursive: true });
              for (const f of ["page.txt", "screenshot.png", "console.txt"]) if (exists(path.join(a.dir, f))) fs.copyFileSync(path.join(a.dir, f), path.join(dst, f));
            }
          }
          const feedback = feedbackFor(prev, prevResults, ctx.scenarios, newlyShown, failDir);
          write(path.join(rdir, "feedback.md"), feedback);
          // A failure that survived two rounds goes to a builder with no memory of the earlier attempts.
          const stuck = failed.filter((s) => (state.failStreak[s.id] ?? 0) >= 2);
          const fresh = stuck.length > 0 || !state.builderSession;
          rs.fresh_session = fresh;
          log(`  Round ${round}: ${prev.build_ok ? `${failed.length} failure(s)` : "the build error"} sent to ${fresh ? "a fresh builder session" : "the builder"}${newlyShown.length ? `; ${newlyShown.length} held-back scenario(s) now shown` : ""}`);
          const vars = {
            feedback,
            port: cfg.ports.builder,
            fail_dir: failDir,
            newly_shown_note: newlyShown.length ? " Scenarios marked as newly shown were held back until now; their full text is in the report above and in `spec/scenarios/`." : "",
            unseen_note: stillHidden().length ? " The tester also runs scenarios you have not been shown." : "",
          };
          const opts = { role: "builder", cwd: run.workspace, transcripts: run.transcripts, tools: BUILDER_TOOLS, allowed: BUILDER_ALLOWED, env: { PW_SESSION: session } };
          const label = `${ctx.labelPrefix}builder-round${round}`;
          res = fresh
            ? await runAgent({ ...opts, label: `${label}-fresh`, prompt: prompt("builder-fresh", vars) })
            : await runAgent({ ...opts, label, resume: state.builderSession, prompt: prompt("builder-fix", vars) });
          if (!res.ok && !res.sessionId && !fresh) res = await runAgent({ ...opts, label: `${label}-fresh`, prompt: prompt("builder-fresh", vars) });
        }
        if (res.sessionId) state.builderSession = res.sessionId;
        const audit = await afterBuilder(run, res, cfg.ports.builder, session, stillHidden());
        state.audit.push({ round, ...audit });
        rs.built = true;
        rs.builder = { ok: res.ok, minutes: +((Date.now() - started) / 60000).toFixed(1), cost_usd: res.costUsd, turns: res.turns, summary: res.text.slice(0, 1500) };
        if (!res.ok) log(`  … the builder session ended with an error (${(res.error ?? "").slice(0, 120)}); testing what is there`);
        ctx.save();
      }
      const summary = await testRound(ctx, round, rdir);
      for (const s of ctx.scenarios) state.failStreak[s.id] = summary.scenarios[s.id].verdict === "fail" ? (state.failStreak[s.id] ?? 0) + 1 : 0;
      writeJson(sumFile, summary);
      ctx.save();
    }
    const summary: Summary = readJson(sumFile);
    summaries.push(summary);
    log(`  Round ${round} result: ${line(summary)}`);
    if (summary.build_ok && summary.failed === 0) break; // nothing to fix; anything that could not be judged goes to the person
  }
  // The best round, not the last one: a fix round can break something that worked.
  const best = [...summaries].sort((a, b) => b.must_met - a.must_met || b.passed - a.passed || Number(b.round) - Number(a.round))[0];
  return { summaries, best };
}

/** Put the owner's words, the requirements and the scenarios the builder may see into the workspace. */
export function writeSpecIntoWorkspace(run: Run, spec: Spec, visible: Scenario[]) {
  write(path.join(run.workspace, "spec", "seed.txt"), read(run.seed)); // the owner's words, verbatim
  write(path.join(run.workspace, "spec", "answers.yaml"), exists(run.answers) ? read(run.answers) : "answers: []\n");
  writeYaml(path.join(run.workspace, "spec", "requirements.yaml"), spec);
  if (exists(planPaths(run).md)) write(path.join(run.workspace, "spec", "plan.md"), read(planPaths(run).md));
  fs.rmSync(path.join(run.workspace, "spec", "scenarios"), { recursive: true, force: true });
  for (const s of visible) writeYaml(path.join(run.workspace, "spec", "scenarios", `${s.id}.yaml`), s);
}

/** Make a round's snapshot the version in use, and keep a numbered copy. */
export function ship(run: Run, snapshot: string, version: number) {
  fs.rmSync(run.final, { recursive: true, force: true });
  copyDir(snapshot, run.final);
  const v = path.join(run.versions, `v${version}`);
  fs.rmSync(v, { recursive: true, force: true });
  copyDir(snapshot, v);
  keepWidget(run, snapshot, version); // the packed file that was tested alongside this snapshot, if this is a widget
}

/** Build a new product from confirmed requirements and scenarios. */
export async function buildLoop(run: Run, spec: Spec, sc: Loaded, opts: { review?: boolean } = {}) {
  log("\nBuilding  One builder; testers who cannot see the code run every check; failures go back");
  const state = loadState(run);
  state.stage = "building";
  saveState(run, state);
  const session = `b-${run.id}`;
  const { summaries, best } = await runLoop({
    run,
    spec,
    scenarios: sc.all,
    hiddenIds: sc.hiddenIds,
    roundsDir: run.rounds,
    tag: run.id,
    labelPrefix: "",
    failDir: (round) => `round-${round}`,
    state,
    save: () => saveState(run, state),
    describeFirst: `  Round 1: the builder is building the whole app (it sees ${sc.hidden.length ? `${sc.visible.length} of ${sc.all.length}` : `all ${sc.all.length}`} scenarios)`,
    firstBuild: async () => {
      await newWorkspace(run.workspace, path.join(run.dir, "assets"));
      writeSpecIntoWorkspace(run, spec, sc.visible);
      const tester_note = sc.hidden.length
        ? "After you finish, an independent tester who cannot see your code will run these scenarios in a browser, along with others written from the same requirements that you have not been shown. So build what the requirements say in general. Do not write code that recognises a scenario's particular inputs; a product that only passes the examples it was shown fails the ones it was not."
        : "After you finish, an independent tester who cannot see your code will run these scenarios in a browser. The scenarios are examples of what the requirements mean, not the whole of it, so build what the requirements say in general. Do not write code that recognises a scenario's particular inputs.";
      return runAgent({ role: "builder", label: "builder-round1", cwd: run.workspace, transcripts: run.transcripts, tools: BUILDER_TOOLS, allowed: BUILDER_ALLOWED, env: { PW_SESSION: session }, prompt: prompt("builder", { port: cfg.ports.builder, tester_note }) });
    },
  });

  // Review: a reviewer who did not write the code reads it, blocking findings are fixed once, and a person decides.
  let snapshot = path.join(run.rounds, String(best.round), "snapshot");
  let shipped = best;
  if (opts.review !== false) {
    state.stage = "review";
    saveState(run, state);
    const rv = await reviewStep({ run, spec, scenarios: sc.all, best, bestSnapshot: snapshot, dir: path.join(run.dir, "review"), labelPrefix: "", tag: run.id, state, save: () => saveState(run, state), what: "version 1" });
    if (rv.decision !== "ship") {
      state.stage = "held";
      state.held = rv.reason;
      saveState(run, state);
      log(`\n  Not shipped: held by ${rv.by}. To decide again: factory resume ${run.id}`);
      return { summaries, best };
    }
    snapshot = rv.snapshot;
    shipped = rv.summary;
    state.approved_by = rv.by;
  }
  ship(run, snapshot, 1);
  // The run is over, so any held-back scenarios join the repository for anyone to read.
  for (const s of sc.hidden) writeYaml(path.join(run.scenarios, "hidden", `${s.id}.yaml`), s);
  state.best_round = best.round;
  state.done = true;
  state.stage = "done";
  delete state.held;
  state.version = 1;
  state.passing = Object.entries(shipped.scenarios).filter(([, x]) => x.verdict === "pass").map(([id]) => id);
  saveState(run, state);
  const left = Object.entries(shipped.scenarios).filter(([, x]) => x.verdict !== "pass");
  const worked = sc.all.filter((s) => /^worked example/i.test(s.title));
  log(`\nDone  Shipped to ${path.relative(ROOT, run.final)} as version 1: ${line(shipped)}`);
  if (worked.length) log(`  Worked examples from the request: ${worked.filter((s) => shipped.scenarios[s.id]?.verdict === "pass").length} of ${worked.length} give the same result`);
  if (left.length) {
    log("  Left for you to look at:");
    for (const [id, x] of left) log(`    ${x.verdict === "fail" ? "✗" : "?"} ${id}  ${x.title}`);
  }
  return { summaries, best };
}
