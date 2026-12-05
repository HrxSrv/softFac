// The factory floor: a local web page that shows every run live. It only reads the files runs leave behind
// (state, rounds, verdicts, transcripts), so it can be opened, closed and refreshed while the factory works.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT, cfg, exists, readJson, readYaml, roleKey, runPaths } from "./util.ts";

const RUNS = path.join(ROOT, "runs");
const UI = path.join(ROOT, "dashboard");
// An agent is working if its transcript has no final result yet and was written to recently. Some tools write nothing
// while the model thinks, so "recently" is generous; a run killed mid-session stops counting after this long.
const SILENT_MS = 10 * 60_000;
const ACTIVE_MS = 45_000; // any file of the run touched this recently also means the run is working
const now = () => Date.now();
const safeYaml = (f: string) => {
  try {
    return readYaml(f);
  } catch {
    return null;
  }
};
const safeJson = (f: string) => {
  try {
    return readJson(f);
  } catch {
    return null;
  }
};
const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};
const dirs = (d: string) => (exists(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []);
const numDirs = (d: string) => dirs(d).filter((x) => /^\d+$/.test(x)).map(Number).sort((a, b) => a - b);

// ---------- transcripts: who is working, on what model, doing what ----------

type TInfo = { runner: string; model: string; done: boolean; ok: boolean; costUsd: number | null; tokens: number; durationMs: number; lastAction: string; startedAt: number; updatedAt: number };
const tcache = new Map<string, { size: number; mtime: number; info: TInfo }>();

function readSlice(file: string, from: number, len: number) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, from);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function describeCall(name: string, input: any): string {
  const cmd = input?.command ?? input?.CommandLine;
  if (cmd) return String(cmd).replace(/\s+/g, " ");
  const file = input?.file_path ?? input?.TargetFile ?? input?.Path ?? input?.AbsolutePath ?? input?.path;
  const verb: Record<string, string> = { Read: "read", read_file: "read", view_file: "read", Write: "write", write_to_file: "write", write_file: "write", Edit: "edit", replace_file_content: "edit", multi_replace_file_content: "edit", Glob: "find", Grep: "search", grep_search: "search", list_dir: "list" };
  return `${verb[name] ?? name}${file ? ` ${path.basename(String(file))}` : ""}`;
}

function transcriptInfo(file: string): TInfo | null {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const c = tcache.get(file);
  if (c && c.size === st.size && c.mtime === st.mtimeMs) return c.info;
  const head = readSlice(file, 0, Math.min(st.size, 64 * 1024)).split("\n").slice(0, 40);
  const tail = readSlice(file, Math.max(0, st.size - 96 * 1024), Math.min(st.size, 96 * 1024)).split("\n").reverse();
  const parse = (l: string) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  };
  let runner = ""; // unknown until the tool has written its first line
  let model = "";
  for (const l of head) {
    const e = parse(l);
    if (!e) continue;
    runner = e.event ? "agy" : "claude";
    if (e.event === "init" && e.init?.model) model = e.init.model;
    if (e.type === "system" && e.subtype === "init" && e.model) model = e.model;
    if (e.type === "assistant" && e.message?.model && !model) model = e.message.model;
    if (model) break;
  }
  let result: any = null;
  let lastAction = "";
  for (const l of tail) {
    const e = parse(l);
    if (!e) continue;
    if (!result && (e.type === "result" || e.event === "result")) result = e.type === "result" ? e : e.result;
    if (!lastAction && e.type === "assistant") {
      const b = (e.message?.content ?? []).filter((x: any) => x.type === "tool_use").pop();
      if (b) lastAction = describeCall(b.name, b.input);
    }
    if (!lastAction && e.event === "step_update" && e.step_update?.step_type === "tool" && e.step_update.tool_info) {
      const t = e.step_update.tool_info;
      if (!["update_steps", "ask_permission"].includes(t.name)) lastAction = describeCall(t.name, t.parameters);
    }
    if (result && lastAction) break;
  }
  const info: TInfo = {
    runner,
    model,
    done: !!result,
    ok: runner === "agy" ? result?.status === "SUCCESS" : !!result && !result.is_error,
    costUsd: runner === "agy" ? null : (result?.total_cost_usd ?? null),
    tokens: runner === "agy" ? (result?.usage?.total_tokens ?? 0) : ((result?.usage?.input_tokens ?? 0) + (result?.usage?.cache_creation_input_tokens ?? 0) + (result?.usage?.cache_read_input_tokens ?? 0) + (result?.usage?.output_tokens ?? 0)),
    durationMs: runner === "agy" ? Math.round((result?.duration_seconds ?? 0) * 1000) : (result?.duration_ms ?? 0),
    lastAction: lastAction.slice(0, 140),
    startedAt: st.birthtimeMs || st.ctimeMs,
    updatedAt: st.mtimeMs,
  };
  tcache.set(file, { size: st.size, mtime: st.mtimeMs, info });
  return info;
}

