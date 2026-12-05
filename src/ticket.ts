// Tickets: change requests and bug reports on a product the factory has already built.
// Each ticket goes through the same stations as a new product, scaled down to the change:
//   what does it change -> the owner's decisions -> checks written first -> checks run on the old version ->
//   build -> every check re-run, old and new -> ship only if nothing that worked is broken.
import fs from "node:fs";
import path from "node:path";
import { askData, runAgent } from "./agent.ts";
import { evidenceForTicket } from "./evidence.ts";
import { ask } from "./io.ts";
import { flushSpend } from "./report.ts";
import type { Requirement, Spec } from "./step1.ts";
import { addScenarios, loadScenarios, retireScenarios, tidyScenarios, undoScenarioChanges } from "./step2.ts";
import { BUILDER_ALLOWED, BUILDER_TOOLS, restoreWorkspace, runLoop, ship, testWorkspace, writeSpecIntoWorkspace } from "./step3.ts";
import { reviewStep } from "./review.ts";
import type { Summary } from "./tester.ts";
import { cfg, copyDir, exists, loadState, log, prompt, read, readJson, readYaml, saveState, toYaml, write, writeJson, writeYaml } from "./util.ts";
import type { Run } from "./util.ts";

export type Ticket = {
  id: string;
  text: string; // the owner's words, exactly as filed
  filed_at: string;
  status: "queued" | "in_progress" | "shipped" | "failed" | "not_reproduced" | "rejected" | "held";
  outcome?: any;
};
export type Delta = {
  kind: "change" | "bug" | "nothing";
  summary: string;
  reason?: string;
  added: Requirement[];
  changed: { id: string; from: string; to: string }[];
  removed: Requirement[];
  bug_of: string[];
  answers: any[];
  confirmed_by: string;
};

const ticketFile = (run: Run, id: string) => path.join(run.tickets, id, "ticket.yaml");
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 110);

export function listTickets(run: Run): Ticket[] {
  if (!exists(run.tickets)) return [];
  return fs
    .readdirSync(run.tickets)
    .filter((d) => exists(ticketFile(run, d)))
    .sort()
    .map((d) => readYaml(ticketFile(run, d)) as Ticket);
}

export function fileTicket(run: Run, text: string): Ticket {
  const n = listTickets(run).length + 1;
  const t: Ticket = { id: `T${String(n).padStart(3, "0")}`, text: text.trim(), filed_at: new Date().toISOString(), status: "queued" };
  writeYaml(ticketFile(run, t.id), t);
  return t;
}

/** What the change means in words, for people and for the agents downstream. */
export function describeDelta(d: Delta): string {
  if (d.kind === "bug") return `No requirement changes. The product is not doing what ${d.bug_of.join(", ")} already ${d.bug_of.length > 1 ? "say" : "says"}.`;
  const out: string[] = [];
  for (const r of d.added) out.push(`Added ${r.id} [${r.priority}]: ${r.statement}`);
  for (const c of d.changed) out.push(`Changed ${c.id}: ${c.to}\n  (it used to say: ${c.from})`);
  for (const r of d.removed) out.push(`Removed ${r.id}: ${r.statement}`);
  return out.join("\n");
}

