// Review: a reviewer who did not write the code reads it in its own session. Blocking findings go back to the
// builder once, every check is run again, and the fix is kept only if nothing that passed before now fails.
// Then a person decides whether it ships. Used for a new product and for every ticket.
import fs from "node:fs";
import path from "node:path";
import { askData, runAgent } from "./agent.ts";
import { ask } from "./io.ts";
import { cfg, copyDir, exists, log, prompt, read, readJson, toYaml, writeJson } from "./util.ts";
import type { Run } from "./util.ts";
import type { Spec } from "./step1.ts";
import type { Scenario } from "./step2.ts";
import type { Summary } from "./tester.ts";
import { BUILDER_ALLOWED, BUILDER_TOOLS, afterBuilder, testWorkspace } from "./step3.ts";
import { planPaths } from "./plan.ts";

export type Finding = { id: string; severity: "blocking" | "advice"; requirement?: string; file: string; line?: number; problem: string; fix: string };
export type ReviewResult = {
  decision: "ship" | "held";
  by: string;
  reason?: string;
  snapshot: string; // the code that ships (or would have)
  summary: Summary; // its test results
  review_summary: string;
  findings: Finding[];
  fix?: { attempted: string[]; kept: boolean; why: string; before: string; after: string };
  at: string;
};
export type ReviewIn = {
  run: Run;
  spec: Spec;
  scenarios: Scenario[];
  best: Summary;
  bestSnapshot: string;
  dir: string; // where the review's files go
  labelPrefix: string; // "" or "T002-"
  tag: string; // browser session name
  state: any; // holds builderSession
  save: () => void;
  what: string; // "version 1", "T002 as version 2"
  mustNotShip?: (s: Summary) => string | null; // a ticket's own gate, applied to a fixed build too
};

const line = (s: Summary) => `${s.passed} of ${s.total} checks pass, ${s.must_met} of ${s.must_total} must requirements met`;

function check(v: any): string | null {
  if (typeof v.summary !== "string") return "summary is missing";
  if (!Array.isArray(v.findings)) return "findings must be a list (it may be empty)";
  for (const f of v.findings) {
    if (!/^F\d+$/.test(f?.id ?? "")) return `finding id "${f?.id}" must look like F1`;
    if (f.severity !== "blocking" && f.severity !== "advice") return `${f.id}: severity must be blocking or advice`;
    if (typeof f.problem !== "string" || typeof f.fix !== "string") return `${f.id}: problem and fix are needed`;
  }
  return null;
}

const describe = (f: Finding) => `${f.id} [${f.severity}]${f.requirement ? ` ${f.requirement}` : ""} ${f.file}${f.line ? `:${f.line}` : ""}: ${f.problem} Fix: ${f.fix}`;

/** Put a snapshot back into the workspace, keeping the installed packages. */
function restoreSnapshot(run: Run, snapshot: string) {
  for (const e of fs.readdirSync(run.workspace)) if (e !== "node_modules") fs.rmSync(path.join(run.workspace, e), { recursive: true, force: true });
  copyDir(snapshot, run.workspace);
}

