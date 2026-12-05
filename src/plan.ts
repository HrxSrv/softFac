// Planning, second half: after the checks are written, a planner proposes the screens and the exact rules, and the
// owner approves the plan before any code is written. The builder then follows the approved plan.
import path from "node:path";
import { askData } from "./agent.ts";
import { ask } from "./io.ts";
import { exists, loadState, log, prompt, read, readJson, saveState, toYaml, write, writeJson } from "./util.ts";
import type { Run } from "./util.ts";
import type { Spec } from "./step1.ts";
import type { Loaded } from "./step2.ts";

export type Plan = {
  deliverable: string;
  screens: { name: string; shows: string; user_can: string }[];
  rules: { requirement: string; logic: string }[];
  data: string;
  out_of_scope: string[];
  risks: string[];
};

export const planPaths = (run: Run) => ({ json: path.join(run.dir, "plan", "plan.json"), md: path.join(run.dir, "plan", "plan.md") });

function check(v: any): string | null {
  if (typeof v.deliverable !== "string" || !v.deliverable.trim()) return "deliverable is missing";
  if (!Array.isArray(v.screens) || !v.screens.length) return "screens must be a non-empty list";
  if (!Array.isArray(v.rules)) return "rules must be a list (it may be empty)";
  if (typeof v.data !== "string") return "data must be a string";
  if (!Array.isArray(v.out_of_scope) || !Array.isArray(v.risks)) return "out_of_scope and risks must be lists";
  return null;
}

export function planMarkdown(p: Plan, sc: Loaded, approvedBy?: string): string {
  const out = [`# Plan`, "", p.deliverable, "", "## Screens"];
  p.screens.forEach((s, i) => out.push(`${i + 1}. **${s.name}**: ${s.shows} The user can ${s.user_can.replace(/^the user can /i, "")}`));
  if (p.rules.length) {
    out.push("", "## Rules");
    for (const r of p.rules) out.push(`- **${r.requirement}**: ${r.logic}`);
  }
  out.push("", "## Data", p.data, "", "## Checks", `${sc.all.length} checks written before any code; the app is done when they pass.`);
  const worked = sc.all.filter((s) => /^worked example/i.test(s.title));
  if (worked.length) out.push(`${worked.length} of them are the worked examples from the request: the app must give the same results.`);
  if (p.out_of_scope.length) out.push("", "## Out of scope", ...p.out_of_scope.map((x) => `- ${x}`));
  if (p.risks.length) out.push("", "## Risks", ...p.risks.map((x) => `- ${x}`));
  if (approvedBy) out.push("", `Approved by ${approvedBy}.`);
  return out.join("\n") + "\n";
}

export async function planStep(run: Run, spec: Spec, sc: Loaded): Promise<Plan> {
  const pp = planPaths(run);
  const state = loadState(run);
  if (state.plan_approved && exists(pp.json)) {
    log(`  Plan already approved (${state.plan_approved})`);
    return readJson(pp.json);
  }
  const base = { cwd: path.dirname(pp.json), transcripts: run.transcripts, role: "planner" };
  const vars = {
    seed: read(run.seed),
    answers: exists(run.answers) ? read(run.answers) : "(no questions were asked)",
    requirements: toYaml(spec.requirements.map(({ status, ...r }) => r)),
    checks: sc.all.map((s) => `${s.id} (${s.requirement}, ${s.kind}): ${s.title}`).join("\n"),
  };
  let out = await askData({ ...base, label: "planner", prompt: prompt("planner", vars) }, check);
  for (let changes = 0; ; changes++) {
    const p: Plan = out.value;
    log(`\n  The plan: ${p.deliverable}`);
    p.screens.forEach((s, i) => log(`    Screen ${i + 1}  ${s.name}: ${s.shows}`));
    for (const r of p.rules) log(`    Rule ${r.requirement.padEnd(4)} ${r.logic}`);
    if (p.risks.length) log(`    Risks: ${p.risks.join(" | ")}`);
    log(`    Full plan: ${path.relative(process.cwd(), pp.md)}`);
    write(pp.md, planMarkdown(p, sc));
    const a = await ask(changes < 2 ? "\n  Approve this plan? Press Enter to approve, or type what to change:" : "\n  Approve this plan? Press Enter to approve (changes after this go in a ticket):");
    if (!a.text || changes >= 2) {
      const by = a.by === "human" ? "the owner" : a.by === "auto" ? "nobody (accepted automatically with --yes)" : "the owner (answers file)";
      writeJson(pp.json, p);
      write(pp.md, planMarkdown(p, sc, by));
      saveState(run, { ...loadState(run), plan_approved: by });
      log(`  Plan approved by ${by}`);
      return p;
    }
    out = await askData(
      { ...base, label: `planner-change${changes + 1}`, resume: out.res.sessionId, prompt: `The owner asks for this change, in their words:\n\n${a.text}\n\nAnswer with the complete revised plan in the same JSON shape. If the change contradicts a confirmed requirement, keep the requirement and say so in risks.` },
      check,
    );
  }
}