/** Station 1: what does the request change, and what does the owner need to decide? */
async function analyse(run: Run, t: Ticket, spec: Spec, dir: string): Promise<Delta> {
  const base = { role: "spec", cwd: dir, transcripts: run.transcripts };
  const ids = new Set(spec.requirements.map((r) => r.id));
  const check = (wantQuestions: boolean) => (v: any): string | null => {
    if (!["change", "bug", "nothing"].includes(v.kind)) return "kind must be change, bug or nothing";
    for (const k of ["add", "change", "remove", "bug_of", "questions"]) v[k] = Array.isArray(v[k]) ? v[k] : [];
    for (const a of v.add) {
      if (typeof a?.statement !== "string" || a.statement.trim().length < 15) return "every added requirement needs a statement";
      if (a.priority !== "must" && a.priority !== "should") return "every added requirement needs priority must or should";
      if (a.origin !== "human" && a.origin !== "assumed") return "every added requirement needs origin human or assumed";
    }
    for (const c of v.change) {
      if (!ids.has(c?.id)) return `change: there is no requirement "${c?.id}"`;
      if (typeof c.statement !== "string" || c.statement.trim().length < 15) return `change ${c.id}: give the complete new statement`;
    }
    for (const id of [...v.remove, ...v.bug_of]) if (!ids.has(id)) return `there is no requirement "${id}"`;
    const touched = v.add.length + v.change.length + v.remove.length;
    if (v.kind === "change" && !touched) return "kind change must add, change or remove at least one requirement";
    if (v.kind === "bug" && !v.bug_of.length) return "kind bug must name the requirements the product is failing in bug_of";
    if (v.kind === "bug" && touched) return "a bug changes no requirements; if the requirements change, use kind change";
    if (v.kind === "nothing" && !String(v.reason ?? "").trim()) return "kind nothing needs a reason";
    if (spec.requirements.length + v.add.length - v.remove.length > 14) return "that would make more than 14 requirements; reword existing ones instead of adding";
    if (wantQuestions && v.questions.length > cfg.maxTicketQuestions) return `ask at most ${cfg.maxTicketQuestions} questions`;
    for (const q of v.questions) if (typeof q?.text !== "string" || q.default === undefined) return "every question needs text and default";
    return null;
  };

  let out = await askData(
    { ...base, label: `${t.id}-analyst`, prompt: prompt("ticket-analyst", { summary: spec.summary, requirements: toYaml(spec.requirements.map(({ status, ...r }) => r)), ticket: t.text, max_questions: cfg.maxTicketQuestions }) },
    check(true),
  );
  const answers: any[] = [];
  const questions: any[] = out.value.questions;
  for (const [i, q] of questions.entries()) {
    const a = await ask(`\n  Question ${i + 1} of ${questions.length}: ${q.text}\n  (Enter accepts: ${q.default})`);
    answers.push({ id: `Q${i + 1}`, question: q.text, default: String(q.default), answer: a.text || "(accepted)", by: a.by });
  }
  if (answers.length) out = await askData({ ...base, label: `${t.id}-analyst-answers`, resume: out.res.sessionId, prompt: prompt("ticket-answers", { answers: toYaml(answers) }) }, check(false));

  let confirmedBy = "human";
  for (let changes = 0; ; ) {
    const v = out.value;
    log(`\n  ${String(v.summary ?? "").trim()}`);
    if (v.kind === "nothing") log(`  Nothing to build: ${v.reason}`);
    else if (v.kind === "bug") log(`  No requirement changes: the product is not doing what ${v.bug_of.join(", ")} already ${v.bug_of.length > 1 ? "say" : "says"}.`);
    else {
      for (const a of v.add) log(`    + new [${a.priority}] ${a.origin === "human" ? "(yours)  " : "(assumed)"} ${a.statement}`);
      for (const c of v.change) log(`    ~ ${c.id} becomes: ${c.statement}\n        was: ${spec.requirements.find((r) => r.id === c.id)?.statement}`);
      for (const id of v.remove) log(`    - ${id} removed: ${spec.requirements.find((r) => r.id === id)?.statement}`);
    }
    const a = await ask(`\n  Press Enter to confirm, or type what to change.`);
    confirmedBy = a.by;
    if (!a.text) break;
    if (++changes > 3) throw new Error("Too many rounds of changes on this ticket.");
    answers.push({ id: `change-${changes}`, question: "Requested change at confirmation", default: "", answer: a.text, by: a.by });
    out = await askData(
      { ...base, label: `${t.id}-analyst-change-${changes}`, resume: out.res.sessionId, prompt: `The owner read that and replied, in their exact words:\n\n<reply>\n${a.text}\n</reply>\n\nUpdate your answer to match. Answer with the complete JSON and nothing else, with an empty questions list.` },
      check(false),
    );
  }
  writeYaml(path.join(dir, "answers.yaml"), { answers });

  const v = out.value;
  const delta: Delta = { kind: v.kind, summary: String(v.summary ?? "").trim(), added: [], changed: [], removed: [], bug_of: v.bug_of, answers, confirmed_by: confirmedBy };
  if (v.kind === "nothing") return { ...delta, reason: String(v.reason).trim() };
  if (v.kind === "bug") return delta;

  // Apply the change to the requirements. Only this script marks a requirement confirmed.
  write(path.join(dir, "requirements.before.yaml"), read(run.req));
  const next: any = structuredClone(spec);
  let n = Math.max(0, ...[...next.requirements, ...(next.removed ?? [])].map((r: any) => Number(String(r.id).slice(1)) || 0));
  for (const c of v.change) {
    const r = next.requirements.find((x: any) => x.id === c.id);
    delta.changed.push({ id: c.id, from: r.statement, to: String(c.statement).trim() });
    (r.history ??= []).push({ statement: r.statement, until: t.id });
    Object.assign(r, { statement: String(c.statement).trim(), origin: c.origin === "assumed" ? "assumed" : "human", source: `ticket ${t.id}`, status: "confirmed" });
  }
  for (const id of v.remove) {
    const r = next.requirements.find((x: any) => x.id === id);
    delta.removed.push(r);
    (next.removed ??= []).push({ ...r, removed_by: t.id });
    next.requirements = next.requirements.filter((x: any) => x.id !== id);
  }
  for (const a of v.add) {
    const r: Requirement = { id: `R${++n}`, statement: String(a.statement).trim(), origin: a.origin, source: `ticket ${t.id}`, priority: a.priority, status: "confirmed" };
    next.requirements.push(r);
    delta.added.push(r);
  }
  writeYaml(run.req, next);
  return delta;
}

