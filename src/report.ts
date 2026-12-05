// Writes runs/<id>/report.md from the files the run left behind. Every number here is counted by this script.
import fs from "node:fs";
import path from "node:path";
import { ledger } from "./agent.ts";
import { cfg, exists, loadState, log, readJson, readYaml, roleKey, saveState, write } from "./util.ts";
import type { Run } from "./util.ts";
import { loadScenarios } from "./step2.ts";
import type { Summary } from "./tester.ts";

/** Add this process's agent calls to the running total kept with the run. */
export function flushSpend(run: Run) {
  const state = loadState(run);
  state.spend = [...(state.spend ?? []), ...ledger.splice(0)];
  saveState(run, state);
  return state;
}

export function report(run: Run) {
  const state = flushSpend(run);
  const spec = readYaml(run.req);
  const sc = loadScenarios(run);
  const split = readJson(path.join(run.scenarios, "split.json"));
  const rounds: Summary[] = [];
  for (let r = 1; r <= cfg.maxRounds; r++) {
    const f = path.join(run.rounds, String(r), "summary.json");
    if (exists(f)) rounds.push(readJson(f));
  }
  const built = rounds.find((r) => r.round === state.best_round) ?? rounds[rounds.length - 1];
  const rv = exists(path.join(run.dir, "review", "review.json")) ? readJson(path.join(run.dir, "review", "review.json")) : null;
  const best: Summary | undefined = rv?.decision === "ship" ? rv.summary : built; // what shipped, after any review fix
  const o: string[] = [];
  const p = (s = "") => o.push(s);
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "n/a");

  p(`# Factory run ${run.id}`);
  p();
  p(`> ${spec.summary}`);
  p();
  if (best) {
    const done = best.must_met === best.must_total && best.build_ok;
    const shippedHow = !state.done ? (state.stage === "held" ? "held at review, not shipped" : "not shipped yet") : rv?.fix?.kept ? `round ${state.best_round} with the review fix shipped` : `round ${state.best_round} shipped`;
    p(`**Result: ${done ? "every \"must\" requirement is met" : `${best.must_met} of ${best.must_total} "must" requirements are met`}; ${best.passed} of ${best.total} checks pass (${shippedHow}).**`);
    const worked = sc.all.filter((s) => /^worked example/i.test(s.title));
    if (worked.length) p(`\n**Acceptance: ${worked.filter((s) => best.scenarios[s.id]?.verdict === "pass").length} of ${worked.length} worked examples from the request give the same result.**`);
    p();
  }
  p(`Stages: Intake → Triage → Planning → Building → Review → Done. People decided at Triage (${spec.confirmed_by === "human" ? "the owner" : spec.confirmed_by}), Planning (${state.plan_approved ?? "no plan step in this run"}) and Review (${rv ? rv.by : "no review step in this run"}).`);
  p();

  p("## Triage: requirements");
  const st = spec.stats ?? {};
  p(`- ${st.open_decisions_found ?? "?"} open decisions found by 4 gap-finders`);
  p(`- ${st.questions_asked ?? 0} questions put to the owner, ${st.answered_in_own_words ?? 0} answered in their own words`);
  p(`- ${spec.requirements.length} requirements, all confirmed by: ${spec.confirmed_by === "human" ? "the owner" : `${spec.confirmed_by} (not a person)`}`);
  p(`- ${st.draft_requirements_assumed ?? "?"} were guesses in the first draft; ${st.final_still_assumed ?? "?"} are still marked assumed after the owner's answers`);
  p();
  p("| Id | Priority | Origin | Requirement |");
  p("|---|---|---|---|");
  for (const r of spec.requirements) p(`| ${r.id} | ${r.priority} | ${r.origin} | ${r.statement.replaceAll("|", "\\|")} |`);
  p();

  p("## Planning: checks and plan");
  const kinds = (k: string) => sc.all.filter((s) => s.kind === k).length;
  const scripted = sc.all.flatMap((s) => s.expect).filter((e) => e.type !== "judged").length;
  const total = sc.all.flatMap((s) => s.expect).length;
  p(`- ${sc.all.length} scenarios written before any code: ${kinds("happy")} happy, ${kinds("edge")} edge, ${kinds("negative")} negative`);
  if (sc.hiddenIds.length) p(`- ${sc.hiddenIds.length} held back from the builder, one per requirement, picked by a script (seed ${split.seed})`);
  p(`- ${total} expectations: ${scripted} decided by a script from the recorded page, ${total - scripted} judged by the tester with quoted proof`);
  const workedN = sc.all.filter((s) => /^worked example/i.test(s.title)).length;
  if (workedN) p(`- ${workedN} of the checks are the worked examples from the request (acceptance checks)`);
  if (exists(path.join(run.dir, "plan", "plan.md"))) p(`- Plan: [plan/plan.md](plan/plan.md), approved by ${state.plan_approved ?? "nobody yet"}`);
  p();

  p("## Building: build, test, fix");
  p("| Round | Builder | Scenarios passing | \"Must\" requirements met | Could not be judged | Passed only on re-run |");
  p("|---|---|---|---|---|---|");
  for (const r of rounds) {
    const b = state.rounds?.[r.round]?.builder;
    const who = r.round === 1 ? "first build" : state.rounds?.[r.round]?.fresh_session ? "fresh session" : "same session";
    p(`| ${r.round}${r.round === state.best_round ? " (shipped)" : ""} | ${who}${b ? `, ${b.minutes} min` : ""} | ${r.build_ok ? `${r.passed} of ${r.total}` : "build failed"} | ${r.must_met} of ${r.must_total} | ${r.invalid} | ${r.flaky} |`);
  }
  p();
  const revealed: string[] = Object.values(state.revealed ?? {}).flat() as string[];
  const hiddenFailedFirst = rounds[0]?.hidden_failed ?? [];
  if (sc.hiddenIds.length) {
    p(`- Held-back scenarios that failed on the first build: ${hiddenFailedFirst.length} of ${sc.hiddenIds.length}${hiddenFailedFirst.length ? ` (${hiddenFailedFirst.join(", ")})` : ""}`);
    p(`- Held-back scenarios later shown to the builder so it could fix them: ${revealed.length}`);
  }
  const audits: any[] = state.audit ?? [];
  const reached = audits.flatMap((a) => a.reached_outside ?? []);
  p(`- Access check on the builder: ${reached.length === 0 ? "it never reached outside its own folder for test results or other files it was not given" : `${reached.length} command(s) reached outside its folder (see run.json)`}; ${audits.reduce((n, a) => n + (a.refused_actions ?? 0), 0)} action(s) refused`);
  p();
  if (best) {
    const left = Object.entries(best.scenarios).filter(([, x]) => x.verdict !== "pass");
    if (left.length) {
      p("### Left for a person to look at");
      for (const [id, x] of left) p(`- ${x.verdict === "fail" ? "Fails" : "Could not be judged"}: ${id} ${x.title} (requirement ${x.requirement})`);
      p();
    }
  }

  if (rv) {
    p("## Review: a second reader, then a person");
    p(`- ${rv.review_summary}`);
    const blocking = rv.findings.filter((f: any) => f.severity === "blocking");
    p(`- ${rv.findings.length} finding(s): ${blocking.length} blocking, ${rv.findings.length - blocking.length} advice`);
    if (rv.fix) p(`- Blocking findings sent back to the builder (${rv.fix.attempted.join(", ")}); every check re-run: ${rv.fix.after}. Fix ${rv.fix.kept ? "kept" : `thrown away: ${rv.fix.why}`}.`);
    p(`- Decision: ${rv.decision === "ship" ? "ship" : `held (${rv.reason})`}, by ${rv.by}`);
    if (rv.findings.length) {
      p();
      p("| Id | Severity | Where | Problem | Fix |");
      p("|---|---|---|---|---|");
      for (const f of rv.findings) p(`| ${f.id} | ${f.severity} | ${f.file}${f.line ? `:${f.line}` : ""} | ${String(f.problem).replaceAll("|", "\\|")} | ${String(f.fix).replaceAll("|", "\\|")} |`);
    }
    p();
  }

  const tdir = path.join(run.dir, "tickets");
  const tickets = exists(tdir) ? fs.readdirSync(tdir).filter((d) => exists(path.join(tdir, d, "ticket.yaml"))).sort().map((d) => readYaml(path.join(tdir, d, "ticket.yaml"))) : [];
  if (tickets.length) {
    p("## Tickets");
    p(`Change requests and bug reports on the built product. The product is now on version ${state.version ?? 1}. A ticket ships only if its own checks pass and nothing that passed before fails.`);
    p();
    p("| Ticket | Request | Outcome | New checks | Earlier checks re-run |");
    p("|---|---|---|---|---|");
    for (const t of tickets) {
      const o = t.outcome ?? {};
      const outcome = t.status === "shipped" ? `shipped as version ${o.version}` : t.status === "failed" ? `not shipped: ${o.reason}` : t.status === "not_reproduced" ? "not reproduced; nothing changed" : t.status === "rejected" ? `nothing to build: ${o.reason}` : t.status;
      const newc = o.new_checks !== undefined ? `${o.new_passing} of ${o.new_checks} pass (${o.failed_before_the_change} failed before the change)` : "";
      const old = o.earlier_checks_rerun !== undefined ? `${o.earlier_still_passing} of ${o.earlier_checks_rerun} still pass` : "";
      p(`| ${t.id} | ${String(t.text).replace(/\s+/g, " ").replaceAll("|", "\\|").slice(0, 110)} | ${String(outcome).replaceAll("|", "\\|")} | ${newc} | ${old} |`);
    }
    p();
    p("Each ticket has its own evidence page: `tickets/<id>/evidence.html`.");
    p();
  }

  const bf = path.join(run.baseline, "summary.json");
  if (exists(bf) && best) {
    const b = readJson(bf);
    p("## 4. Against one builder working alone");
    p("The same idea was given to one builder with no questions answered, no requirements and no scenarios. The same tester ran the same scenarios. Exact wording was not required of the solo build, since nobody told it the wording.");
    p();
    // Split the score by where each requirement came from in the first draft: the owner's own words,
    // or a gap that was only settled in the question step. The solo builder never saw the second kind.
    const draftFile = path.join(run.spec, "draft.yaml");
    const said = new Set<string>(exists(draftFile) ? (readYaml(draftFile).requirements ?? []).filter((r: any) => r.origin === "human").map((r: any) => r.id) : []);
    const part = (s: Summary, inSaid: boolean) => {
      const xs = Object.values(s.scenarios).filter((x) => said.has(x.requirement) === inSaid);
      return xs.length ? `${xs.filter((x) => x.verdict === "pass").length} of ${xs.length}` : "none";
    };
    p("| | All scenarios | For what the idea itself said | For what was settled in the question step | \"Must\" requirements met |");
    p("|---|---|---|---|---|");
    p(`| Factory | ${best.passed} of ${best.total} (${pct(best.passed, best.total)}) | ${part(best, true)} | ${part(best, false)} | ${best.must_met} of ${best.must_total} |`);
    p(`| One builder alone | ${b.build_ok ? `${b.passed} of ${b.total} (${pct(b.passed, b.total)})` : "did not build"} | ${part(b, true)} | ${part(b, false)} | ${b.must_met} of ${b.must_total} |`);
    p();
    p("The scenarios come from the factory's requirements, so the last column of scenarios favours the factory by construction: it measures what a builder misses when nobody asks the owner.");
    p();
  }
  const pf = path.join(run.plant, "summary.json");
  if (exists(pf)) {
    const x = readJson(pf);
    p("## 5. How good is the tester?");
    p(`${x.planted} bugs were planted in the shipped build, each breaking what one scenario checks. The tester caught ${x.caught} of ${x.planted}. Of the ${x.untargeted_scenarios} scenarios no bug was aimed at, ${x.untargeted_now_failing.length} also failed.`);
    p();
    for (const b of x.bugs) p(`- ${b.caught ? "Caught" : "Missed"}: ${b.scenario}, ${b.description}`);
    p();
  }

  p("## Cost and time");
  const by: Record<string, { n: number; usd: number; min: number; unknown: number }> = {};
  for (const e of state.spend) {
    const k = (by[e.role] ??= { n: 0, usd: 0, min: 0, unknown: 0 });
    k.n++;
    k.usd += e.costUsd;
    k.min += e.durationMs / 60000;
    if (e.costKnown === false) k.unknown++; // this agent tool does not report cost
  }
  const money = (k: { n: number; usd: number; unknown: number }) => (k.unknown === k.n ? "not reported" : `$${k.usd.toFixed(2)}${k.unknown ? ` + ${k.unknown} not reported` : ""}`);
  p("| Agent | Sessions | Agent-minutes | Cost at list price |");
  p("|---|---|---|---|");
  for (const [role, k] of Object.entries(by)) p(`| ${roleKey(role)} | ${k.n} | ${k.min.toFixed(1)} | ${money(k)} |`);
  const all = Object.values(by);
  const sum = { n: all.reduce((n, k) => n + k.n, 0), usd: all.reduce((n, k) => n + k.usd, 0), unknown: all.reduce((n, k) => n + k.unknown, 0) };
  p(`| **Total** | ${sum.n} | ${all.reduce((n, k) => n + k.min, 0).toFixed(1)} | ${money(sum)} |`);
  p();
  const roles = Object.keys(cfg.models).filter((r) => r !== "default");
  const byModel: Record<string, string[]> = {};
  for (const r of roles) (byModel[cfg.models[r] ?? cfg.models.default] ??= []).push(r);
  const models = Object.entries(byModel).map(([m, rs]) => (Object.keys(byModel).length === 1 ? m : `${m} (${rs.join(", ")})`)).join("; ");
  p(`Model: ${models}, as configured when this report was written. Agent-minutes add up sessions that ran in parallel, so they exceed the time on the clock.`);
  p();
  p("## Where things are");
  p("- `evidence.html`: one page with every check, its verdict and the recorded page. Open it in a browser.");
  p("- `final/`: the app in use now; `versions/`: every shipped version. `spec/`: the idea, the answers and the requirements. `scenarios/`: every scenario.");
  p("- `rounds/<n>/results/<scenario>/attempt-<k>/`: the recorded page, a screenshot, the console and the verdict for every check.");
  p("- `transcripts/`: everything every agent did.");
  write(run.report, o.join("\n") + "\n");
  log(`\nReport written to ${path.relative(process.cwd(), run.report)}`);
}
