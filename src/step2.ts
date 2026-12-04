// Step 2: checks are written from the confirmed requirements before any code exists, by an agent that never sees the app.
import fs from "node:fs";
import path from "node:path";
import { askData } from "./agent.ts";
import { ask } from "./io.ts";
import { cfg, exists, log, norm, prompt, read, readJson, readYaml, rng, toYaml, writeJson, writeYaml } from "./util.ts";
import type { Run } from "./util.ts";
import type { Spec } from "./step1.ts";

export type Expect = { type: "present" | "absent" | "judged"; text: string };
export type Scenario = {
  id: string;
  requirement: string;
  kind: "happy" | "edge" | "negative";
  title: string;
  now?: string;
  given: string[];
  when: string[];
  expect: Expect[];
};
export type Loaded = { all: Scenario[]; visible: Scenario[]; hidden: Scenario[]; hiddenIds: string[] };

function checker(spec: Spec, allowUnclear: boolean) {
  return (v: any): string | null => {
    if (!Array.isArray(v.scenarios)) return "scenarios must be a list";
    const reqIds = new Set(spec.requirements.map((r) => r.id));
    const ids = new Set<string>();
    const per: Record<string, any[]> = {};
    for (const s of v.scenarios) {
      if (typeof s?.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(s.id)) return `scenario id "${s?.id}" must use only letters, digits and dashes`;
      if (ids.has(s.id)) return `scenario id ${s.id} is used twice`;
      ids.add(s.id);
      if (!reqIds.has(s.requirement)) return `${s.id}: unknown requirement "${s.requirement}"`;
      if (!["happy", "edge", "negative"].includes(s.kind)) return `${s.id}: kind must be happy, edge or negative`;
      if (typeof s.title !== "string" || !s.title.trim()) return `${s.id}: title is missing`;
      if (!Array.isArray(s.when) || !s.when.length) return `${s.id}: when must list at least one user action`;
      if (!Array.isArray(s.expect) || !s.expect.length) return `${s.id}: expect must list at least one expectation`;
      for (const e of s.expect)
        if (!["present", "absent", "judged"].includes(e?.type) || typeof e.text !== "string" || !e.text.trim())
          return `${s.id}: every expectation needs a type (present, absent or judged) and a text`;
      (per[s.requirement] ??= []).push(s);
    }
    const unclear = new Set<string>((v.unclear ?? []).map((u: any) => u.requirement));
    if (unclear.size && !allowUnclear) return "the owner has answered; write scenarios for every requirement and leave unclear empty";
    for (const r of spec.requirements) {
      if (unclear.has(r.id)) continue;
      const list = per[r.id] ?? [];
      if (list.length < cfg.minScenariosPerRequirement)
        return `${r.id} has ${list.length} scenarios; write at least ${cfg.minScenariosPerRequirement}, or list it under unclear with a question`;
      if (!list.some((s) => s.kind !== "happy")) return `${r.id} needs at least one edge or negative scenario`;
    }
    return null;
  };
}