/** Station 2: checks for the change, written before the change is built. */
async function ticketScenarios(run: Run, t: Ticket, spec: Spec, delta: Delta, dir: string): Promise<{ added: string[]; retired: string[] }> {
  const sc = loadScenarios(run);
  const full = [...delta.added.map((r) => r.id), ...delta.changed.map((c) => c.id)];
  const repro = delta.bug_of;
  const replaced = new Set([...delta.changed.map((c) => c.id), ...delta.removed.map((r) => r.id)]);
  const retire = sc.all.filter((s) => replaced.has(s.requirement)).map((s) => s.id);
  let fresh: any[] = [];

  if (full.length + repro.length) {
    const involved = new Set([...full, ...repro]);
    const min = cfg.minScenariosPerRequirement;
    const task = [
      full.length ? `- For each of ${full.join(", ")}: a complete set of at least ${min} scenarios, at least one of them edge or negative. Existing checks for a reworded requirement will be replaced by yours, so cover the whole requirement, not only the part that changed.` : "",
      repro.length ? `- For each of ${repro.join(", ")}: at least one scenario that shows the reported problem. It must fail on the product as it is today and pass once the problem is fixed. Do not repeat the existing checks.` : "",
    ].filter(Boolean).join("\n");
    const check = (allowUnclear: boolean) => (v: any): string | null => {
      if (!Array.isArray(v.scenarios)) return "scenarios must be a list";
      const per: Record<string, any[]> = {};
      for (const s of v.scenarios) {
        if (!involved.has(s?.requirement)) return `write scenarios only for ${[...involved].join(", ")}; found one for "${s?.requirement}"`;
        if (!["happy", "edge", "negative"].includes(s.kind)) return `"${s.title}": kind must be happy, edge or negative`;
        if (typeof s.title !== "string" || !s.title.trim()) return "every scenario needs a title";
        if (!Array.isArray(s.when) || !s.when.length) return `"${s.title}": when must list at least one user action`;
        if (!Array.isArray(s.expect) || !s.expect.length) return `"${s.title}": expect must list at least one expectation`;
        for (const e of s.expect) if (!["present", "absent", "judged"].includes(e?.type) || typeof e.text !== "string" || !e.text.trim()) return `"${s.title}": every expectation needs a type and a text`;
        (per[s.requirement] ??= []).push(s);
      }
      const unclear = new Set<string>((v.unclear ?? []).map((u: any) => u.requirement));
      if (unclear.size && !allowUnclear) return "the owner has answered; write the scenarios and leave unclear empty";
      for (const id of full) {
        if (unclear.has(id)) continue;
        if ((per[id] ?? []).length < min) return `${id} has ${(per[id] ?? []).length} scenarios; write at least ${min}`;
        if (!per[id].some((s) => s.kind !== "happy")) return `${id} needs at least one edge or negative scenario`;
      }
      for (const id of repro) if (!unclear.has(id) && !(per[id] ?? []).length) return `${id} needs at least one scenario that shows the reported problem`;
      return null;
    };
    const base = { role: "scenario", cwd: dir, transcripts: run.transcripts };
    const existing = sc.all.filter((s) => involved.has(s.requirement)).map((s) => `${s.requirement}: ${s.title}`).join("\n") || "(none)";
    let out = await askData(
      { ...base, label: `${t.id}-scenarios`, prompt: prompt("scenario-ticket", { ticket: t.text, answers: toYaml(delta.answers), delta: describeDelta(delta), requirements: toYaml(spec.requirements.map(({ status, ...r }) => r)), existing, task }) },
      check(true),
    );
    const unclear: any[] = out.value.unclear ?? [];
    if (unclear.length) {
      const told: string[] = [];
      for (const u of unclear) {
        const a = await ask(`\n  The scenario writer cannot say what should happen for ${u.requirement}.\n  ${u.question}`);
        told.push(`${u.requirement}: ${u.question}\nOwner's answer, verbatim: ${a.text || "(no answer; use your best judgement and keep the expectation of type judged)"}`);
      }
      out = await askData({ ...base, label: `${t.id}-scenarios-clarified`, resume: out.res.sessionId, prompt: `The owner answered your questions:\n\n${told.join("\n\n")}\n\nNow answer with the complete JSON, with an empty unclear list.` }, check(false));
    }
    for (let changes = 0; ; ) {
      log(`  ${out.value.scenarios.length} new check(s) for this ticket:`);
      for (const s of out.value.scenarios) log(`      ${String(s.requirement).padEnd(4)} ${String(s.kind).padEnd(8)} ${s.title}`);
      const a = await ask(`\n  Press Enter to accept these checks, or type what to change.`);
      if (!a.text) break;
      if (++changes > 3) throw new Error("Too many rounds of changes to the checks.");
      out = await askData({ ...base, label: `${t.id}-scenarios-change-${changes}`, resume: out.res.sessionId, prompt: `The owner skimmed the titles and asked for this change, in their exact words:\n\n<change>\n${a.text}\n</change>\n\nApply it and answer with the complete JSON, with an empty unclear list.` }, check(false));
    }
    fresh = tidyScenarios(out.value.scenarios.map((s: any) => ({ ...s, id: "new" })), spec).scenarios;
  }
  // Old checks of a reworded or removed requirement go out of use; the new ones take their place.
  retireScenarios(run, retire, t.id);
  const added = addScenarios(run, fresh, t.id);
  writeYaml(path.join(dir, "new-scenarios.yaml"), { scenarios: loadScenarios(run).all.filter((s) => added.includes(s.id)) });
  if (retire.length) log(`  ${retire.length} earlier check(s) no longer apply and were retired`);
  return { added, retired: retire };
}

