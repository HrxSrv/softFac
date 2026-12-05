// Evidence pages: one self-contained HTML file per build and per ticket, for a person who was not there.
// What was asked, what the owner decided, what changed, and for every check the steps, the verdict, who decided it
// and the page as the script recorded it. Everything on the page is read from the files the run left behind.
import fs from "node:fs";
import path from "node:path";
import { exists, loadState, log, read, readJson, readYaml, write } from "./util.ts";
import type { Run } from "./util.ts";
import type { Scenario } from "./step2.ts";
import type { Attempt, ScenarioResult, Summary } from "./tester.ts";

const h = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const shot = (file: string) => (exists(file) ? `data:image/png;base64,${fs.readFileSync(file).toString("base64")}` : "");
const WORD: Record<string, string> = { pass: "Pass", fail: "Fail", invalid: "Not judged", none: "Not run" };

/** A scenario's definition, wherever it lives now (in use, retired, held back, or withdrawn with a ticket that did not ship). */
function findScenario(run: Run, id: string): Scenario | null {
  const dirs = [path.join(run.scenarios, "visible"), path.join(run.scenarios, "hidden"), path.join(run.scenarios, "retired"), run.hiddenVault];
  if (exists(run.tickets)) for (const t of fs.readdirSync(run.tickets)) dirs.push(path.join(run.tickets, t, "scenarios-not-shipped"));
  for (const d of dirs) if (exists(path.join(d, `${id}.yaml`))) return readYaml(path.join(d, `${id}.yaml`));
  return null;
}

/** The attempt that settled the verdict: the passing one, or the last one. */
const deciding = (r?: ScenarioResult): Attempt | undefined => (r ? (r.attempts.find((a) => a.verdict === "pass") ?? r.attempts[r.attempts.length - 1]) : undefined);

function card(s: Scenario, r: ScenarioResult | undefined, extra = "", open = false): string {
  const a = deciding(r);
  const v = r?.verdict ?? "none";
  const checks = s.expect
    .map((e, i) => {
      const c = a?.checks.find((x) => x.expect === i + 1);
      const what = e.type === "present" ? `This exact text is on the page: “${h(e.text)}”` : e.type === "absent" ? `This exact text is not on the page: “${h(e.text)}”` : h(e.text);
      const who = e.type === "judged" ? "judged by the tester" : "checked by the script";
      const proof = c?.quote ? `<div class="proof">Proof quoted from the recorded page: “${h(c.quote)}”</div>` : "";
      const note = c && c.result !== "pass" && c.note ? `<div class="proof">${h(c.note)}</div>` : "";
      return `<li class="${c?.result ?? "none"}"><span class="mark">${WORD[c?.result ?? "none"]}</span><div>${what}<div class="who">${who}</div>${proof}${note}</div></li>`;
    })
    .join("");
  const img = a ? shot(path.join(a.dir, "screenshot.png")) : "";
  const list = (xs: string[], tag: string) => (xs.length ? `<${tag}>${xs.map((x) => `<li>${h(x)}</li>`).join("")}</${tag}>` : "<p class=\"muted\">Nothing to set up.</p>");
  return `<details class="card ${v}"${open ? " open" : ""}>
<summary><span class="badge ${v}">${WORD[v]}</span><span class="sid">${h(s.id)}</span><span class="kind">${h(s.kind)}</span><span class="title">${h(s.title)}</span>${extra ? `<span class="extra">${extra}</span>` : ""}${r?.flaky ? '<span class="extra">passed on the re-run</span>' : ""}</summary>
<div class="body"><div>
${s.now ? `<p class="lbl">Clock set to</p><p>${h(s.now)}</p>` : ""}
<p class="lbl">Starting from</p>${list(s.given, "ul")}
<p class="lbl">The tester does</p>${list(s.when, "ol")}
<p class="lbl">Must be true on the final page</p><ul class="checks">${checks}</ul>
${a?.observed ? `<p class="lbl">What the tester saw</p><p>${h(a.observed)}</p>` : ""}
${a?.reason ? `<p class="lbl">Result</p><p>${h(a.reason)}</p>` : ""}
</div>${img ? `<figure><a href="${img}" target="_blank"><img src="${img}" alt="The final page of ${h(s.id)}" loading="lazy"></a><figcaption>The final page, recorded by the script</figcaption></figure>` : ""}</div>
</details>`;
}