export async function reviewStep(r: ReviewIn): Promise<ReviewResult> {
  const out = path.join(r.dir, "review.json");
  const prev: ReviewResult | null = exists(out) ? readJson(out) : null;
  if (prev?.decision === "ship") {
    log(`  Already reviewed and approved to ship by ${prev.by}`);
    return prev;
  }
  log(`\nReview  A reviewer who did not write the code reads it; then you decide`);
  if (prev) {
    // Held earlier: the review stands; only the decision is asked again.
    log(`  Reviewed earlier and held by ${prev.by}: ${prev.reason}`);
    return decide(r, out, prev.snapshot, prev.summary, { summary: prev.review_summary, findings: prev.findings }, prev.fix);
  }

  // 1. Read-only review of the exact code that was tested, in its own session.
  const code = path.join(r.dir, "code");
  fs.rmSync(code, { recursive: true, force: true });
  copyDir(r.bestSnapshot, code);
  const pp = planPaths(r.run);
  const results = r.scenarios.map((s) => `${s.id} ${(r.best.scenarios[s.id]?.verdict ?? "not run").padEnd(8)} ${s.title}`).join("\n");
  let review: { summary: string; findings: Finding[] };
  try {
    const { value } = await askData(
      {
        role: "reviewer",
        label: `${r.labelPrefix}reviewer`,
        cwd: code,
        transcripts: r.run.transcripts,
        tools: "Read,Glob,Grep",
        allowed: ["Read", "Glob", "Grep"],
        prompt: prompt("reviewer", { requirements: toYaml(r.spec.requirements.map(({ status, ...x }) => x)), plan: exists(pp.md) ? read(pp.md) : "(no plan was written)", results }),
      },
      check,
    );
    review = value;
  } catch (e: any) {
    log(`  … the reviewer gave no usable answer (${e.message.slice(0, 100)}); you decide on the test results alone`);
    review = { summary: "The reviewer gave no usable answer.", findings: [] };
  }
  const blocking = review.findings.filter((f) => f.severity === "blocking");
  const advice = review.findings.filter((f) => f.severity === "advice");
  log(`  ${review.summary}`);
  log(`  ${blocking.length} blocking, ${advice.length} advice`);
  for (const f of review.findings) log(`    ${f.severity === "blocking" ? "✗" : "·"} ${describe(f)}`);

  // 2. Blocking findings go back to the builder once; every check runs again; the fix is kept only if nothing regressed.
  let snapshot = r.bestSnapshot;
  let summary = r.best;
  let fix: ReviewResult["fix"];
  if (blocking.length) {
    log(`  The builder is fixing the blocking finding(s); then every check runs again`);
    restoreSnapshot(r.run, r.bestSnapshot);
    const session = `b-${r.tag}-rv`;
    const opts = { role: "builder", cwd: r.run.workspace, transcripts: r.run.transcripts, tools: BUILDER_TOOLS, allowed: BUILDER_ALLOWED, env: { PW_SESSION: session } };
    const p = prompt("builder-review", { findings: blocking.map(describe).join("\n\n"), port: cfg.ports.builder });
    let res = r.state.builderSession ? await runAgent({ ...opts, label: `${r.labelPrefix}builder-review-fix`, resume: r.state.builderSession, prompt: p }) : null;
    if (!res || (!res.ok && !res.sessionId)) res = await runAgent({ ...opts, label: `${r.labelPrefix}builder-review-fix-fresh`, prompt: p });
    if (res.sessionId) r.state.builderSession = res.sessionId;
    r.save();
    await afterBuilder(r.run, res, cfg.ports.builder, session, []);
    const rdir = path.join(r.dir, "retest");
    fs.rmSync(path.join(rdir, "snapshot"), { recursive: true, force: true });
    copyDir(r.run.workspace, path.join(rdir, "snapshot"));
    log(`  Re-running all ${r.scenarios.length} checks on the fixed build`);
    const after = await testWorkspace({ run: r.run, spec: r.spec, hiddenIds: [] }, r.scenarios, "review", `${r.tag}-rv`, rdir);
    writeJson(path.join(rdir, "summary.json"), after);
    const broke = r.scenarios.filter((s) => r.best.scenarios[s.id]?.verdict === "pass" && after.scenarios[s.id]?.verdict !== "pass").map((s) => s.id);
    const gate = r.mustNotShip?.(after) ?? null;
    const kept = after.build_ok && !broke.length && after.must_met >= r.best.must_met && !gate;
    const why = kept ? "nothing that passed before fails" : !after.build_ok ? "the fixed build does not build" : broke.length ? `it broke ${broke.join(", ")}` : gate ?? "fewer must requirements met";
    fix = { attempted: blocking.map((f) => f.id), kept, why, before: line(r.best), after: line(after) };
    if (kept) {
      snapshot = path.join(rdir, "snapshot");
      summary = after;
      log(`  Fix kept: ${line(after)}`);
    } else {
      restoreSnapshot(r.run, r.bestSnapshot);
      log(`  Fix thrown away (${why}); the reviewed build stays: ${line(r.best)}`);
    }
  }

  return decide(r, out, snapshot, summary, review, fix);
}

/** A person decides whether it ships, seeing the test results and the review. */
async function decide(r: ReviewIn, out: string, snapshot: string, summary: Summary, review: { summary: string; findings: Finding[] }, fix: ReviewResult["fix"]): Promise<ReviewResult> {
  const blocking = review.findings.filter((f) => f.severity === "blocking");
  const advice = review.findings.filter((f) => f.severity === "advice");
  const open = fix?.kept ? advice : review.findings;
  log(`\n  Ready to ship ${r.what}: ${line(summary)}`);
  if (blocking.length) log(`  Blocking findings: ${fix?.kept ? "fixed and every check re-run" : "NOT fixed"}`);
  if (open.length) log(`  Open findings: ${open.map((f) => f.id).join(", ")}`);
  let a = await ask(`\n  Ship ${r.what}? Press Enter to ship, or type why not:`);
  // With nobody deciding, the factory ships only a clean result: no failing check, no unmet must requirement,
  // no blocking finding left open. Anything else waits for a person.
  if (a.by === "auto") {
    const why = !summary.build_ok ? "the build fails" : summary.failed ? `${summary.failed} check(s) fail` : summary.must_met < summary.must_total ? `${summary.must_total - summary.must_met} must requirement(s) not met` : blocking.length && !fix?.kept ? `${blocking.length} blocking finding(s) not fixed` : null;
    if (why) a = { ...a, text: `automatic gate: ${why}` };
  }
  const held = !!a.text && !/^(y|yes|ship|ok)$/i.test(a.text);
  const by = a.by === "human" ? "the owner" : a.by === "auto" ? "nobody (accepted automatically with --yes)" : "the owner (answers file)";
  const result: ReviewResult = { decision: held ? "held" : "ship", by, reason: held ? a.text : undefined, snapshot, summary, review_summary: review.summary, findings: review.findings, fix, at: new Date().toISOString() };
  writeJson(out, result);
  log(held ? `  Held by ${by}: ${a.text}` : `  Approved to ship by ${by}`);
  return result;
}
