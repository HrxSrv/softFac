// The independent check. A tester agent drives the browser; this script records the page and decides
// everything that can be decided without judgement. A pass always rests on saved evidence.
import fs from "node:fs";
import path from "node:path";
import { runAgent } from "./agent.ts";
import { sh } from "./app.ts";
import { ROOT, cfg, extractData, isWidget, log, norm, pool, prompt, read, toYaml, write, writeYaml } from "./util.ts";
import { setViewport } from "./widget.ts";
import type { Spec } from "./step1.ts";
import type { Scenario } from "./step2.ts";

export type Check = { expect: number; type: string; text: string; result: "pass" | "fail" | "invalid"; decided_by: "script" | "tester"; quote?: string; note?: string };
export type Attempt = {
  attempt: number;
  verdict: "pass" | "fail" | "invalid";
  reason?: string;
  observed?: string;
  blocked_at?: string | null;
  checks: Check[];
  console_errors: number;
  dir: string;
  costUsd: number;
  seconds: number;
  refused_actions: number;
};
export type ScenarioResult = { id: string; requirement: string; title: string; kind: string; verdict: "pass" | "fail" | "invalid"; flaky: boolean; attempts: Attempt[] };
export type TestCtx = { tag: string; url: string; outDir: string; transcripts: string; spec: Spec; lenient?: boolean };

/** A quote may give several proofs, one per line. Every one of them must be on the recorded page. */
const quoteParts = (quote: string) => quote.split(/\n+/).map((q) => q.trim()).filter((q) => q.length >= 2);

// What the script records as "the page": its visible text, then every form field as a line "label: value".
// What is typed or chosen in a field is not part of a page's text, so without this a tester could not prove it.
export const RECORD_PAGE = `() => {
  const label = (el) => ((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute("aria-label") || el.placeholder || el.name || el.id || el.type || "field").replace(/\\s+/g, " ").trim();
  const lines = [];
  for (const el of document.querySelectorAll("input, select, textarea")) {
    if (el.type === "hidden") continue;
    const v = el.type === "checkbox" || el.type === "radio" ? (el.checked ? "checked" : "not checked") : el.tagName === "SELECT" ? (el.selectedOptions[0] ? el.selectedOptions[0].text : "") : el.value;
    lines.push(label(el) + ": " + v);
  }
  return document.body.innerText + (lines.length ? "\\n\\n[fields]\\n" + lines.join("\\n") : "");
}`;

