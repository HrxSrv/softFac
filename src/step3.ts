// Step 3: build, test, fix. One builder, one independent tester, at most cfg.maxRounds rounds, coordinated by this script.
import fs from "node:fs";
import path from "node:path";
import { runAgent } from "./agent.ts";
import type { AgentResult } from "./agent.ts";
import { buildApp, freePort, installDeps, serve, sh } from "./app.ts";
import { ROOT, cfg, copyDir, exists, loadState, log, prompt, read, readJson, saveState, templateDir, toYaml, write, writeJson, writeYaml } from "./util.ts";
import type { Run } from "./util.ts";
import type { Spec } from "./step1.ts";
import type { Loaded } from "./step2.ts";
import { summarize, testAll } from "./tester.ts";
import type { ScenarioResult, Summary } from "./tester.ts";

const BUILDER_TOOLS = "Bash,Read,Edit,Write,Glob,Grep";
const BUILDER_ALLOWED = ["Bash", "Read", "Edit", "Write", "Glob", "Grep"];

/** Fresh workspace from the fixed starter app, plus any files the product needs (images, sounds) from `assets`. */
export async function newWorkspace(dir: string, assets?: string) {
  fs.rmSync(dir, { recursive: true, force: true });
  copyDir(templateDir(), dir);
  if (assets && exists(assets)) copyDir(assets, dir);
  const pkg = readJson(path.join(dir, "package.json"));
  if (!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length) return;
  const r = await installDeps(dir);
  if (r.code !== 0) throw new Error(`npm install failed in ${dir}:\n${r.out.slice(-800)}`);
}

/** After a builder session: stop anything it left running, and check what it touched. */
export async function afterBuilder(run: Run, res: AgentResult, port: number, session: string, secret: string[]) {
  freePort(port);
  await sh(path.join(ROOT, "bin", "pw"), ["close"], run.dir, { env: { SOFTFAC_ROOT: ROOT, PW_SESSION: session }, timeoutMs: 30_000 });
  // Access audit. The builder's file tools are confined to its folder; its shell is not, so the script reads the
  // transcript and looks for any command that reaches for the run's private folders or a scenario still held back.
  const reach: string[] = [];
  const markers = [".softfac", "E2EDev", "source_projcet", "requirment_with_tests", path.join(run.dir, "rounds"), path.join(run.dir, "scenarios"), path.join(run.dir, "transcripts"), "../rounds", "../scenarios", "../transcripts", ...secret];
  if (exists(res.transcript))
    for (const line of read(res.transcript).split("\n")) {
      if (!line.includes('"tool_use"')) continue;
      try {
        for (const b of JSON.parse(line).message?.content ?? []) {
          if (b.type !== "tool_use") continue;
          const input = JSON.stringify(b.input ?? {});
          const hit = markers.find((m) => input.includes(m));
          if (hit) reach.push(`${b.name}: ${input.slice(0, 200)} [matched ${hit}]`);
        }
      } catch {}
    }
  return { refused_actions: res.denials.length, reached_outside: reach };
}

function feedbackFor(prev: Summary, results: Record<string, ScenarioResult> | null, sc: Loaded, newlyShown: string[]): string {
  if (!prev.build_ok) return `The build failed, so nothing could be tested. Output of \`npm run build\`:\n\n\`\`\`\n${prev.build_output}\n\`\`\``;
  const out = [`Round ${prev.round}: ${prev.passed} of ${prev.total} scenarios pass.`];
  for (const s of sc.all) {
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
    out.push(`Evidence: spec/failures/round-${prev.round}/${s.id}/ (page.txt, screenshot.png, console.txt)`);
  }
  return out.join("\n");
}

