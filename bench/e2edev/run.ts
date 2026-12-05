// Builds E2EDev projects twice, once with softFac and once with a single builder, and exports each app in the
// folder layout that E2EDev's own test runner expects. Scoring is done by score.py with E2EDev's own tests.
//
//   node bench/e2edev/run.ts --e2edev ../E2EDev [--model claude-haiku-4-5] [--systems factory,solo] [--jobs 2] [--only E2ESD_Bench_01,...]
//
// Agents never get the E2EDev folder: each run gets a copy of prompt.txt (the same input every system in the paper got)
// and the project's media files. The tests and the reference app stay where they are, and the builder's commands are
// checked afterwards for any mention of them.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { ledger } from "../../src/agent.ts";
import { soloBuild } from "../../src/extras.ts";
import { configureIo } from "../../src/io.ts";
import { flushSpend, report } from "../../src/report.ts";
import { importRequirements } from "../../src/step1.ts";
import type { Spec } from "../../src/step1.ts";
import { scenariosStep } from "../../src/step2.ts";
import { buildLoop } from "../../src/step3.ts";
import { ROOT, cfg, exists, loadState, log, read, readJson, readYaml, runPaths, saveState, setStack, write, writeJson } from "../../src/util.ts";

const HERE = path.join(ROOT, "bench", "e2edev");
const argv = process.argv.slice(2);
const opt = (name: string, fallback?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const has = (name: string) => argv.includes(`--${name}`);

const e2edev = path.resolve(opt("e2edev") ?? "");
if (!opt("e2edev") || !exists(path.join(e2edev, "E2EDev_data"))) {
  console.error("Give the path to a clone of https://github.com/SCUNLP/E2EDev with --e2edev <path>. See bench/e2edev/README.md.");
  process.exit(1);
}
const model = opt("model", "claude-haiku-4-5")!;
const label = opt("label", model.replace(/^claude-/, "").replace(/[^A-Za-z0-9.-]+/g, "-"))!;
const systems = opt("systems", "factory,solo")!.split(",").map((s) => s.trim());
const picked = readJson(opt("projects", path.join(HERE, "projects.json"))!);
const projects: string[] = opt("only") ? opt("only")!.split(",").map((s) => s.trim()) : picked.projects;
const jobs = Math.max(1, Number(opt("jobs", "1")));
const outDir = path.join(HERE, "out", label);

// Every agent role uses the one model, so the comparison with the published table is like for like.
for (const role of Object.keys(cfg.models)) cfg.models[role] = model;
setStack("static"); // E2EDev apps are plain HTML, JS and CSS, opened from disk by the tests

/** Split prompt.txt into its summary and its numbered requirements, word for word. */
function parsePrompt(text: string) {
  const overview = /"overview":\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? "";
  const body = text.split("REQUIREMENTS:")[1]?.split("## Output Format")[0] ?? "";
  const parts = body.split(/^\s*- Requirement (\d+):[ \t]*$/m);
  const given: { statement: string; source: string }[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    let s = parts[i + 1].trim();
    if (s.startsWith('"') && s.endsWith('"') && s.indexOf('"', 1) === s.length - 1) s = s.slice(1, -1).trim();
    given.push({ statement: s, source: `prompt.txt, Requirement ${parts[i]}` });
  }
  return { summary: JSON.parse(`"${overview}"`), given };
}

const MEDIA = /\.(png|jpe?g|gif|webp|svg|ico|bmp|mp3|wav|ogg|m4a|mp4|webm|woff2?|ttf|otf)$/i;
function copyMedia(src: string, dst: string) {
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === "info" || e.name.startsWith(".")) continue;
    const s = path.join(src, e.name);
    if (e.isDirectory()) copyMedia(s, path.join(dst, e.name));
    else if (MEDIA.test(e.name)) {
      fs.mkdirSync(dst, { recursive: true });
      fs.copyFileSync(s, path.join(dst, e.name));
    }
  }
}

/** Copy the app files only: no factory records, no packages. */
const NOT_APP = new Set(["spec", ".factory", "node_modules", "dist", ".playwright-cli", "package.json", "package-lock.json"]);
function exportApp(src: string, dst: string) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true, filter: (p) => p === src || !NOT_APP.has(path.relative(src, p).split(path.sep)[0]) });
  const html = fs.readdirSync(dst).filter((f) => f.endsWith(".html"));
  return html.length === 1 ? null : `expected one .html file in the top folder, found ${html.length}`;
}

// Cost since a point in the ledger, or null when one of the agent tools used does not report cost.
const spend = (from: number) => (ledger.slice(from).every((e) => e.costKnown) ? ledger.slice(from).reduce((n, e) => n + e.costUsd, 0) : null);
const usd = (x: number | null) => (x === null ? null : +x.toFixed(3));