/** Which checks pass on the version in use. Older runs did not record it, so fall back to their shipped round. */
function passingNow(run: Run, state: any): string[] {
  if (state.passing) return state.passing;
  const f = path.join(run.rounds, String(state.best_round), "summary.json");
  return exists(f) ? Object.entries(readJson(f).scenarios).filter(([, x]: any) => x.verdict === "pass").map(([id]) => id) : [];
}

async function workTicket(run: Run, t: Ticket) {
  const dir = path.join(run.tickets, t.id);
  const stFile = path.join(dir, "state.json");
  const st: any = exists(stFile) ? readJson(stFile) : {};
  const save = () => writeJson(stFile, st);
  const close = (status: Ticket["status"], outcome: any) => {
    t.status = status;
    t.outcome = { ...outcome, closed_at: new Date().toISOString() };
    writeYaml(ticketFile(run, t.id), t);
  };
  t.status = "in_progress";
  writeYaml(ticketFile(run, t.id), t);
  log(`\nTicket ${t.id}  ${oneLine(t.text)}`);
  const runState = loadState(run);
  const version: number = runState.version ?? 1;
  if (!exists(path.join(run.versions, "v1")) && version === 1) copyDir(run.final, path.join(run.versions, "v1"));
  const wasPassing = passingNow(run, runState);

  // 1. What does it change? The owner decides what the request leaves open, and confirms.
  if (!st.delta) {
    st.delta = await analyse(run, t, readYaml(run.req) as Spec, dir);
    save();
  }
  const delta: Delta = st.delta;
  if (delta.kind === "nothing") {
    log(`  Closed with nothing to build: ${delta.reason}`);
    return close("rejected", { reason: delta.reason });
  }
  const spec = readYaml(run.req) as Spec;

  // 2. Checks for the change, written before the change is built.
  if (!st.scenarios) {
    st.scenarios = await ticketScenarios(run, t, spec, delta, dir);
    save();
  }
  const sc = loadScenarios(run);
  const added: string[] = st.scenarios.added;
  const fresh = sc.all.filter((s) => added.includes(s.id));
  const undo = async () => {
    if (exists(path.join(dir, "requirements.before.yaml"))) write(run.req, read(path.join(dir, "requirements.before.yaml")));
    undoScenarioChanges(run, added, st.scenarios.retired, path.join(dir, "scenarios-not-shipped"));
    await restoreWorkspace(run);
  };

  // 3. Run the new checks against the version in use. A check that already passes proves nothing about the change,
  //    and a bug report whose check passes has not been reproduced.
  if (fresh.length && !st.before) {
    await restoreWorkspace(run);
    log(`  Before the change: running the ${fresh.length} new check(s) against version ${version}`);
    const b = await testWorkspace({ run, spec, hiddenIds: [] }, fresh, "before", `${run.id}-${t.id}-before`, path.join(dir, "before"));
    const of = (v: string) => Object.entries(b.scenarios).filter(([, x]) => x.verdict === v).map(([id]) => id);
    st.before = { build_ok: b.build_ok, failed: of("fail"), passed: of("pass"), invalid: of("invalid") };
    save();
    const f = st.before.failed.length;
    log(`  Before the change: ${f} of ${fresh.length} fail${f === fresh.length ? ", as checks for something not yet built should" : ""}${st.before.passed.length ? `; ${st.before.passed.length} already pass` : ""}`);
  }
  if (delta.kind === "bug" && st.before && st.before.failed.length === 0) {
    log(`  Not reproduced: the check(s) written for this report pass on version ${version}. Nothing was changed.`);
    await undo();
    return close("not_reproduced", { version, checks_written: fresh.length, could_not_be_judged: st.before.invalid });
  }

  // 4. Build the change, re-run every check the product has, and fix what fails.
  const session = `b-${run.id}-${t.id}`;
  const { summaries, best } = await runLoop({
    run,
    spec,
    scenarios: sc.all,
    hiddenIds: [],
    roundsDir: path.join(dir, "rounds"),
    tag: `${run.id}-${t.id}`,
    labelPrefix: `${t.id}-`,
    failDir: (round) => `${t.id}-round-${round}`,
    state: (st.loop ??= {}),
    save,
    describeFirst: `  Round 1: the builder is making the change (${sc.all.length} checks in all: ${fresh.length} new, ${sc.all.length - fresh.length} from before)`,
    firstBuild: async () => {
      await restoreWorkspace(run);
      writeSpecIntoWorkspace(run, spec, sc.all);
      writeYaml(path.join(run.workspace, "spec", "tickets", `${t.id}.yaml`), { id: t.id, request: t.text, answers: delta.answers, change: describeDelta(delta) });
      const new_note = fresh.length ? `${fresh.length} of them are new for this request: ${added.join(", ")}.` : "None of them is new for this request.";
      return runAgent({ role: "builder", label: `${t.id}-builder-round1`, cwd: run.workspace, transcripts: run.transcripts, tools: BUILDER_TOOLS, allowed: BUILDER_ALLOWED, env: { PW_SESSION: session }, prompt: prompt("builder-ticket", { ticket_id: t.id, ticket: t.text, delta: describeDelta(delta), new_note, port: cfg.ports.builder }) });
    },
  });

  // 5. The gate. A change ships only if its own checks pass and nothing that passed before now fails.
  const verdict = (id: string) => best.scenarios[id]?.verdict;
  const earlier = sc.all.filter((s) => !added.includes(s.id)).map((s) => s.id);
  const regressions = earlier.filter((id) => wasPassing.includes(id) && verdict(id) === "fail");
  const newFailing = added.filter((id) => verdict(id) === "fail");
  const facts = {
    rounds_run: summaries.length,
    new_checks: added.length,
    new_passing: added.filter((id) => verdict(id) === "pass").length,
    failed_before_the_change: st.before?.failed.length ?? 0,
    earlier_checks_rerun: earlier.length,
    earlier_still_passing: earlier.filter((id) => verdict(id) === "pass").length,
    could_not_be_judged: sc.all.filter((s) => verdict(s.id) === "invalid").map((s) => s.id),
    retired_checks: st.scenarios.retired.length,
  };
  if (best.build_ok && !regressions.length && !newFailing.length) {
    const v = version + 1;
    // Review: a separate reviewer reads the change, blocking findings are fixed once, and a person decides.
    const gateFor = (s: Summary) => {
      const vv = (id: string) => s.scenarios[id]?.verdict;
      const reg = earlier.filter((id) => wasPassing.includes(id) && vv(id) === "fail");
      const nf = added.filter((id) => vv(id) === "fail");
      return !s.build_ok ? "the build fails" : reg.length ? `${reg.length} check(s) that passed before now fail` : nf.length ? `${nf.length} new check(s) fail` : null;
    };
    const rv = await reviewStep({ run, spec, scenarios: sc.all, best, bestSnapshot: path.join(dir, "rounds", String(best.round), "snapshot"), dir: path.join(dir, "review"), labelPrefix: `${t.id}-`, tag: `${run.id}-${t.id}`, state: st.loop, save, what: `${t.id} as version ${v}`, mustNotShip: gateFor });
    if (rv.decision !== "ship") {
      log(`  Not shipped: held by ${rv.by}. The product stays on version ${version}.`);
      await undo();
      return close("held", { reason: `held at review by ${rv.by}: ${rv.reason}`, stays_on_version: version, review_findings: rv.findings.length, ...facts });
    }
    const fv = (id: string) => rv.summary.scenarios[id]?.verdict;
    facts.new_passing = added.filter((id) => fv(id) === "pass").length;
    facts.earlier_still_passing = earlier.filter((id) => fv(id) === "pass").length;
    facts.could_not_be_judged = sc.all.filter((s) => fv(s.id) === "invalid").map((s) => s.id);
    ship(run, rv.snapshot, v);
    const rs = loadState(run);
    rs.version = v;
    rs.passing = sc.all.filter((s) => fv(s.id) === "pass").map((s) => s.id);
    saveState(run, rs);
    log(`  Shipped as version ${v}: ${facts.new_passing} of ${facts.new_checks} new checks pass, ${facts.earlier_still_passing} of ${facts.earlier_checks_rerun} earlier checks still pass`);
    return close("shipped", { version: v, shipped_round: best.round, approved_by: rv.by, review_findings: rv.findings.length, review_fix_kept: rv.fix?.kept ?? null, ...facts });
  }
  const reason = !best.build_ok ? "the build fails" : regressions.length ? `${regressions.length} check(s) that passed before now fail` : `${newFailing.length} of the new checks still fail after ${summaries.length} round(s)`;
  log(`  Not shipped: ${reason}. The product stays on version ${version}, and its requirements and checks are as they were.`);
  await undo();
  return close("failed", { reason, stays_on_version: version, regressions, new_failing: newFailing, ...facts });
}

/** Work through the queue, one ticket at a time, oldest first. */
export async function workQueue(run: Run) {
  if (!loadState(run).done) throw new Error("This product has not been built yet. Finish it first: factory resume " + run.id);
  const waiting = listTickets(run).filter((t) => t.status === "queued" || t.status === "in_progress");
  if (!waiting.length) return log("No tickets are waiting.");
  log(`${waiting.length} ticket(s) in the queue`);
  for (const t of waiting) {
    await workTicket(run, t);
    flushSpend(run);
    evidenceForTicket(run, t.id);
  }
}