async function testRound(run: Run, spec: Spec, sc: Loaded, round: number, rdir: string): Promise<Summary> {
  const started = Date.now();
  fs.rmSync(path.join(rdir, "snapshot"), { recursive: true, force: true });
  copyDir(run.workspace, path.join(rdir, "snapshot")); // the code exactly as it was tested
  const secs = () => Math.round((Date.now() - started) / 1000);
  const b = await buildApp(run.workspace);
  if (b.code !== 0) {
    log("  The build failed; nothing to test this round.");
    return summarize(round, spec, sc.all, sc.hiddenIds, null, { ok: false, output: b.out }, secs());
  }
  const app = await serve(run.workspace, cfg.ports.test);
  if (!app.ok) {
    log("  The app did not start; nothing to test this round.");
    return summarize(round, spec, sc.all, sc.hiddenIds, null, { ok: false, output: `The app built but did not start with npm run preview:\n${app.out}` }, secs());
  }
  log(`  Round ${round}: testing ${sc.all.length} scenarios, ${cfg.testers} at a time`);
  try {
    const results = await testAll({ tag: `${run.id}-r${round}`, url: app.url, outDir: path.join(rdir, "results"), transcripts: run.transcripts, spec }, sc.all);
    writeJson(path.join(rdir, "results.json"), results);
    return summarize(round, spec, sc.all, sc.hiddenIds, results, { ok: true }, secs());
  } finally {
    app.stop();
  }
}

export function line(s: Summary) {
  return `${s.passed} of ${s.total} scenarios pass, ${s.must_met} of ${s.must_total} "must" requirements met${s.invalid ? `, ${s.invalid} could not be judged` : ""}${s.flaky ? `, ${s.flaky} passed only on the re-run` : ""}`;
}

