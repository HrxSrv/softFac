// The factory's command line. This file and the ones it imports are plain code: they decide the order of work,
// who may see what, and when to stop. The agents do the thinking inside each step and nothing else.
import fs from "node:fs";
import path from "node:path";
import { configureIo } from "./io.ts";
import { baseline, plant } from "./extras.ts";
import { flushSpend, report } from "./report.ts";
import { requirementsStep } from "./step1.ts";
import { scenariosStep } from "./step2.ts";
import { buildLoop } from "./step3.ts";
import { ROOT, exists, loadState, log, read, runPaths, saveState, setStack, write } from "./util.ts";

const USAGE = `softFac: a software factory

  factory new "<your idea in your own words>" [--id name] [--baseline] [--stack static]
  factory new --from idea.txt [--id name]
  factory resume <id>            continue a run from where it stopped
  factory baseline <id>          give the same idea to one builder alone and score it with the same tests
  factory plant <id> [--bugs 5]  plant bugs in the shipped build and count how many the tester catches
  factory report <id>            rewrite the report

Options for new and resume:
  --answers <file>   take the owner's answers from a file, one per line (an empty line accepts what is proposed)
  --yes              accept every proposal without asking (for rehearsals; the report says no person confirmed)
  --stop-after <n>   stop after step 1 or 2
  --stack static     build plain HTML, JS and CSS files instead of a Vite + React app (new only)`;

function flags(argv: string[]) {
  const pos: string[] = [];
  const opt: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) pos.push(a);
    else if (["yes", "baseline"].includes(a.slice(2))) opt[a.slice(2)] = true;
    else opt[a.slice(2)] = argv[++i];
  }
  return { pos, opt };
}

async function pipeline(id: string, opt: Record<string, string | true>) {
  const run = runPaths(id);
  const answers = typeof opt.answers === "string" ? read(path.resolve(opt.answers)).split("\n") : null;
  configureIo(answers, opt.yes === true);
  useStackOf(run);
  log(`Run ${id}   (${path.relative(process.cwd(), run.dir) || "."})`);
  try {
    const spec = await requirementsStep(run);
    if (opt["stop-after"] === "1") return report1(run);
    const sc = await scenariosStep(run, spec);
    if (opt["stop-after"] === "2") return report1(run);
    await buildLoop(run, spec, sc);
    if (opt.baseline === true) await baseline(run);
    report(run);
  } finally {
    flushSpend(run); // keep the cost record even when a step stops early
  }
}
function useStackOf(run: ReturnType<typeof runPaths>) {
  setStack(loadState(run).stack === "static" ? "static" : "vite");
}
function report1(run: ReturnType<typeof runPaths>) {
  log(`\nStopped as asked. Continue with: factory resume ${run.id}`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opt } = flags(rest);
  if (cmd === "new") {
    const seed = typeof opt.from === "string" ? read(path.resolve(opt.from)) : pos.join(" ");
    if (!seed.trim()) throw new Error('Give the idea in quotes, or --from <file>.\n\n' + USAGE);
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(2, 12);
    const id = typeof opt.id === "string" ? opt.id : `run-${stamp}`;
    const run = runPaths(id);
    if (exists(run.seed)) throw new Error(`Run ${id} already exists. Use: factory resume ${id}`);
    write(run.seed, seed.trim() + "\n"); // kept exactly as typed; every later agent reads these words, not a summary
    saveState(run, { ...loadState(run), stack: opt.stack === "static" ? "static" : "vite" });
    await pipeline(id, opt);
  } else if (cmd === "resume" || cmd === "baseline" || cmd === "plant" || cmd === "report") {
    const id = pos[0];
    if (!id || !exists(runPaths(id).seed)) {
      const known = exists(path.join(ROOT, "runs")) ? fs.readdirSync(path.join(ROOT, "runs")).filter((d) => !d.startsWith(".")) : [];
      throw new Error(`Which run? Known runs: ${known.join(", ") || "none"}`);
    }
    const run = runPaths(id);
    if (cmd === "resume") await pipeline(id, opt);
    else {
      useStackOf(run);
      try {
        if (cmd === "baseline") await baseline(run);
        if (cmd === "plant") await plant(run, Number(opt.bugs ?? 5));
        report(run);
      } finally {
        flushSpend(run);
      }
    }
  } else log(USAGE);
}

main().catch((e) => {
  console.error(`\nThe factory stopped: ${e.message}`);
  process.exit(1);
});