async function runAttempt(ctx: TestCtx, s: Scenario, n: number): Promise<Attempt> {
  const dir = path.join(ctx.outDir, s.id, `attempt-${n}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  if (isWidget()) setViewport(dir); // the tester's browser opens at the size the widget is used at
  const session = `t-${ctx.tag}-${s.id}-${n}`.replace(/[^A-Za-z0-9-]/g, "-");
  // A widget's tester gets its own address, and with it its own saved data.
  const base = isWidget() ? `${ctx.url}/t/${session}` : ctx.url;
  const url = s.now ? `${base}/?now=${encodeURIComponent(s.now)}` : `${base}/`;
  // Lenient mode is for scoring a build that was never told the exact wording (the solo baseline):
  // an exact-text check becomes "this, or wording with the same meaning".
  const expect = s.expect.map((e) =>
    ctx.lenient && e.type === "present" ? { type: "judged" as const, text: `The page shows this, or wording with the same meaning: "${e.text}"` } : e,
  );
  const shown = { ...s, expect };
  writeYaml(path.join(dir, "scenario.yaml"), shown);
  const req = ctx.spec.requirements.find((r) => r.id === s.requirement);

  // The tester can run one command only (`pw`) and can read only its own empty folder. It cannot reach the source code.
  let res = await runAgent({
    role: "tester",
    label: `${ctx.tag}-${s.id}-a${n}`,
    cwd: dir,
    transcripts: ctx.transcripts,
    tools: "Bash,Read",
    allowed: ["Bash(pw *)", "Read"],
    env: { PW_SESSION: session },
    prompt: prompt("tester", { url, req_id: s.requirement, req_statement: req?.statement ?? "", scenario: toYaml(shown) }),
  });

  let t: any = null;
  let unreadable = "";
  if (res.ok) {
    try {
      t = extractData(res.text);
    } catch (e: any) {
      unreadable = e.message;
      const again = await runAgent({ role: "tester", label: `${ctx.tag}-${s.id}-a${n}-resend`, cwd: dir, transcripts: ctx.transcripts, tools: "", resume: res.sessionId, prompt: `Your answer could not be read as JSON (${e.message}). Send the same answer again as valid JSON only, in one fenced json block. Do not use the browser again.` });
      try {
        t = extractData(again.text);
        unreadable = "";
      } catch {}
      res = { ...res, costUsd: res.costUsd + again.costUsd, durationMs: res.durationMs + again.durationMs };
    }
  }

  // The script, not the agent, records the final page. The agent cannot hand in a page it made up.
  const pw = (args: string[]) => sh(path.join(ROOT, "bin", "pw"), args, dir, { env: { SOFTFAC_ROOT: ROOT, PW_SESSION: session }, timeoutMs: 60_000 });
  let page: string | null = null;
  const raw = path.join(dir, "page.json");
  await pw(["eval", RECORD_PAGE, `--filename=${raw}`]);
  if (fs.existsSync(raw)) {
    try {
      page = JSON.parse(read(raw));
    } catch {
      page = read(raw);
    }
    fs.rmSync(raw);
    write(path.join(dir, "page.txt"), page ?? "");
  }
  await pw(["snapshot", `--filename=${path.join(dir, "snapshot.yml")}`]);
  await pw(["screenshot", `--filename=${path.join(dir, "screenshot.png")}`, "--full-page"]);
  const cons = (await pw(["console", "warning"])).out;
  write(path.join(dir, "console.txt"), cons);
  await pw(["close"]);
  fs.rmSync(path.join(dir, ".playwright-cli"), { recursive: true, force: true });
  const snapshot = fs.existsSync(path.join(dir, "snapshot.yml")) ? read(path.join(dir, "snapshot.yml")) : "";
  const consoleErrors = Number(/Errors:\s*(\d+)/.exec(cons)?.[1] ?? 0);

  const a: Attempt = { attempt: n, verdict: "invalid", checks: [], console_errors: consoleErrors, dir, costUsd: res.costUsd, seconds: Math.round(res.durationMs / 1000), refused_actions: res.denials.length };
  const done = (verdict: Attempt["verdict"], reason?: string) => {
    a.verdict = verdict;
    if (reason) a.reason = reason;
    writeYaml(path.join(dir, "verdict.yaml"), { scenario: s.id, requirement: s.requirement, ...a, dir: undefined, evidence: ["page.txt", "snapshot.yml", "screenshot.png", "console.txt"] });
    return a;
  };
  if (!res.ok) return done("invalid", `the tester did not finish: ${res.error}`);
  if (unreadable) return done("invalid", `the tester's answer could not be read: ${unreadable}`);
  if (!t || typeof t !== "object") return done("invalid", "the tester's answer could not be read");
  a.observed = String(t.observed ?? "").trim();
  a.blocked_at = t.blocked_at ?? null;
  if (page === null) return done("invalid", "the final page could not be recorded (the browser was not open)");
  if (t.steps_completed !== true) return done("fail", `a step could not be carried out: ${a.blocked_at ?? "not stated"}`);

  const pageN = norm(page);
  const proof = pageN + " \n " + norm(snapshot);
  expect.forEach((e, i) => {
    const c: Check = { expect: i + 1, type: e.type, text: e.text, result: "fail", decided_by: "script" };
    if (e.type === "present") c.result = pageN.includes(norm(e.text)) ? "pass" : "fail";
    else if (e.type === "absent") c.result = pageN.includes(norm(e.text)) ? "fail" : "pass";
    else {
      c.decided_by = "tester";
      const j = (t.judged ?? []).find((x: any) => Number(x?.expect) === i + 1);
      if (!j) {
        c.result = "invalid";
        c.note = "the tester gave no verdict for this expectation";
      } else {
        c.quote = String(j.quote ?? "").trim();
        c.note = String(j.note ?? "").trim();
        if (j.result !== "pass") c.result = "fail";
        // Evidence audit: a pass counts only if the quoted proof really is on the recorded page.
        else if (quoteParts(c.quote).length && quoteParts(c.quote).every((q) => proof.includes(norm(q)))) c.result = "pass";
        else {
          c.result = "invalid";
          c.note = `passed by the tester, but the quoted proof is not on the recorded page. ${c.note}`;
        }
      }
    }
    a.checks.push(c);
  });
  if (a.checks.some((c) => c.result === "fail")) return done("fail");
  if (a.checks.some((c) => c.result === "invalid")) return done("invalid", "a pass had no proof on the recorded page");
  return done("pass");
}

/** Run every scenario. Anything that does not pass is run once more by a fresh tester before it is reported. */
export async function testAll(ctx: TestCtx, scenarios: Scenario[]): Promise<Record<string, ScenarioResult>> {
  const results = await pool(scenarios, cfg.testers, async (s) => {
    const attempts = [await runAttempt(ctx, s, 1)];
    if (attempts[0].verdict !== "pass") attempts.push(await runAttempt(ctx, s, 2));
    const verdict = attempts.some((a) => a.verdict === "pass") ? "pass" : attempts.some((a) => a.verdict === "fail") ? "fail" : "invalid";
    const flaky = verdict === "pass" && attempts.length > 1;
    log(`    ${verdict === "pass" ? "✓" : verdict === "fail" ? "✗" : "?"} ${s.id.padEnd(9)} ${s.title}${flaky ? "   (failed once, passed on the re-run)" : ""}`);
    return { id: s.id, requirement: s.requirement, title: s.title, kind: s.kind, verdict, flaky, attempts } as ScenarioResult;
  });
  return Object.fromEntries(results.map((r) => [r.id, r]));
}

export type Summary = {
  round: number | string;
  build_ok: boolean;
  build_output?: string;
  total: number;
  passed: number;
  failed: number;
  invalid: number;
  flaky: number;
  must_total: number;
  must_met: number;
  requirements: Record<string, { priority: string; met: boolean; passed: number; total: number }>;
  scenarios: Record<string, { verdict: string; flaky: boolean; requirement: string; title: string; hidden: boolean }>;
  hidden_failed: string[];
  test_cost_usd: number;
  seconds: number;
};

export function summarize(round: number | string, spec: Spec, scenarios: Scenario[], hiddenIds: string[], results: Record<string, ScenarioResult> | null, build: { ok: boolean; output?: string }, seconds: number): Summary {
  const sc: Summary["scenarios"] = {};
  for (const s of scenarios)
    sc[s.id] = { verdict: results ? results[s.id].verdict : "fail", flaky: results ? results[s.id].flaky : false, requirement: s.requirement, title: s.title, hidden: hiddenIds.includes(s.id) };
  const reqs: Summary["requirements"] = {};
  for (const r of spec.requirements) {
    const mine = Object.values(sc).filter((x) => x.requirement === r.id);
    const passed = mine.filter((x) => x.verdict === "pass").length;
    reqs[r.id] = { priority: r.priority, met: mine.length > 0 && passed === mine.length, passed, total: mine.length };
  }
  const v = Object.values(sc);
  const must = Object.values(reqs).filter((r) => r.priority === "must");
  return {
    round,
    build_ok: build.ok,
    ...(build.ok ? {} : { build_output: (build.output ?? "").slice(-4000) }),
    total: v.length,
    passed: v.filter((x) => x.verdict === "pass").length,
    failed: v.filter((x) => x.verdict === "fail").length,
    invalid: v.filter((x) => x.verdict === "invalid").length,
    flaky: v.filter((x) => x.flaky).length,
    must_total: must.length,
    must_met: must.filter((r) => r.met).length,
    requirements: reqs,
    scenarios: sc,
    hidden_failed: Object.entries(sc).filter(([, x]) => x.hidden && x.verdict === "fail").map(([id]) => id),
    test_cost_usd: results ? Object.values(results).reduce((n, r) => n + r.attempts.reduce((m, a) => m + a.costUsd, 0), 0) : 0,
    seconds,
  };
}