export async function buildLoop(run: Run, spec: Spec, sc: Loaded) {
  log("\nStep 3  Build, test, fix");
  const state = loadState(run);
  state.rounds ??= {};
  state.audit ??= [];
  state.revealed ??= {};
  state.failStreak ??= {};
  const stillHidden = () => sc.hiddenIds.filter((id) => !Object.values(state.revealed).flat().includes(id));
  const session = `b-${run.id}`;
  const summaries: Summary[] = [];

  for (let round = 1; round <= cfg.maxRounds; round++) {
    const rdir = path.join(run.rounds, String(round));
    const sumFile = path.join(rdir, "summary.json");
    if (!exists(sumFile)) {
      const rs = (state.rounds[round] ??= {});
      if (!rs.built) {
        const started = Date.now();
        let res: AgentResult;
        if (round === 1) {
          await newWorkspace(run.workspace, path.join(run.dir, "assets"));
          write(path.join(run.workspace, "spec", "seed.txt"), read(run.seed)); // the owner's words, verbatim
          write(path.join(run.workspace, "spec", "answers.yaml"), exists(run.answers) ? read(run.answers) : "answers: []\n");
          writeYaml(path.join(run.workspace, "spec", "requirements.yaml"), spec);
          for (const s of sc.visible) writeYaml(path.join(run.workspace, "spec", "scenarios", `${s.id}.yaml`), s);
          log(`  Round 1: the builder is building the whole app (it sees ${sc.visible.length} of ${sc.all.length} scenarios)`);
          res = await runAgent({ role: "builder", label: "builder-round1", cwd: run.workspace, transcripts: run.transcripts, tools: BUILDER_TOOLS, allowed: BUILDER_ALLOWED, env: { PW_SESSION: session }, prompt: prompt("builder", { port: cfg.ports.builder }) });
        } else {
          const prev = summaries[summaries.length - 1];
          const prevDir = path.join(run.rounds, String(round - 1));
          const prevResults: Record<string, ScenarioResult> | null = exists(path.join(prevDir, "results.json")) ? readJson(path.join(prevDir, "results.json")) : null;
          const failed = sc.all.filter((s) => prev.scenarios[s.id].verdict === "fail" && prev.build_ok);
          // A held-back scenario that fails has done its job. The builder now gets it in full, because vague feedback repairs badly.
          const newlyShown = failed.filter((s) => stillHidden().includes(s.id)).map((s) => s.id);
          state.revealed[round] = newlyShown;
          for (const s of failed) {
            if (newlyShown.includes(s.id)) writeYaml(path.join(run.workspace, "spec", "scenarios", `${s.id}.yaml`), s);
            const a = prevResults?.[s.id]?.attempts.slice().reverse().find((x) => x.verdict === "fail");
            if (a && exists(a.dir)) {
              const dst = path.join(run.workspace, "spec", "failures", `round-${round - 1}`, s.id);
              fs.mkdirSync(dst, { recursive: true });
              for (const f of ["page.txt", "screenshot.png", "console.txt"]) if (exists(path.join(a.dir, f))) fs.copyFileSync(path.join(a.dir, f), path.join(dst, f));
            }
          }
          const feedback = feedbackFor(prev, prevResults, sc, newlyShown);
          write(path.join(rdir, "feedback.md"), feedback);
          // A failure that survived two rounds goes to a builder with no memory of the earlier attempts.
          const stuck = failed.filter((s) => (state.failStreak[s.id] ?? 0) >= 2);
          const fresh = stuck.length > 0 || !state.builderSession;
          rs.fresh_session = fresh;
          log(`  Round ${round}: ${prev.build_ok ? `${failed.length} failure(s)` : "the build error"} sent to ${fresh ? "a fresh builder session" : "the builder"}${newlyShown.length ? `; ${newlyShown.length} held-back scenario(s) now shown` : ""}`);
          const vars = { feedback, port: cfg.ports.builder, prev_round: round - 1 };
          const opts = { role: "builder", cwd: run.workspace, transcripts: run.transcripts, tools: BUILDER_TOOLS, allowed: BUILDER_ALLOWED, env: { PW_SESSION: session } };
          res = fresh
            ? await runAgent({ ...opts, label: `builder-round${round}-fresh`, prompt: prompt("builder-fresh", vars) })
            : await runAgent({ ...opts, label: `builder-round${round}`, resume: state.builderSession, prompt: prompt("builder-fix", vars) });
          if (!res.ok && !res.sessionId && !fresh) res = await runAgent({ ...opts, label: `builder-round${round}-fresh`, prompt: prompt("builder-fresh", vars) });
        }
        if (res.sessionId) state.builderSession = res.sessionId;
        const audit = await afterBuilder(run, res, cfg.ports.builder, session, stillHidden());
        state.audit.push({ round, ...audit });
        rs.built = true;
        rs.builder = { ok: res.ok, minutes: +((Date.now() - started) / 60000).toFixed(1), cost_usd: res.costUsd, turns: res.turns, summary: res.text.slice(0, 1500) };
        if (!res.ok) log(`  … the builder session ended with an error (${(res.error ?? "").slice(0, 120)}); testing what is there`);
        saveState(run, state);
      }
      const summary = await testRound(run, spec, sc, round, rdir);
      for (const s of sc.all) state.failStreak[s.id] = summary.scenarios[s.id].verdict === "fail" ? (state.failStreak[s.id] ?? 0) + 1 : 0;
      writeJson(sumFile, summary);
      saveState(run, state);
    }
    const summary: Summary = readJson(sumFile);
    summaries.push(summary);
    log(`  Round ${round} result: ${line(summary)}`);
    if (summary.build_ok && summary.failed === 0) break; // nothing to fix; anything that could not be judged goes to the person
  }

  // Ship the best build, not the last one: a fix round can break something that worked.
  const best = [...summaries].sort((a, b) => b.must_met - a.must_met || b.passed - a.passed || Number(b.round) - Number(a.round))[0];
  fs.rmSync(run.final, { recursive: true, force: true });
  copyDir(path.join(run.rounds, String(best.round), "snapshot"), run.final);
  // The run is over, so the held-back scenarios join the repository for anyone to read.
  for (const s of sc.hidden) writeYaml(path.join(run.scenarios, "hidden", `${s.id}.yaml`), s);
  state.best_round = best.round;
  state.done = true;
  saveState(run, state);
  const left = Object.entries(best.scenarios).filter(([, x]) => x.verdict !== "pass");
  log(`\n  Shipped round ${best.round} to ${path.relative(ROOT, run.final)}: ${line(best)}`);
  if (left.length) {
    log("  Left for you to look at:");
    for (const [id, x] of left) log(`    ${x.verdict === "fail" ? "✗" : "?"} ${id}  ${x.title}`);
  }
  return { summaries, best };
}
