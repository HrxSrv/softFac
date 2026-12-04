// Two measurements that say whether the factory is worth having:
//   baseline: the same idea given to one builder with no factory around it, scored by the same tester.
//   plant:    known bugs planted in a passing build, to count how many the tester catches.
import fs from "node:fs";
import path from "node:path";
import { askData, runAgent } from "./agent.ts";
import { buildApp, installDeps, serve } from "./app.ts";
import { afterBuilder, line, newWorkspace } from "./step3.ts";
import type { Spec } from "./step1.ts";
import { loadScenarios } from "./step2.ts";
import { summarize, testAll } from "./tester.ts";
import { cfg, copyDir, exists, loadState, log, prompt, read, readJson, readYaml, toYaml, writeJson, writeYaml } from "./util.ts";
import type { Run } from "./util.ts";

/** One builder, the owner's words, the same technical rules, nothing else. Returns the workspace it built in. */
export async function soloBuild(run: Run) {
  const ws = path.join(run.baseline, "workspace");
  const started = Date.now();
  await newWorkspace(ws, path.join(run.dir, "assets"));
  log("  One builder is building from the idea alone");
  const res = await runAgent({
    role: "builder",
    label: "baseline-builder",
    cwd: ws,
    transcripts: run.transcripts,
    tools: "Bash,Read,Edit,Write,Glob,Grep",
    allowed: ["Bash", "Read", "Edit", "Write", "Glob", "Grep"],
    env: { PW_SESSION: `b0-${run.id}` },
    prompt: prompt("solo-builder", { seed: read(run.seed), port: cfg.ports.baselineBuilder }),
  });
  const audit = await afterBuilder(run, res, cfg.ports.baselineBuilder, `b0-${run.id}`, []);
  return { ws, res, audit, minutes: +((Date.now() - started) / 60000).toFixed(1) };
}

export async function baseline(run: Run) {
  log("\nBaseline  The same idea, one builder, no factory");
  const spec = readYaml(run.req) as Spec;
  const sc = loadScenarios(run);
  const started = Date.now();
  const { ws, res, minutes: buildMinutes } = await soloBuild(run);
  const secs = () => Math.round((Date.now() - started) / 1000);
  let summary;
  const b = await buildApp(ws);
  const app = b.code === 0 ? await serve(ws, cfg.ports.baseline) : null;
  if (!app?.ok) {
    log("  The solo build did not build or start.");
    summary = summarize("baseline", spec, sc.all, sc.hiddenIds, null, { ok: false, output: b.code !== 0 ? b.out : app?.out }, secs());
  } else {
    // Same tester, same scenarios. Exact-wording checks are judged by meaning here, because this builder
    // was never told the wording; the comparison is about behaviour.
    log(`  Testing the solo build with the same ${sc.all.length} scenarios (exact wording not required)`);
    try {
      const results = await testAll({ tag: `${run.id}-base`, url: app.url, outDir: path.join(run.baseline, "results"), transcripts: run.transcripts, spec, lenient: true }, sc.all);
      writeJson(path.join(run.baseline, "results.json"), results);
      summary = summarize("baseline", spec, sc.all, sc.hiddenIds, results, { ok: true }, secs());
    } finally {
      app.stop();
    }
  }
  writeJson(path.join(run.baseline, "summary.json"), { ...summary, builder: { ok: res.ok, minutes: buildMinutes, cost_usd: res.costUsd, turns: res.turns } });
  log(`  Solo baseline: ${line(summary)}`);
  return summary;
}

export async function plant(run: Run, count: number) {
  log(`\nTester check  ${count} bugs planted in the shipped build`);
  const state = loadState(run);
  if (!state.done) throw new Error("Finish the run first.");
  const spec = readYaml(run.req) as Spec;
  const sc = loadScenarios(run);
  const best = readJson(path.join(run.rounds, String(state.best_round), "summary.json"));
  // Only scenarios that pass on the shipped build can show whether a planted bug was caught.
  const passing = sc.all.filter((s) => best.scenarios[s.id].verdict === "pass" && !best.scenarios[s.id].flaky);
  if (passing.length < count) throw new Error(`Only ${passing.length} scenarios pass cleanly; cannot plant ${count} bugs.`);
  const ws = path.join(run.plant, "workspace");
  fs.rmSync(run.plant, { recursive: true, force: true });
  copyDir(run.final, ws);
  await installDeps(ws);
  const started = Date.now();
  const { value } = await askData(
    {
      role: "saboteur",
      label: "saboteur",
      cwd: ws,
      transcripts: run.transcripts,
      tools: "Read,Edit,Glob,Grep",
      allowed: ["Read", "Edit", "Glob", "Grep"],
      prompt: prompt("saboteur", { count, scenarios: toYaml(passing) }),
    },
    (v) => {
      if (!Array.isArray(v.planted) || v.planted.length !== count) return `planted must list exactly ${count} bugs`;
      const ids = new Set(v.planted.map((p: any) => p.scenario));
      if (ids.size !== count) return "each bug must target a different scenario";
      for (const p of v.planted) if (!passing.some((s) => s.id === p.scenario)) return `${p.scenario} is not one of the listed scenarios`;
      return null;
    },
  );
  writeYaml(path.join(run.plant, "planted.yaml"), value);
  const b = await buildApp(ws);
  if (b.code !== 0) throw new Error(`The build with planted bugs does not compile:\n${b.out.slice(-600)}`);
  const app = await serve(ws, cfg.ports.plant);
  if (!app.ok) throw new Error("The build with planted bugs did not start.");
  let results;
  try {
    log(`  Running the tester on the ${passing.length} scenarios that passed before`);
    results = await testAll({ tag: `${run.id}-plant`, url: app.url, outDir: path.join(run.plant, "results"), transcripts: run.transcripts, spec }, passing);
  } finally {
    app.stop();
  }
  const targets: string[] = value.planted.map((p: any) => p.scenario);
  const caught = targets.filter((id) => results[id].verdict === "fail");
  const others = passing.filter((s) => !targets.includes(s.id));
  const otherFails = others.filter((s) => results[s.id].verdict === "fail").map((s) => s.id);
  const out = {
    planted: count,
    caught: caught.length,
    missed: targets.filter((id) => !caught.includes(id)),
    untargeted_scenarios: others.length,
    untargeted_now_failing: otherFails, // a planted bug can break a neighbouring scenario too, so these are not all false alarms
    seconds: Math.round((Date.now() - started) / 1000),
    bugs: value.planted.map((p: any) => ({ ...p, caught: caught.includes(p.scenario) })),
  };
  writeJson(path.join(run.plant, "summary.json"), out);
  log(`  The tester caught ${out.caught} of ${count} planted bugs; ${otherFails.length} of ${others.length} untargeted scenarios also failed`);
  return out;
}

export const hasBaseline = (run: Run) => exists(path.join(run.baseline, "summary.json"));
