// One work item from Triage to Done. Used by the command line and by the worker that builds for a host app.
import path from "node:path";
import { configureIo } from "./io.ts";
import { evidenceForRun } from "./evidence.ts";
import { baseline } from "./extras.ts";
import { planStep } from "./plan.ts";
import { flushSpend, report } from "./report.ts";
import { requirementsStep } from "./step1.ts";
import { scenariosStep } from "./step2.ts";
import { buildLoop } from "./step3.ts";
import { illustrate } from "./art.ts";
import { isWidget, loadState, log, read, runPaths, saveState, setStack, setWidget } from "./util.ts";
import { publishWidget } from "./widget.ts";

export async function pipeline(id: string, opt: Record<string, string | true>) {
  const run = runPaths(id);
  const answers = typeof opt.answers === "string" ? read(path.resolve(opt.answers)).split("\n") : null;
  configureIo(answers, opt.yes === true);
  useStackOf(run);
  log(`Run ${id}   (${path.relative(process.cwd(), run.dir) || "."})`);
  try {
    stage(run, "triage");
    const spec = await requirementsStep(run);
    if (opt["stop-after"] === "1" || opt["stop-after"] === "triage") return report1(run);
    stage(run, "planning");
    const sc = await scenariosStep(run, spec);
    await planStep(run, spec, sc);
    if (opt["stop-after"] === "2" || opt["stop-after"] === "planning") return report1(run);
    await buildLoop(run, spec, sc);
    if (opt.baseline === true) await baseline(run);
    report(run);
    evidenceForRun(run);
    if (isWidget()) await illustrate(run); // the last step of building: the app's own illustration for its tile
    await publishWidget(run);
  } finally {
    flushSpend(run); // keep the cost record even when a step stops early
  }
}
function stage(run: ReturnType<typeof runPaths>, name: string) {
  const st = loadState(run);
  if (st.stage !== "done") saveState(run, { ...st, stage: name });
}
export function useStackOf(run: ReturnType<typeof runPaths>) {
  const st = loadState(run);
  setStack(st.stack === "static" ? "static" : "vite");
  setWidget(st.widget === true);
}
function report1(run: ReturnType<typeof runPaths>) {
  log(`\nStopped as asked. Continue with: factory resume ${run.id}`);
}