/** The approved plan and the review, trimmed to what the work item page shows. */
function planView(p: any, approvedBy: string | null) {
  if (!p) return null;
  return { deliverable: p.deliverable, screens: p.screens ?? [], rules: p.rules ?? [], risks: p.risks ?? [], approvedBy };
}
function widgetView(run: ReturnType<typeof runPaths>) {
  const m = safeJson(path.join(run.dir, "widget", "manifest.json"));
  if (!m) return null;
  return { name: m.name, file: rel(run, path.join(run.dir, "widget", "widget.html")), preview: m.preview ? rel(run, path.join(run.dir, "widget", "preview.png")) : null, kb: Math.round(m.bytes / 1024), embed: m.embed, acceptance: m.acceptance, scan: m.scan?.forbidden_uses_found ?? 0 };
}
function reviewView(r: any) {
  if (!r) return null;
  return { summary: r.review_summary, findings: r.findings ?? [], fix: r.fix ?? null, decision: r.decision, by: r.by, reason: r.reason ?? null };
}

/** Which step of the factory a transcript belongs to, from the name the factory gave it. */
function stepOf(label: string): { step: string; who: string } {
  const tester = /(S-R\d+-\d+)-a(\d+)/.exec(label);
  if (tester) return { step: roleKey("tester"), who: `Tester · ${tester[1]}${tester[2] !== "1" ? " (re-run)" : ""}` };
  const ticket = /^(T\d{3})-(.*)$/.exec(label);
  const l = ticket ? ticket[2] : label;
  const pre = ticket ? `${ticket[1]} · ` : "";
  const round = /round(\d+)/.exec(l)?.[1];
  if (l.startsWith("gap-")) return { step: roleKey("gap"), who: `Gap Finder · ${l.slice(4).split("-")[0]}` };
  if (l.startsWith("spec-") || l.startsWith("analyst")) return { step: roleKey("spec"), who: `${pre}${ticket ? "Change Analyst" : "Spec Writer"}` };
  if (l.startsWith("scenario")) return { step: roleKey("scenario"), who: `${pre}Check Writer` };
  if (l.startsWith("planner")) return { step: roleKey("planner"), who: "Planner" };
  if (l.startsWith("illustrator")) return { step: roleKey("illustrator"), who: "Illustrator" };
  if (l.startsWith("reviewer")) return { step: roleKey("reviewer"), who: `${pre}Reviewer` };
  if (l.startsWith("builder-review")) return { step: roleKey("builder"), who: `${pre}Builder · fixing review findings` };
  if (l.startsWith("baseline-builder")) return { step: roleKey("builder"), who: "Solo Builder (baseline)" };
  if (l.startsWith("builder")) return { step: roleKey("builder"), who: `${pre}Builder${round ? ` · round ${round}` : ""}${l.includes("fresh") ? " (fresh session)" : ""}` };
  if (l.startsWith("saboteur")) return { step: roleKey("saboteur"), who: "Bug Planter" };
  return { step: "other", who: label };
}

// ---------- checks: live verdicts from the files the tester and the script write ----------

type Verdict = "pass" | "fail" | "invalid" | "testing" | "retesting" | "waiting";
function liveVerdict(resultsDir: string, id: string, roundOver: boolean): { verdict: Verdict; flaky: boolean; attemptDir: string | null; at: number } {
  const d = path.join(resultsDir, id);
  const attempts = dirs(d).filter((x) => x.startsWith("attempt-")).sort();
  if (!attempts.length) return { verdict: "waiting", flaky: false, attemptDir: null, at: 0 };
  const read = attempts.map((a) => {
    const f = path.join(d, a, "verdict.yaml");
    return { dir: path.join(d, a), v: exists(f) ? (safeYaml(f)?.verdict as Verdict) : null, at: mtime(f) || mtime(path.join(d, a)) };
  });
  const pass = read.find((r) => r.v === "pass");
  if (pass) return { verdict: "pass", flaky: read.indexOf(pass) > 0, attemptDir: pass.dir, at: pass.at };
  const last = read[read.length - 1];
  if (!last.v) return { verdict: read.length > 1 ? "retesting" : "testing", flaky: false, attemptDir: read.length > 1 ? read[0].dir : null, at: last.at };
  if (read.length === 1 && !roundOver) return { verdict: "retesting", flaky: false, attemptDir: last.dir, at: last.at };
  return { verdict: read.some((r) => r.v === "fail") ? "fail" : "invalid", flaky: false, attemptDir: last.dir, at: last.at };
}

