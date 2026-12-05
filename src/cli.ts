// The factory's command line. This file and the ones it imports are plain code: they decide the order of work,
// who may see what, and when to stop. The agents do the thinking inside each step and nothing else.
import fs from "node:fs";
import path from "node:path";
import { configureIo } from "./io.ts";
import { startDashboard } from "./dashboard.ts";
import { evidenceForRun, evidenceForTicket } from "./evidence.ts";
import { baseline, plant } from "./extras.ts";
import { flushSpend, report } from "./report.ts";
import { pipeline, useStackOf } from "./pipeline.ts";
import { runWorker } from "./worker.ts";
import { fileTicket, listTickets, workQueue } from "./ticket.ts";
import { ROOT, exists, loadState, log, read, runPaths, saveState, setStack, setWidget, write } from "./util.ts";
import { publishWidget } from "./widget.ts";
import { illustrate } from "./art.ts";

const USAGE = `softFac: a software factory. Stages: Intake, Triage, Planning, Building, Review, Done

  factory new "<your idea in your own words>" [--id name] [--baseline] [--stack static]
  factory new --from spec.md [--id name]   a spec handed over in the format of docs/intake.md
  factory resume <id>            continue a run from where it stopped

  factory ticket <id> "<a change you want, or a bug you found>" [--work]
                                 file a ticket on a product the factory has built
  factory work <id>              work through the ticket queue: decide, write checks, change, re-run every check, ship
  factory tickets <id>           list the tickets and what became of them

  factory baseline <id>          give the same idea to one builder alone and score it with the same tests
  factory plant <id> [--bugs 5]  plant bugs in the shipped build and count how many the tester catches
  factory report <id>            rewrite the report and the evidence pages
  factory art <id>               draw a widget's tile illustration again
  factory dashboard [--port 4400] open the factory floor: every run, live, in the browser
  factory worker --url <host> [--token <t>] [--once]
                                 build for a host app (loompa): take its approved ideas, report each stage,
                                 hand back a tested widget. See docs/loompa.md

Options for new, resume and work:
  --answers <file>   take the owner's answers from a file, one per line (an empty line accepts what is proposed)
  --yes              accept every proposal without asking (for rehearsals; the report says no person confirmed)
  --stop-after <s>   stop after triage or planning (1 or 2 also work)
  --stack static     build plain HTML, JS and CSS files instead of a Vite + React app (new only)
  --widget           ship one self-contained file for a sandboxed iframe in a host app, tested at widget size (new only)
  --name, --description, --source   what the host shows on the widget's card, and where the request came from (new only)`;

function flags(argv: string[]) {
  const pos: string[] = [];
  const opt: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) pos.push(a);
    else if (["yes", "baseline", "work", "widget", "once"].includes(a.slice(2))) opt[a.slice(2)] = true;
    else opt[a.slice(2)] = argv[++i];
  }
  return { pos, opt };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opt } = flags(rest);
  if (cmd === "dashboard") {
    startDashboard(Number(opt.port ?? 4400));
    return;
  }
  if (cmd === "worker") {
    if (typeof opt.url !== "string") throw new Error("Say which host to build for: factory worker --url https://<host> [--token <token>]");
    await runWorker({ url: opt.url, token: typeof opt.token === "string" ? opt.token : process.env.FACTORY_TOKEN, once: opt.once === true });
    return;
  }
  if (cmd === "new") {
    const seed = typeof opt.from === "string" ? read(path.resolve(opt.from)) : pos.join(" ");
    if (!seed.trim()) throw new Error('Give the idea in quotes, or --from <file>.\n\n' + USAGE);
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(2, 12);
    const id = typeof opt.id === "string" ? opt.id : `run-${stamp}`;
    const run = runPaths(id);
    if (exists(run.seed)) throw new Error(`Run ${id} already exists. Use: factory resume ${id}`);
    write(run.seed, seed.trim() + "\n"); // kept exactly as typed; every later agent reads these words, not a summary
    const str = (k: string) => (typeof opt[k] === "string" ? (opt[k] as string) : undefined);
    saveState(run, { ...loadState(run), stack: opt.stack === "static" ? "static" : "vite", widget: opt.widget === true, stage: "intake", intake: { from: typeof opt.from === "string" ? path.basename(opt.from) : "typed", at: new Date().toISOString(), name: str("name"), description: str("description"), source: str("source") } });
    log(`\nIntake  Work item ${id} from ${typeof opt.from === "string" ? path.basename(opt.from) : "the typed request"}: ${seed.trim().split("\n").find((l) => l.trim() && !l.startsWith("#"))?.slice(0, 100) ?? ""}`);
    await pipeline(id, opt);
  } else if (["resume", "baseline", "plant", "report", "ticket", "work", "tickets", "art"].includes(cmd)) {
    const id = pos[0];
    if (!id || !exists(runPaths(id).seed)) {
      const known = exists(path.join(ROOT, "runs")) ? fs.readdirSync(path.join(ROOT, "runs")).filter((d) => !d.startsWith(".")) : [];
      throw new Error(`Which run? Known runs: ${known.join(", ") || "none"}`);
    }
    const run = runPaths(id);
    if (cmd === "resume") await pipeline(id, opt);
    else if (cmd === "tickets") {
      const all = listTickets(run);
      if (!all.length) log("No tickets yet. File one with: factory ticket " + id + ' "<what you want>"');
      for (const t of all) log(`${t.id}  ${t.status.padEnd(14)} ${t.outcome?.version ? `v${t.outcome.version}  ` : ""}${t.text.replace(/\s+/g, " ").slice(0, 90)}`);
    } else {
      useStackOf(run);
      const answers = typeof opt.answers === "string" ? read(path.resolve(opt.answers)).split("\n") : null;
      configureIo(answers, opt.yes === true);
      try {
        if (cmd === "ticket") {
          const text = typeof opt.from === "string" ? read(path.resolve(opt.from)) : pos.slice(1).join(" ");
          if (!text.trim()) throw new Error('Say what you want in quotes: factory ticket ' + id + ' "<a change you want, or a bug you found>"');
          const t = fileTicket(run, text);
          log(`Ticket ${t.id} is in the queue for ${id}.${opt.work === true ? "" : ` Work the queue with: factory work ${id}`}`);
        }
        if (cmd === "work" || (cmd === "ticket" && opt.work === true)) await workQueue(run);
        if (cmd === "art") {
          await illustrate(run, { redo: true });
          await publishWidget(run);
        }
        if (cmd === "baseline") await baseline(run);
        if (cmd === "plant") await plant(run, Number(opt.bugs ?? 5));
        if (cmd !== "ticket" || opt.work === true) report(run);
        if (cmd === "report") {
          evidenceForRun(run);
          for (const t of listTickets(run)) evidenceForTicket(run, t.id);
        }
        if (cmd === "work" || cmd === "report" || (cmd === "ticket" && opt.work === true)) await publishWidget(run);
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