async function one(project: string) {
  const src = path.join(e2edev, "E2EDev_data", project);
  const run = runPaths(`e2e-${label}-${project}`);
  const manifestFile = path.join(outDir, "manifest", `${project}.json`);
  const m: any = exists(manifestFile) ? readJson(manifestFile) : { project, model, run: path.relative(ROOT, run.dir) };
  const promptText = read(path.join(src, "prompt.txt"));
  if (!exists(run.seed)) {
    write(run.seed, promptText); // verbatim: the same input every system in the paper received
    saveState(run, { ...loadState(run), stack: "static", benchmark: { name: "E2EDev", project, commit: picked.e2edev_commit } });
    copyMedia(path.join(src, "source_projcet"), path.join(run.dir, "assets"));
  }
  if (!exists(run.req)) {
    const { summary, given } = parsePrompt(promptText);
    importRequirements(run, summary, given, "the E2EDev benchmark (prompt.txt)");
  }

  if (systems.includes("factory") && !m.factory?.done) {
    log(`\n######## ${project}: softFac factory (${model})`);
    const mark = ledger.length;
    const started = Date.now();
    try {
      configureIo(null, true); // no person in a benchmark: scenario titles are accepted as written
      const spec = readYaml(run.req) as Spec;
      const sc = await scenariosStep(run, spec);
      const { summaries, best } = await buildLoop(run, spec, sc, { review: false }); // the benchmark measures build and test; no plan or review gates
      const problem = exportApp(run.final, path.join(outDir, "factory", project));
      const st = loadState(run);
      m.factory = {
        done: true,
        export_problem: problem,
        own_tests: { passed: best.passed, total: best.total, invalid: best.invalid, rounds_run: summaries.length, shipped_round: best.round },
        scenarios: { total: sc.all.length, hidden: sc.hiddenIds.length },
        builder_reached_outside: (st.audit ?? []).flatMap((a: any) => a.reached_outside ?? []),
        cost_usd_list_price: usd(spend(mark)),
        minutes: +((Date.now() - started) / 60000).toFixed(1),
      };
      report(run);
    } catch (e: any) {
      m.factory = { done: false, error: String(e.message ?? e).slice(0, 500), cost_usd_list_price: usd(spend(mark)) };
      flushSpend(run);
    }
    writeJson(manifestFile, m);
  }

  if (systems.includes("solo") && !m.solo?.done) {
    log(`\n######## ${project}: one builder alone (${model})`);
    const mark = ledger.length;
    const started = Date.now();
    try {
      const { ws, res, audit } = await soloBuild(run);
      const problem = exportApp(ws, path.join(outDir, "solo", project));
      m.solo = {
        done: true,
        export_problem: problem,
        builder_ok: res.ok,
        builder_reached_outside: audit.reached_outside,
        cost_usd_list_price: usd(spend(mark)),
        minutes: +((Date.now() - started) / 60000).toFixed(1),
      };
    } catch (e: any) {
      m.solo = { done: false, error: String(e.message ?? e).slice(0, 500), cost_usd_list_price: usd(spend(mark)) };
    }
    flushSpend(run);
    writeJson(manifestFile, m);
  }
  log(`######## ${project}: factory ${m.factory?.done ? "built" : m.factory?.error ? "FAILED" : "-"}, solo ${m.solo?.done ? "built" : m.solo?.error ? "FAILED" : "-"}`);
}

function combine() {
  const dir = path.join(outDir, "manifest");
  const rows = exists(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJson(path.join(dir, f))) : [];
  writeJson(path.join(outDir, "manifest.json"), { model, label, e2edev_commit: picked.e2edev_commit, projects: rows });
  log(`\nBuilt apps are in ${path.relative(process.cwd(), outDir)}/<system>/<project>. Score them with:\n  python bench/e2edev/score.py --e2edev ${path.relative(process.cwd(), e2edev) || "."} --label ${label}`);
}

async function main() {
  if (has("worker") || jobs === 1) {
    for (const p of projects) await one(p);
    if (!has("worker")) combine();
    return;
  }
  // Several workers, each in its own process with its own ports, sharing out the projects.
  const groups = Array.from({ length: Math.min(jobs, projects.length) }, (_, i) => projects.filter((_, j) => j % jobs === i));
  const rest = argv.filter((a, i) => !["--jobs", "--only"].includes(a) && !["--jobs", "--only"].includes(argv[i - 1]));
  await Promise.all(
    groups.map(
      (g, i) =>
        new Promise<void>((done) => {
          const child = spawn(process.execPath, [process.argv[1], ...rest, "--only", g.join(","), "--worker"], {
            env: { ...process.env, SOFTFAC_PORT_OFFSET: String((i + 1) * 100) },
            stdio: ["ignore", "pipe", "pipe"],
          });
          const tag = `[w${i + 1}] `;
          readline.createInterface({ input: child.stdout }).on("line", (l) => console.log(tag + l));
          readline.createInterface({ input: child.stderr }).on("line", (l) => console.error(tag + l));
          child.on("close", () => done());
        }),
    ),
  );
  combine();
}

main().catch((e) => {
  console.error(`\nStopped: ${e.message}`);
  process.exit(1);
});