/** Every scenario the run has ever had, with where its definition lives. */
function allScenarios(run: ReturnType<typeof runPaths>) {
  const out = new Map<string, any>();
  for (const [dir, place] of [[path.join(run.scenarios, "visible"), "in-use"], [path.join(run.scenarios, "hidden"), "in-use"], [run.hiddenVault, "in-use"], [path.join(run.scenarios, "retired"), "retired"]] as const)
    if (exists(dir)) for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".yaml"))) if (!out.has(f.slice(0, -5))) out.set(f.slice(0, -5), { ...safeYaml(path.join(dir, f)), place });
  return out;
}

// ---------- one run ----------

function rel(run: ReturnType<typeof runPaths>, file: string | null) {
  return file && exists(file) ? `/files/${encodeURIComponent(run.id)}/${path.relative(run.dir, file).split(path.sep).map(encodeURIComponent).join("/")}` : null;
}

export function collect(id: string) {
  const run = runPaths(id);
  if (!exists(run.seed)) return null;
  const state = safeJson(run.state) ?? {};
  const spec = exists(run.req) ? safeYaml(run.req) : exists(path.join(run.spec, "draft.yaml")) ? { ...safeYaml(path.join(run.spec, "draft.yaml")), confirmed: false } : null;
  const split = safeJson(path.join(run.scenarios, "split.json"));
  const answers = exists(run.answers) ? (safeYaml(run.answers)?.answers ?? []) : [];

  // Transcripts: active agents, spend per step, and a few activity events.
  const tfiles = exists(run.transcripts) ? fs.readdirSync(run.transcripts).filter((f) => f.endsWith(".jsonl")) : [];
  const active: any[] = [];
  const sessions: any[] = [];
  const bySteps = new Map<string, any>();
  const activity: any[] = [];
  let lastActivity = mtime(run.state);
  for (const f of tfiles) {
    const label = f.slice(0, -6);
    const info = transcriptInfo(path.join(run.transcripts, f));
    if (!info) continue;
    lastActivity = Math.max(lastActivity, info.updatedAt);
    const { step, who } = stepOf(label);
    const working = !info.done && now() - info.updatedAt < SILENT_MS;
    const tool = info.runner === "agy" ? "Antigravity" : info.runner === "claude" ? "Claude Code" : "Starting";
    if (working) active.push({ label, who, step, tool, model: info.model || "—", startedAt: info.startedAt, lastAction: info.lastAction });
    const s = bySteps.get(step) ?? { step, tools: new Set<string>(), models: new Set<string>(), sessions: 0, ms: 0, costUsd: 0, costKnown: true, tokens: 0 };
    s.sessions++;
    if (info.runner) s.tools.add(tool);
    if (info.model) s.models.add(info.model);
    s.ms += info.done ? info.durationMs : now() - info.startedAt;
    s.tokens += info.tokens;
    if (info.costUsd === null) s.costKnown = false;
    else s.costUsd += info.costUsd;
    bySteps.set(step, s);
    sessions.push({ who, step, tool, model: info.model || "—", startedAt: info.startedAt, ms: info.done ? info.durationMs : now() - info.startedAt, done: info.done, ok: info.ok, working });
  }

  // Which rounds are "current": a ticket in progress, else whichever context finished last.
  const tickets = (exists(run.tickets) ? dirs(run.tickets).sort() : [])
    .map((t) => ({ id: t, t: safeYaml(path.join(run.tickets, t, "ticket.yaml")), st: safeJson(path.join(run.tickets, t, "state.json")) ?? {} }))
    .filter((x) => x.t);
  const contexts = [{ key: "build", roundsDir: run.rounds, loop: state }, ...tickets.map((x) => ({ key: x.id, roundsDir: path.join(run.tickets, x.id, "rounds"), loop: x.st.loop ?? {} }))];
  const inProgress = tickets.find((x) => x.t.status === "in_progress");
  // Verdicts come from the ticket in progress once it has a round; before that, from whichever context finished last.
  const withRounds = [...contexts].filter((c) => numDirs(c.roundsDir).length).sort((a, b) => mtime(a.roundsDir) - mtime(b.roundsDir));
  const inProgressCtx = inProgress ? contexts.find((c) => c.key === inProgress.id)! : null;
  const ctx = inProgressCtx && numDirs(inProgressCtx.roundsDir).length ? inProgressCtx : (withRounds.pop() ?? contexts[0]);
  const rounds = numDirs(ctx.roundsDir);
  const curRound = rounds.length ? rounds[rounds.length - 1] : 0;
  const curDir = path.join(ctx.roundsDir, String(curRound));
  const summary = curRound ? safeJson(path.join(curDir, "summary.json")) : null;
  const phase = !curRound ? "none" : summary ? "done" : exists(path.join(curDir, "snapshot")) ? "testing" : "building";

  // Checks: every scenario in use, with its verdict in the current round.
  const defs = allScenarios(run);
  const inUse: string[] = split ? [...split.visible, ...split.hidden] : [];
  const roundOver = phase === "done";
  const checks = inUse
    .map((sid) => {
      const s = defs.get(sid) ?? {};
      const fromSummary = summary?.scenarios?.[sid];
      const live = curRound ? liveVerdict(path.join(curDir, "results"), sid, roundOver) : { verdict: "waiting" as Verdict, flaky: false, attemptDir: null, at: 0 };
      const verdict: Verdict = fromSummary ? fromSummary.verdict : phase === "building" ? "waiting" : live.verdict;
      if (live.at && verdict !== "waiting") activity.push({ at: live.at, tone: verdict === "pass" ? "green" : verdict === "fail" ? "red" : verdict === "invalid" ? "amber" : "blue", text: `${sid} ${verdict === "pass" ? "passed" : verdict === "fail" ? "failed" : verdict === "invalid" ? "could not be judged" : "testing"}`, sub: s.title });
      const ex: any[] = s.expect ?? [];
      return {
        id: sid,
        requirement: s.requirement ?? sid.split("-")[1],
        kind: s.kind ?? "—",
        title: s.title ?? "",
        addedBy: s.added_by ?? null,
        verdict,
        flaky: fromSummary ? fromSummary.flaky : live.flaky,
        script: ex.filter((e) => e.type !== "judged").length,
        tester: ex.filter((e) => e.type === "judged").length,
        screenshot: rel(run, live.attemptDir ? path.join(live.attemptDir, "screenshot.png") : null),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  for (const r of rounds) {
    const s = safeJson(path.join(ctx.roundsDir, String(r), "summary.json"));
    if (s) activity.push({ at: mtime(path.join(ctx.roundsDir, String(r), "summary.json")), tone: s.failed ? "amber" : "green", text: `${ctx.key === "build" ? "" : `${ctx.key} · `}Round ${r} finished: ${s.passed} of ${s.total} pass`, sub: s.build_ok ? "" : "The build failed" });
  }

  const reqs = (spec?.requirements ?? []).map((r: any) => {
    const mine = checks.filter((c) => c.requirement === r.id);
    const settled = mine.filter((c) => ["pass", "fail", "invalid"].includes(c.verdict));
    const passed = mine.filter((c) => c.verdict === "pass").length;
    return { id: r.id, statement: r.statement, priority: r.priority, origin: r.origin, source: r.source ?? "", total: mine.length, passed, met: mine.length && settled.length === mine.length ? passed === mine.length : null };
  });

  const ticketRows = tickets.map(({ id: tid, t, st }) => {
    const o = t.outcome ?? {};
    activity.push({ at: Date.parse(t.filed_at) || 0, tone: "gray", text: `${tid} filed`, sub: t.text });
    if (o.closed_at) activity.push({ at: Date.parse(o.closed_at), tone: t.status === "shipped" ? "green" : t.status === "failed" ? "red" : "amber", text: `${tid} ${t.status === "shipped" ? `shipped as version ${o.version}` : t.status.replace("_", " ")}`, sub: o.reason ?? "" });
    const phase = t.status !== "in_progress" ? null : !st.delta ? "Working out the change" : !st.scenarios ? "Writing checks" : st.scenarios.added?.length && !st.before ? "Running new checks on the old version" : "Building and testing";
    return { id: tid, text: t.text, status: t.status, phase, kind: st.delta?.kind ?? null, summary: st.delta?.summary ?? "", version: o.version ?? null, newChecks: o.new_checks ?? null, newPassing: o.new_passing ?? null, failedBefore: o.failed_before_the_change ?? null, earlierRerun: o.earlier_checks_rerun ?? null, earlierPassing: o.earlier_still_passing ?? null, reason: o.reason ?? null, evidence: rel(run, path.join(run.tickets, tid, "evidence.html")) };
  });

  // Status and stations.
  const confirmed = !!spec?.confirmed;
  const working = active.length > 0 || now() - lastActivity < ACTIVE_MS;
  lastActivity = Math.max(lastActivity, ...active.map((a) => a.startedAt));
  const status = working ? "BUILDING" : state.done && !inProgress ? "READY" : !confirmed && !tfiles.length ? "QUEUED" : "CANCELED";
  const st = (cond: boolean, running: boolean) => (cond ? "done" : running ? "running" : "waiting");
  const buildDone = !!state.done;
  const inMain = ctx.key === "build" && !buildDone;
  const stations = [
    { name: "Requirements", state: st(confirmed, !confirmed && tfiles.length > 0), detail: spec ? `${spec.requirements?.length ?? 0} requirements` : "—" },
    { name: "Scenarios", state: st(!!split, confirmed && !split), detail: split ? `${inUse.length} checks` : "—" },
    { name: "Build", state: buildDone ? "done" : inMain && phase === "building" ? "running" : inMain && curRound ? "done" : "waiting", detail: inMain && curRound ? `Round ${curRound} of ${cfg.maxRounds}` : buildDone ? `Round ${state.best_round} shipped` : "—" },
    { name: "Test", state: buildDone ? "done" : inMain && phase === "testing" ? "running" : inMain && phase === "done" ? "done" : "waiting", detail: inMain && curRound ? `${checks.filter((c) => ["pass", "fail", "invalid"].includes(c.verdict)).length} of ${checks.length} checked` : buildDone ? "Every check run" : "—" },
    { name: "Ship", state: buildDone ? "done" : "waiting", detail: buildDone ? `Version ${state.version ?? 1}` : "—" },
  ];
  if (!working && !buildDone) for (const s of stations) if (s.state === "running") s.state = "stopped";

  const steps = [...bySteps.values()]
    .map((s) => ({ step: s.step, tools: [...s.tools].join(", "), models: [...s.models].join(", ") || "—", sessions: s.sessions, minutes: +(s.ms / 60000).toFixed(1), costUsd: s.costKnown ? +s.costUsd.toFixed(2) : null, tokens: s.tokens }))
    .sort((a, b) => a.step.localeCompare(b.step));
  const costKnown = steps.every((s) => s.costUsd !== null);
  const evidence = rel(run, path.join(run.dir, "evidence.html"));
  const must = reqs.filter((r: any) => r.priority === "must");

  // ---- Work items: the first build and every ticket, each moving through its own stations ----
  const roundRows = (dir: string) =>
    numDirs(dir).map((r) => {
      const s = safeJson(path.join(dir, String(r), "summary.json"));
      return { round: r, passed: s?.passed ?? null, total: s?.total ?? null, failed: s?.failed ?? null, invalid: s?.invalid ?? null, buildOk: s ? s.build_ok : null, finished: !!s };
    });
  const loopStage = (dir: string, live: boolean) => {
    const rs = numDirs(dir);
    const last = rs[rs.length - 1];
    const lastDir = path.join(dir, String(last ?? 0));
    const built = rs.length > 0 && (exists(path.join(lastDir, "snapshot")) || rs.length > 1);
    const tested = rs.some((r) => exists(path.join(dir, String(r), "summary.json")));
    const building = live && rs.length > 0 && !exists(path.join(lastDir, "snapshot"));
    const testing = live && rs.length > 0 && exists(path.join(lastDir, "snapshot")) && !exists(path.join(lastDir, "summary.json"));
    return { rounds: rs.length, building, testing, built, tested };
  };
  const firstSentenceOf = (s: string) => {
    const one = s.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/)[0];
    return one.length > 90 ? one.slice(0, one.lastIndexOf(" ", 88)) + "…" : one;
  };
  const mainLive = ctx.key === "build" && !buildDone && working;
  const ml = loopStage(run.rounds, mainLive);
  const mainRounds = roundRows(run.rounds);
  const shippedMain = mainRounds.find((r) => r.round === state.best_round);
  const stageState = (done: boolean, running: boolean, live: boolean) => (done ? "done" : running ? (live ? "running" : "stopped") : "waiting");
  const mainReview = safeJson(path.join(run.dir, "review", "review.json"));
  const planningDone = !!split && (!!state.plan_approved || ml.rounds > 0 || buildDone);
  const buildingDone = buildDone || !!mainReview || ["review", "held"].includes(state.stage);
  // Which board column an item is in: the first stage not yet done. A held review waits in Review; other failures are closed.
  const columnOf = (stages: { name: string; state: string }[]) => {
    const s = stages.find((x) => x.state !== "done" && x.state !== "skipped");
    return !s ? "Done" : s.state === "failed" && s.name !== "Review" ? "Done" : s.name;
  };
  const workItems: any[] = [
    {
      id: "BUILD",
      kind: "First Build",
      title: firstSentenceOf(fs.readFileSync(run.seed, "utf8")),
      request: fs.readFileSync(run.seed, "utf8").trim(),
      status: buildDone ? "shipped" : state.stage === "held" ? "held" : working && ctx.key === "build" ? "in_progress" : tfiles.length ? "stopped" : "queued",
      version: buildDone ? 1 : null,
      startedAt: mtime(run.seed),
      endedAt: buildDone ? mtime(path.join(run.versions, "v1")) || mtime(run.final) : null,
      stages: [
        { name: "Intake", state: "done", detail: state.intake?.from && state.intake.from !== "typed" ? state.intake.from : "Typed request" },
        { name: "Triage", state: stageState(confirmed, tfiles.length > 0, working), detail: spec ? `${spec.requirements?.length ?? 0} requirements${answers.length ? ` · ${answers.length} answered` : ""}` : "" },
        { name: "Planning", state: stageState(planningDone, confirmed, working), detail: split ? `${inUse.length} checks${state.plan_approved ? " · plan approved" : ""}` : "" },
        { name: "Building", state: stageState(buildingDone, planningDone, mainLive), detail: shippedMain ? `${shippedMain.passed} of ${shippedMain.total} pass` : ml.rounds ? `Round ${ml.rounds} of ${cfg.maxRounds}` : "" },
        { name: "Review", state: mainReview?.decision === "held" ? "failed" : buildDone && !mainReview ? "skipped" : stageState(mainReview?.decision === "ship", state.stage === "review", working), detail: mainReview ? `${mainReview.findings?.length ?? 0} findings${mainReview.fix ? (mainReview.fix.kept ? " · fixed" : " · fix not kept") : ""}${mainReview.decision === "held" ? " · held" : ""}` : state.stage === "review" ? "Reading the code" : "" },
        { name: "Done", state: buildDone ? "done" : "waiting", detail: buildDone ? "Version 1" : "" },
      ],
      checks: shippedMain ? { passed: shippedMain.passed, total: shippedMain.total } : null,
      plan: planView(safeJson(path.join(run.dir, "plan", "plan.json")), state.plan_approved ?? null),
      review: reviewView(mainReview),
      widget: widgetView(run),
      decisions: answers,
      change: null,
      rounds: mainRounds,
      outcome: null,
      evidence,
    },
  ];
  for (const { id: tid, t, st: ts } of tickets) {
    const live = t.status === "in_progress" && working;
    const dir = path.join(run.tickets, tid, "rounds");
    const tl = loopStage(dir, live);
    const o = t.outcome ?? {};
    const closed = ["shipped", "failed", "not_reproduced", "rejected", "held"].includes(t.status);
    const tReview = safeJson(path.join(run.tickets, tid, "review", "review.json"));
    const added = ts.scenarios?.added ?? [];
    const kind = ts.delta?.kind === "bug" ? "Bug Report" : ts.delta?.kind === "nothing" ? "Request" : "Change";
    const skipped = (cond: boolean) => (cond ? "skipped" : null);
    workItems.push({
      id: tid,
      kind,
      title: firstSentenceOf(t.text),
      request: t.text,
      status: t.status === "in_progress" && !working ? "stopped" : t.status,
      version: o.version ?? null,
      startedAt: Date.parse(t.filed_at) || 0,
      endedAt: o.closed_at ? Date.parse(o.closed_at) : null,
      stages: [
        { name: "Intake", state: "done", detail: "Filed" },
        { name: "Triage", state: stageState(!!ts.delta, t.status === "in_progress", live), detail: ts.delta ? kind : "" },
        { name: "Planning", state: skipped(ts.delta?.kind === "nothing") ?? stageState(!!ts.scenarios && (!added.length || !!ts.before || closed), !!ts.delta, live), detail: ts.scenarios ? `${added.length} new checks${ts.before ? ` · ${ts.before.failed.length} fail before` : ""}` : "" },
        { name: "Building", state: skipped(closed && !tl.rounds) ?? stageState(closed ? tl.rounds > 0 : exists(path.join(run.tickets, tid, "review")), tl.rounds > 0, live), detail: o.earlier_checks_rerun != null ? `${o.earlier_still_passing + o.new_passing} of ${o.earlier_checks_rerun + o.new_checks} pass` : tl.rounds ? `Round ${tl.rounds}` : "" },
        { name: "Review", state: tReview?.decision === "held" ? "failed" : tReview?.decision === "ship" ? "done" : closed ? "skipped" : stageState(false, exists(path.join(run.tickets, tid, "review")), live), detail: tReview ? `${tReview.findings?.length ?? 0} findings${tReview.decision === "held" ? " · held" : ""}` : "" },
        { name: "Done", state: t.status === "shipped" ? "done" : closed ? "failed" : "waiting", detail: t.status === "shipped" ? `Version ${o.version}` : closed ? (t.status === "rejected" ? "Nothing to build" : t.status === "not_reproduced" ? "Not reproduced" : t.status === "held" ? "Held at review" : "Not shipped") : "" },
      ],
      plan: null,
      review: reviewView(tReview),
      checks: o.new_checks != null ? { newPassed: o.new_passing, newTotal: o.new_checks, failedBefore: o.failed_before_the_change, earlierPassed: o.earlier_still_passing, earlierTotal: o.earlier_checks_rerun } : null,
      decisions: ts.delta?.answers ?? [],
      change: ts.delta ? { kind: ts.delta.kind, summary: ts.delta.summary, reason: ts.delta.reason ?? null, added: ts.delta.added ?? [], changed: ts.delta.changed ?? [], removed: ts.delta.removed ?? [], bugOf: ts.delta.bug_of ?? [] } : null,
      rounds: roundRows(dir),
      outcome: closed ? { status: t.status, reason: o.reason ?? null, regressions: o.regressions ?? [], newFailing: o.new_failing ?? [] } : null,
      evidence: rel(run, path.join(run.tickets, tid, "evidence.html")),
    });
  }
  for (const w of workItems) w.column = columnOf(w.stages);
  const current = workItems.find((w) => w.status === "in_progress") ?? workItems.find((w) => w.status === "stopped") ?? null;

  // ---- What needs the owner: the factory's "waiting on you" list ----
  const needs: any[] = [];
  const lastRoundOver = phase === "done";
  const notJudged = lastRoundOver ? checks.filter((c) => c.verdict === "invalid") : [];
  const failing = lastRoundOver ? checks.filter((c) => c.verdict === "fail") : [];
  if (spec && !confirmed && !working && now() - lastActivity < 30 * 60_000)
    needs.push({ tone: "blue", title: "Questions are waiting for you", detail: "The factory asked about what your idea leaves open. Answer them in the terminal where the run started.", action: null });
  if (state.stage === "held")
    needs.push({ tone: "amber", title: "Version 1 is waiting for your decision", detail: `You held it at review${state.held ? `: “${state.held}”` : ""}. Resume to decide again.`, action: { command: `bin/factory resume ${id}` } });
  if (current?.status === "stopped")
    needs.push({ tone: "amber", title: `${current.id === "BUILD" ? "The build" : current.id} stopped before it finished`, detail: "Nothing is running. Resume it to carry on from the last finished step.", action: { command: current.id === "BUILD" ? `bin/factory resume ${id}` : `bin/factory work ${id}` } });
  if (failing.length)
    needs.push({ tone: "red", title: `${failing.length} check${failing.length > 1 ? "s" : ""} still fail${failing.length > 1 ? "" : "s"}`, detail: failing.map((c) => `${c.id} ${c.title}`).join(" · "), action: { tab: "checks", filter: "fail" } });
  if (notJudged.length)
    needs.push({ tone: "amber", title: `${notJudged.length} check${notJudged.length > 1 ? "s" : ""} could not be judged`, detail: `The tester could not prove a result. Look at the recorded page: ${notJudged.map((c) => c.id).join(", ")}.`, action: { tab: "checks", filter: "invalid" } });
  for (const w of workItems.filter((w) => w.id !== "BUILD" && w.endedAt && now() - w.endedAt < 24 * 3600_000)) {
    if (w.status === "failed") needs.push({ tone: "red", title: `${w.id} was not shipped`, detail: `${w.title} ${w.outcome?.reason ? `— ${w.outcome.reason}.` : ""}`, action: { item: w.id } });
    if (w.status === "not_reproduced") needs.push({ tone: "amber", title: `${w.id}: the bug was not reproduced`, detail: `The check written for “${w.title}” passes on the current version, so nothing was changed. Add detail and file it again if it still happens.`, action: { item: w.id } });
  }
  const queued = workItems.filter((w) => w.status === "queued" && w.id !== "BUILD");
  if (queued.length && !working) needs.push({ tone: "blue", title: `${queued.length} ticket${queued.length > 1 ? "s are" : " is"} waiting in the queue`, detail: queued.map((w) => `${w.id} ${w.title}`).join(" · "), action: { command: `bin/factory work ${id}` } });

  return {
    id,
    title: workItems[0].title,
    workItems,
    current: current ? current.id : null,
    needs,
    seed: fs.readFileSync(run.seed, "utf8").trim(),
    summary: spec?.summary ?? "",
    stack: state.stack ?? "vite",
    status,
    lastActivity,
    version: state.version ?? (buildDone ? 1 : null),
    context: ctx.key,
    ticketPhase: inProgress ? { id: inProgress.id, text: inProgress.t.text, phase: ticketRows.find((t) => t.id === inProgress.id)?.phase } : null,
    round: inProgress && ctx.key !== inProgress.id ? 0 : curRound,
    phase: inProgress && ctx.key !== inProgress.id ? "none" : phase,
    maxRounds: cfg.maxRounds,
    stations,
    confirmedBy: spec?.confirmed_by ?? null,
    answers,
    requirements: reqs,
    checks,
    tickets: ticketRows,
    agents: { active: active.sort((a, b) => a.startedAt - b.startedAt), steps, recent: sessions.sort((a, b) => b.startedAt - a.startedAt).slice(0, 30) },
    activity: activity.filter((a) => a.at).sort((a, b) => b.at - a.at).slice(0, 40),
    evidence,
    totals: {
      checks: checks.length,
      passing: checks.filter((c) => c.verdict === "pass").length,
      failing: checks.filter((c) => c.verdict === "fail").length,
      notJudged: checks.filter((c) => c.verdict === "invalid").length,
      testing: checks.filter((c) => c.verdict === "testing" || c.verdict === "retesting").length,
      mustMet: must.filter((r: any) => r.met === true).length,
      mustTotal: must.length,
      costUsd: costKnown ? +steps.reduce((n, s) => n + (s.costUsd ?? 0), 0).toFixed(2) : null,
      tokens: steps.reduce((n, s) => n + s.tokens, 0),
      sessions: steps.reduce((n, s) => n + s.sessions, 0),
    },
  };
}

function listRuns() {
  return dirs(RUNS)
    .filter((d) => exists(path.join(RUNS, d, "seed.txt")))
    .map((d) => {
      const run = runPaths(d);
      const state = safeJson(run.state) ?? {};
      const spec = exists(run.req) ? safeYaml(run.req) : null;
      const last = Math.max(mtime(run.state), mtime(run.transcripts), mtime(run.rounds), mtime(run.tickets));
      const busy = exists(run.transcripts) && fs.readdirSync(run.transcripts).some((f) => now() - mtime(path.join(run.transcripts, f)) < SILENT_MS && !transcriptInfo(path.join(run.transcripts, f))?.done);
      const working = busy || now() - last < ACTIVE_MS;
      const seedText = fs.readFileSync(run.seed, "utf8").replace(/\s+/g, " ").trim();
      const title = seedText.split(/(?<=[.!?])\s/)[0];
      return { id: d, title: title.length > 60 ? title.slice(0, title.lastIndexOf(" ", 58)) + "…" : title, summary: spec?.summary ?? seedText, version: state.version ?? (state.done ? 1 : null), status: working ? "BUILDING" : state.done ? "READY" : "CANCELED", lastActivity: last };
    })
    .sort((a, b) => b.lastActivity - a.lastActivity);
}

// ---------- server ----------

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".svg": "image/svg+xml" };

function sendFile(res: http.ServerResponse, base: string, relPath: string) {
  const file = path.resolve(base, relPath);
  if (!file.startsWith(path.resolve(base) + path.sep) || !exists(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

export function startDashboard(port: number) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = decodeURIComponent(url.pathname);
    try {
      if (p === "/api/runs") return void res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(listRuns()));
      if (p.startsWith("/api/run/")) {
        const data = collect(p.slice(9));
        return void res.writeHead(data ? 200 : 404, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data ?? { error: "No such run" }));
      }
      if (p.startsWith("/files/")) {
        const [, , id, ...rest] = p.split("/");
        if (!id || id.includes("..")) return void res.writeHead(404).end();
        return sendFile(res, path.join(RUNS, id), rest.join("/"));
      }
      if (p.startsWith("/fonts/")) return sendFile(res, path.join(UI, "fonts"), p.slice(7));
      if (p === "/" || p === "/index.html") return sendFile(res, UI, "index.html");
      return sendFile(res, UI, p.slice(1));
    } catch (e: any) {
      res.writeHead(500, { "Content-Type": "text/plain" }).end(String(e?.message ?? e));
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`Factory floor: http://127.0.0.1:${port}/   (Ctrl+C to stop; it only reads the runs folder)`));
  return server;
}