export async function scenariosStep(run: Run, spec: Spec): Promise<Loaded> {
  const splitFile = path.join(run.scenarios, "split.json");
  if (exists(splitFile)) {
    const l = loadScenarios(run);
    log(`\nStep 2  Scenarios\n  ${l.all.length} scenarios already written, ${l.hidden.length} hidden from the builder`);
    return l;
  }
  log("\nStep 2  Scenarios");
  const base = { cwd: run.scenarios, transcripts: run.transcripts, role: "scenario" };
  const vars = () => ({
    seed: read(run.seed), // the owner's words, passed on verbatim
    answers: exists(run.answers) ? read(run.answers) : "(no questions were asked)",
    requirements: toYaml(spec.requirements.map(({ status, ...r }) => r)),
    min: cfg.minScenariosPerRequirement,
  });
  let out = await askData({ ...base, label: "scenario-writer", prompt: prompt("scenario-writer", vars()) }, checker(spec, true));

  // A requirement the writer cannot pin down goes back to the owner as a question.
  const unclear: any[] = out.value.unclear ?? [];
  if (unclear.length) {
    const told: string[] = [];
    for (const u of unclear) {
      const a = await ask(`\n  The scenario writer cannot say what should happen for ${u.requirement}.\n  ${u.question}`);
      const r = spec.requirements.find((x) => x.id === u.requirement);
      if (r && a.text) (r.clarifications ??= []).push(`${u.question} -> ${a.text}`);
      told.push(`${u.requirement}: ${u.question}\nOwner's answer, verbatim: ${a.text || "(no answer; use your best judgement and keep the expectation of type judged)"}`);
    }
    writeYaml(run.req, spec);
    out = await askData(
      { ...base, label: "scenario-writer-clarified", resume: out.res.sessionId, prompt: `The owner answered your questions:\n\n${told.join("\n\n")}\n\nNow answer with the complete JSON: every scenario for every requirement, and an empty unclear list.` },
      checker(spec, false),
    );
  }

  // The owner skims the one-line titles.
  for (let changes = 0; ; ) {
    const scs: Scenario[] = out.value.scenarios;
    log(`  ${scs.length} scenarios written:`);
    for (const r of spec.requirements) {
      log(`    ${r.id}  ${r.statement.slice(0, 90)}${r.statement.length > 90 ? "…" : ""}`);
      for (const s of scs.filter((x) => x.requirement === r.id)) log(`      ${s.id.padEnd(9)} ${s.kind.padEnd(8)} ${s.title}`);
    }
    const a = await ask(`\n  Press Enter to accept these scenarios, or type what to change.`);
    if (!a.text) break;
    if (++changes > 3) throw new Error("Too many rounds of changes to the scenarios.");
    out = await askData(
      { ...base, label: `scenario-change-${changes}`, resume: out.res.sessionId, prompt: `The owner skimmed the scenario titles and asked for this change, in their exact words:\n\n<change>\n${a.text}\n</change>\n\nApply it and answer with the complete JSON, with an empty unclear list.` },
      checker(spec, false),
    );
  }

  // A script can only check exact text that a requirement fixed in quotes. Anything else becomes a judged check,
  // so that a scenario never fails the builder for wording nobody told it about.
  const promised = norm(spec.requirements.map((r) => r.statement).join(" \n "));
  let softened = 0;
  const scenarios: Scenario[] = out.value.scenarios.map((s: any) => ({
    id: s.id,
    requirement: s.requirement,
    kind: s.kind,
    title: String(s.title).trim(),
    ...(s.now ? { now: String(s.now) } : {}),
    given: (s.given ?? []).map(String),
    when: s.when.map(String),
    expect: s.expect.map((e: any) => {
      const text = String(e.text).trim();
      if (e.type === "judged" || promised.includes(norm(text))) return { type: e.type, text };
      softened++;
      return e.type === "present"
        ? { type: "judged", text: `The page shows this, or wording with the same meaning: "${text}"` }
        : { type: "judged", text: `The page shows nothing with the meaning of: "${text}"` };
    }),
  }));

  // A script, not an agent, picks which scenario of each requirement the builder never sees.
  const seed = Date.now() % 2147483647;
  const rand = rng(seed);
  const hiddenIds: string[] = [];
  for (const r of spec.requirements) {
    const list = scenarios.filter((s) => s.requirement === r.id);
    hiddenIds.push(list[Math.floor(rand() * list.length)].id);
  }
  fs.mkdirSync(run.hiddenVault, { recursive: true });
  for (const s of scenarios) {
    const dir = hiddenIds.includes(s.id) ? run.hiddenVault : path.join(run.scenarios, "visible");
    writeYaml(path.join(dir, `${s.id}.yaml`), s);
  }
  writeJson(splitFile, {
    picked_by: "script (seeded random, one per requirement)",
    seed,
    hidden: hiddenIds,
    visible: scenarios.filter((s) => !hiddenIds.includes(s.id)).map((s) => s.id),
    exact_text_checks_turned_into_judged: softened,
    written_before_any_code: new Date().toISOString(),
  });
  const kinds = (k: string) => scenarios.filter((s) => s.kind === k).length;
  log(`  ${scenarios.length} scenarios (${kinds("happy")} happy, ${kinds("edge")} edge, ${kinds("negative")} negative); ${hiddenIds.length} hidden from the builder, one per requirement`);
  return loadScenarios(run);
}

export function loadScenarios(run: Run): Loaded {
  const split = readJson(path.join(run.scenarios, "split.json"));
  const revealed = path.join(run.scenarios, "hidden");
  const from = (dir: string, ids: string[]) => ids.map((id) => readYaml(path.join(dir, `${id}.yaml`)) as Scenario);
  const visible = from(path.join(run.scenarios, "visible"), split.visible);
  const hidden = from(exists(path.join(revealed, `${split.hidden[0]}.yaml`)) ? revealed : run.hiddenVault, split.hidden);
  const order = (a: Scenario, b: Scenario) => a.id.localeCompare(b.id, undefined, { numeric: true });
  return { all: [...visible, ...hidden].sort(order), visible, hidden, hiddenIds: split.hidden };
}