const tile = (big: string, small: string, tone = "") => `<div class="tile ${tone}"><b>${h(big)}</b><span>${h(small)}</span></div>`;

function answersTable(answers: any[], confirmedBy: string): string {
  const by = confirmedBy === "human" ? "the owner" : confirmedBy === "auto" ? "nobody: every proposal was accepted automatically (--yes)" : confirmedBy === "answers-file" ? "a prepared answers file" : confirmedBy;
  if (!answers.length) return `<p class="muted">The factory had no questions. Confirmed by: ${h(by)}.</p>`;
  const rows = answers
    .map((a) => `<tr><td>${h(a.question)}</td><td>${a.answer === "(accepted)" ? `<span class="muted">Accepted the proposal:</span> ${h(a.default)}` : h(a.answer)}</td></tr>`)
    .join("");
  return `<table><thead><tr><th>The factory asked</th><th>The answer</th></tr></thead><tbody>${rows}</tbody></table><p class="muted">Confirmed by: ${h(by)}.</p>`;
}

function roundsTable(rounds: Summary[], state: any, shipped: number | string | undefined): string {
  if (!rounds.length) return '<p class="muted">Nothing was built.</p>';
  const rows = rounds
    .map((r) => {
      const b = state.rounds?.[r.round];
      const who = r.round === 1 ? "builds" : b?.fresh_session ? "fresh builder session fixes" : "same builder fixes";
      return `<tr><td>${r.round}${r.round === shipped ? " (shipped)" : ""}</td><td>${who}${b?.builder ? `, ${b.builder.minutes} min` : ""}</td><td>${r.build_ok ? `${r.passed} of ${r.total}` : "build failed"}</td><td>${r.failed}</td><td>${r.invalid}</td></tr>`;
    })
    .join("");
  const reached = (state.audit ?? []).flatMap((a: any) => a.reached_outside ?? []);
  return `<table><thead><tr><th>Round</th><th>Builder</th><th>Checks passing</th><th>Failing</th><th>Not judged</th></tr></thead><tbody>${rows}</tbody></table>
<p class="muted">Access check on the builder: ${reached.length ? `${reached.length} command(s) reached outside its folder` : "it never reached outside its own folder for test results or other files it was not given"}.</p>`;
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${h(title)}</title>
<style>
:root{--bg:#f7f7f5;--panel:#fff;--ink:#1c1c1a;--muted:#6b6b66;--line:#e2e2dc;--pass:#1a7f4b;--passbg:#e6f4ec;--fail:#b42318;--failbg:#fdecea;--warn:#93600a;--warnbg:#fdf3dc;--accent:#2f5bd0}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--panel:#1f1f1c;--ink:#ecece6;--muted:#a3a39a;--line:#33332e;--pass:#5fd08f;--passbg:#16321f;--fail:#ff8a7a;--failbg:#3b1a16;--warn:#f0bf5a;--warnbg:#3a2c0f;--accent:#8fb0ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:32px 16px 64px}
.eyebrow{color:var(--muted);font-size:13px;letter-spacing:.04em;text-transform:uppercase;margin:0 0 6px}
h1{font-size:28px;line-height:1.25;margin:0 0 8px}h2{font-size:19px;margin:40px 0 12px;padding-top:20px;border-top:1px solid var(--line)}h3{font-size:15px;margin:24px 0 8px;font-weight:600}
p{margin:0 0 10px}.muted{color:var(--muted)}.lede{color:var(--muted);max-width:70ch}
.result{margin:18px 0 14px;padding:12px 14px;border-radius:8px;font-weight:600}.result.ok{background:var(--passbg);color:var(--pass)}.result.bad{background:var(--failbg);color:var(--fail)}.result.warn{background:var(--warnbg);color:var(--warn)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}.tile{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px 14px}.tile b{display:block;font-size:22px}.tile span{color:var(--muted);font-size:13px}.tile.ok b{color:var(--pass)}.tile.bad b{color:var(--fail)}
blockquote{margin:0;padding:12px 16px;background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:6px;white-space:pre-wrap}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:8px;overflow:hidden;font-size:14.5px;margin-bottom:8px}th,td{text-align:left;padding:8px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:12.5px;color:var(--muted);font-weight:600}tr:last-child td{border-bottom:0}
.badge,.mark{display:inline-block;font-size:12px;font-weight:700;border-radius:999px;padding:2px 9px;white-space:nowrap}
.badge.pass,.pass>.mark{background:var(--passbg);color:var(--pass)}.badge.fail,.fail>.mark{background:var(--failbg);color:var(--fail)}.badge.invalid,.invalid>.mark,.badge.none,.none>.mark{background:var(--warnbg);color:var(--warn)}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;margin:8px 0}.card.fail{border-color:var(--fail)}
.card summary{cursor:pointer;padding:10px 14px;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.card summary::-webkit-details-marker{display:none}
.sid{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted)}.kind{font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:4px;padding:0 6px}.title{flex:1;min-width:200px}.extra{font-size:12.5px;color:var(--muted)}
.body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,320px);gap:20px;padding:4px 14px 16px;border-top:1px solid var(--line)}@media (max-width:720px){.body{grid-template-columns:1fr}}
.lbl{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin:14px 0 4px}ul,ol{margin:0 0 6px;padding-left:20px}
.checks{list-style:none;padding:0}.checks li{display:flex;gap:10px;align-items:flex-start;margin:8px 0}.who{font-size:12.5px;color:var(--muted)}.proof{font-size:13.5px;color:var(--muted);margin-top:3px}
figure{margin:14px 0 0}figure img{width:100%;border:1px solid var(--line);border-radius:6px;display:block}figcaption{font-size:12.5px;color:var(--muted);margin-top:6px}
.delta{list-style:none;padding:0}.delta li{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin:8px 0}.delta .op{font-weight:700;margin-right:8px}.was{color:var(--muted);font-size:14px;margin-top:4px}
footer{margin-top:44px;padding-top:16px;border-top:1px solid var(--line);color:var(--muted);font-size:13.5px}
</style></head><body><main>
${body}
<footer><p>How to read this page: every check was written before the code it checks. Testers drive a real browser and cannot read the product's code. The script, not the tester, records the final page; a check passes only on what that recorded page shows. Open a check to see its steps, who decided it and the recorded page.</p><p>Made by softFac from the files of this run. Nothing on this page was typed by a person or written by an agent.</p></footer>
</main></body></html>`;
}

/** Evidence for the first build of a product. */
export function evidenceForRun(run: Run): string | null {
  const state = loadState(run);
  if (!state.done) return null;
  const snap = path.join(run.rounds, String(state.best_round), "snapshot", "spec", "requirements.yaml");
  const spec = readYaml(exists(snap) ? snap : run.req); // the requirements as they were for this build
  const rounds: Summary[] = [];
  for (let r = 1; exists(path.join(run.rounds, String(r), "summary.json")); r++) rounds.push(readJson(path.join(run.rounds, String(r), "summary.json")));
  const built = rounds.find((r) => r.round === state.best_round) ?? rounds[rounds.length - 1];
  const rvFile = path.join(run.dir, "review", "review.json");
  const rv = exists(rvFile) ? readJson(rvFile) : null;
  const fixed = rv?.decision === "ship" && rv.fix?.kept; // the review fix shipped: show its re-test, not the round's
  const best: Summary = fixed ? rv.summary : built;
  const resFile = fixed ? path.join(run.dir, "review", "retest", "results.json") : path.join(run.rounds, String(built.round), "results.json");
  const results: Record<string, ScenarioResult> = exists(resFile) ? readJson(resFile) : {};
  const ids = Object.keys(best.scenarios);
  const scs = ids.map((id) => findScenario(run, id)).filter(Boolean) as Scenario[];
  const exp = scs.flatMap((s) => s.expect);
  const scripted = exp.filter((e) => e.type !== "judged").length;
  const done = best.build_ok && best.must_met === best.must_total && best.failed === 0;
  const answers = exists(run.answers) ? (readYaml(run.answers).answers ?? []) : [];

  // First sentence as the heading, the rest as the line under it.
  const cut = spec.summary.search(/[.!?]\s/);
  const headline = cut > 0 ? spec.summary.slice(0, cut + 1) : spec.summary;
  const rest = cut > 0 ? spec.summary.slice(cut + 1).trim() : "";

  const groups = spec.requirements
    .map((r: any) => {
      const mine = scs.filter((s) => s.requirement === r.id);
      const st = best.requirements[r.id];
      return `<h3><span class="badge ${st?.met ? "pass" : "fail"}">${st ? `${st.passed} of ${st.total}` : "?"}</span> ${h(r.id)} · ${h(r.statement)}</h3>${mine.map((s) => card(s, results[s.id], "", results[s.id]?.verdict === "fail")).join("")}`;
    })
    .join("");
  const reqRows = spec.requirements
    .map((r: any) => `<tr><td>${h(r.id)}</td><td>${h(r.priority)}</td><td>${r.origin === "human" ? "the owner" : "assumed"}</td><td>${h(r.statement)}</td></tr>`)
    .join("");

  const worked = scs.filter((x) => /^worked example/i.test(x.title));
  const workedPass = worked.filter((x) => best.scenarios[x.id]?.verdict === "pass").length;
  const planFile = path.join(run.dir, "plan", "plan.json");
  const plan = exists(planFile) ? readJson(planFile) : null;
  const planHtml = plan
    ? `<p class="muted">Approved by ${h(state.plan_approved ?? "nobody")} before any code was written.</p><p>${h(plan.deliverable)}</p><table><thead><tr><th>Screen</th><th>Shows</th><th>The user can</th></tr></thead><tbody>${plan.screens.map((x: any) => `<tr><td>${h(x.name)}</td><td>${h(x.shows)}</td><td>${h(x.user_can)}</td></tr>`).join("")}</tbody></table>${plan.rules.length ? `<table><thead><tr><th>Requirement</th><th>Rule, exactly</th></tr></thead><tbody>${plan.rules.map((x: any) => `<tr><td>${h(x.requirement)}</td><td>${h(x.logic)}</td></tr>`).join("")}</tbody></table>` : ""}`
    : `<p class="muted">This run had no plan step.</p>`;
  const reviewHtml = rv
    ? `<p>${h(rv.review_summary)}</p>${rv.findings.length ? `<table><thead><tr><th>Id</th><th>Severity</th><th>Where</th><th>Problem</th><th>Fix</th></tr></thead><tbody>${rv.findings.map((f: any) => `<tr><td>${h(f.id)}</td><td><span class="badge ${f.severity === "blocking" ? "fail" : "none"}">${h(f.severity)}</span></td><td>${h(f.file)}${f.line ? `:${h(f.line)}` : ""}</td><td>${h(f.problem)}</td><td>${h(f.fix)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No findings.</p>`}${rv.fix ? `<p>Blocking findings went back to the builder; every check was run again: ${h(rv.fix.after)}. The fix was ${rv.fix.kept ? "kept" : `thrown away (${h(rv.fix.why)})`}.</p>` : ""}<p><strong>Decision: ${rv.decision === "ship" ? "ship" : `held (${h(rv.reason)})`}</strong>, by ${h(rv.by)}.</p>`
    : `<p class="muted">This run had no review step.</p>`;
  const body = `<p class="eyebrow">softFac evidence · ${h(run.id)} · version 1 · first build</p>
<h1>${h(headline)}</h1>
${rest ? `<p class="lede">${h(rest)}</p>` : ""}
<div class="result ${done ? "ok" : "bad"}">${done ? "Shipped: every “must” requirement is met and no check fails." : `Shipped with open items: ${best.must_met} of ${best.must_total} “must” requirements met, ${best.failed} check(s) failing.`}</div>
<div class="tiles">${tile(`${best.passed} of ${best.total}`, "checks pass", best.failed ? "bad" : "ok")}${tile(`${best.must_met} of ${best.must_total}`, "“must” requirements met", best.must_met === best.must_total ? "ok" : "bad")}${worked.length ? tile(`${workedPass} of ${worked.length}`, "worked examples from the request give the same result", workedPass === worked.length ? "ok" : "bad") : ""}${tile(String(rounds.length), rounds.length === 1 ? "round: built right first time" : "rounds of build, test, fix")}${tile(`${scripted} + ${exp.length - scripted}`, "expectations decided by script + by tester with proof")}</div>
<h2>Intake: what was asked</h2><blockquote>${h(read(run.seed).trim())}</blockquote>
<h2>Triage: what the owner decided</h2>${answersTable(answers, spec.confirmed_by)}
<h3>The requirements that were confirmed</h3><table><thead><tr><th>Id</th><th>Priority</th><th>Decided by</th><th>Requirement</th></tr></thead><tbody>${reqRows}</tbody></table>
<h2>Planning: the plan</h2>${planHtml}
<h2>Building: what was checked</h2><p class="muted">${scs.length} checks, all written before any code existed${worked.length ? `; ${worked.length} are the worked examples from the request` : ""}. Open one to see the steps and the recorded page.</p>${groups}
<h3>How it got there</h3>${roundsTable(rounds, state, state.best_round)}
<h2>Review: a second reader, then a person</h2>${reviewHtml}`;
  const file = path.join(run.dir, "evidence.html");
  write(file, page(`${run.id}: evidence`, body));
  log(`Evidence page written to ${path.relative(process.cwd(), file)}`);
  return file;
}

/** Evidence for one ticket: the request, the decisions, the change, the new checks before and after, and every earlier check re-run. */
export function evidenceForTicket(run: Run, id: string): string | null {
  const dir = path.join(run.tickets, id);
  if (!exists(path.join(dir, "ticket.yaml"))) return null;
  const t = readYaml(path.join(dir, "ticket.yaml"));
  const st = exists(path.join(dir, "state.json")) ? readJson(path.join(dir, "state.json")) : {};
  const d = st.delta;
  const o = t.outcome ?? {};
  const rounds: Summary[] = [];
  for (let r = 1; exists(path.join(dir, "rounds", String(r), "summary.json")); r++) rounds.push(readJson(path.join(dir, "rounds", String(r), "summary.json")));
  const best = rounds.find((r) => r.round === o.shipped_round) ?? [...rounds].sort((a, b) => b.passed - a.passed)[0];
  const results: Record<string, ScenarioResult> = best && exists(path.join(dir, "rounds", String(best.round), "results.json")) ? readJson(path.join(dir, "rounds", String(best.round), "results.json")) : {};
  const beforeRes: Record<string, ScenarioResult> = exists(path.join(dir, "before", "results.json")) ? readJson(path.join(dir, "before", "results.json")) : {};
  const fresh: Scenario[] = exists(path.join(dir, "new-scenarios.yaml")) ? (readYaml(path.join(dir, "new-scenarios.yaml")).scenarios ?? []) : [];
  const added: string[] = st.scenarios?.added ?? [];
  const product = readYaml(run.req).summary;

  const banner: Record<string, [string, string]> = {
    shipped: ["ok", `Shipped as version ${o.version}: ${o.new_passing} of ${o.new_checks} new checks pass, and ${o.earlier_still_passing} of ${o.earlier_checks_rerun} earlier checks still pass.`],
    failed: ["bad", `Not shipped: ${o.reason}. The product stays on version ${o.stays_on_version}; its requirements and checks are as they were.`],
    not_reproduced: ["warn", `Not reproduced: the check(s) written for this report pass on version ${o.version}. Nothing was changed.`],
    rejected: ["warn", `Closed with nothing to build: ${o.reason}`],
    queued: ["warn", "Waiting in the queue."],
    in_progress: ["warn", "In progress."],
  };
  const [tone, text] = banner[t.status] ?? ["warn", t.status];
  const tiles =
    t.status === "shipped" || t.status === "failed"
      ? `<div class="tiles">${tile(`${o.new_passing} of ${o.new_checks}`, "new checks pass after the change", o.new_passing === o.new_checks ? "ok" : "bad")}${tile(`${o.failed_before_the_change} of ${o.new_checks}`, "of them failed before the change")}${tile(`${o.earlier_still_passing} of ${o.earlier_checks_rerun}`, "earlier checks still pass", (o.regressions ?? []).length ? "bad" : "ok")}${tile(String(o.rounds_run), o.rounds_run === 1 ? "round" : "rounds of build, test, fix")}</div>`
      : "";

  let change = '<p class="muted">Not analysed yet.</p>';
  if (d) {
    if (d.kind === "nothing") change = `<p>${h(d.reason)}</p>`;
    else if (d.kind === "bug") change = `<p>No requirement changes. The report says the product is not doing what ${h(d.bug_of.join(", "))} already ${d.bug_of.length > 1 ? "say" : "says"}.</p>`;
    else
      change = `<ul class="delta">${d.added.map((r: any) => `<li><span class="op">Added ${h(r.id)}</span>${h(r.statement)} <span class="muted">(${h(r.priority)}, decided by ${r.origin === "human" ? "the owner" : "assumption"})</span></li>`).join("")}${d.changed.map((c: any) => `<li><span class="op">Changed ${h(c.id)}</span>${h(c.to)}<div class="was">It used to say: ${h(c.from)}</div></li>`).join("")}${d.removed.map((r: any) => `<li><span class="op">Removed ${h(r.id)}</span>${h(r.statement)}</li>`).join("")}</ul>`;
  }

  const newCards = fresh
    .map((s) => {
      const b = beforeRes[s.id]?.verdict;
      const a = results[s.id]?.verdict;
      const extra = `before the change: ${b ? WORD[b].toLowerCase() : "not run"}${a ? ` → after: ${WORD[a].toLowerCase()}` : ""}`;
      return card(s, results[s.id] ?? beforeRes[s.id], extra, a === "fail");
    })
    .join("");
  const earlier = best ? Object.entries(best.scenarios).filter(([sid]) => !added.includes(sid)) : [];
  const earlierRows = earlier
    .map(([sid, x]) => `<tr><td><span class="badge ${x.verdict}">${WORD[x.verdict]}</span></td><td class="sid">${h(sid)}</td><td>${h(x.title)}</td><td>${h(x.requirement)}</td></tr>`)
    .join("");

  const body = `<p class="eyebrow">softFac evidence · ${h(run.id)} · ticket ${h(t.id)}</p>
<h1>${h(d?.summary || t.text.split("\n")[0].slice(0, 120))}</h1>
<p class="lede">A change request on: ${h(product)}</p>
<div class="result ${tone}">${h(text)}</div>${tiles}
<h2>1. What was asked</h2><blockquote>${h(t.text)}</blockquote>
<h2>2. What the owner decided</h2>${d ? answersTable(d.answers ?? [], d.confirmed_by) : '<p class="muted">Not asked yet.</p>'}
<h2>3. What it changes</h2>${change}
${fresh.length ? `<h2>4. New checks, written before the change was built</h2><p class="muted">Each new check was first run against the old version. A check for something not yet built should fail there, and pass after the change.</p>${newCards}` : ""}
${earlier.length ? `<h2>5. Earlier checks, all run again</h2><p class="muted">A change ships only if nothing that passed before now fails.${o.retired_checks ? ` ${o.retired_checks} earlier check(s) no longer applied after this change and were retired.` : ""}</p><table><thead><tr><th>Result</th><th>Check</th><th>What it checks</th><th>Requirement</th></tr></thead><tbody>${earlierRows}</tbody></table>` : ""}
${rounds.length ? `<h2>6. How it got there</h2>${roundsTable(rounds, st.loop ?? {}, o.shipped_round)}` : ""}`;
  const file = path.join(dir, "evidence.html");
  write(file, page(`${run.id} ${t.id}: evidence`, body));
  log(`  Evidence page written to ${path.relative(process.cwd(), file)}`);
  return file;
}
