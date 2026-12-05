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

/**
 * Clean up what the writer sent. A script can only check exact text that a requirement fixed in quotes; anything else
 * becomes a judged check, so that a scenario never fails the builder for wording nobody told it about.
 */
export function tidyScenarios(raw: any[], spec: Spec): { scenarios: Scenario[]; softened: number } {
  const promised = norm(spec.requirements.map((r) => r.statement).join(" \n "));
  let softened = 0;
  const scenarios: Scenario[] = raw.map((s: any) => ({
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
  return { scenarios, softened };
}

/** Add scenarios to a product that already has some (a ticket). Ids are given by the script, continuing each requirement's count. */
export function addScenarios(run: Run, fresh: Scenario[], by: string): string[] {
  const splitFile = path.join(run.scenarios, "split.json");
  const split = readJson(splitFile);
  const known: string[] = [...split.visible, ...split.hidden, ...(split.retired ?? []).map((r: any) => r.id), ...(split.withdrawn ?? [])];
  const ids: string[] = [];
  for (const s of fresh) {
    let n = known.filter((id) => id.startsWith(`S-${s.requirement}-`)).length + 1;
    let id = `S-${s.requirement}-${String(n).padStart(2, "0")}`;
    while (known.includes(id)) id = `S-${s.requirement}-${String(++n).padStart(2, "0")}`;
    known.push(id);
    ids.push(id);
    split.visible.push(id);
    writeYaml(path.join(run.scenarios, "visible", `${id}.yaml`), { ...s, id, added_by: by });
  }
  writeJson(splitFile, split);
  return ids;
}

/** Take scenarios out of use (their requirement changed or went away). The files are kept under scenarios/retired. */
export function retireScenarios(run: Run, ids: string[], by: string) {
  const splitFile = path.join(run.scenarios, "split.json");
  const split = readJson(splitFile);
  for (const id of ids) {
    const from = ["visible", "hidden"].map((d) => path.join(run.scenarios, d, `${id}.yaml`)).find((f) => exists(f));
    if (!from) continue;
    fs.mkdirSync(path.join(run.scenarios, "retired"), { recursive: true });
    fs.renameSync(from, path.join(run.scenarios, "retired", `${id}.yaml`));
    split.visible = split.visible.filter((x: string) => x !== id);
    split.hidden = split.hidden.filter((x: string) => x !== id);
    (split.retired ??= []).push({ id, by });
  }
  writeJson(splitFile, split);
}

/** Undo a ticket's scenario changes when the ticket does not ship. */
export function undoScenarioChanges(run: Run, added: string[], retired: string[], keepIn: string) {
  const splitFile = path.join(run.scenarios, "split.json");
  const split = readJson(splitFile);
  for (const id of added) {
    const f = path.join(run.scenarios, "visible", `${id}.yaml`);
    if (exists(f)) {
      fs.mkdirSync(keepIn, { recursive: true });
      fs.renameSync(f, path.join(keepIn, `${id}.yaml`));
    }
    split.visible = split.visible.filter((x: string) => x !== id);
    (split.withdrawn ??= []).push(id);
  }
  for (const id of retired) {
    const f = path.join(run.scenarios, "retired", `${id}.yaml`);
    if (exists(f)) fs.renameSync(f, path.join(run.scenarios, "visible", `${id}.yaml`));
    split.retired = (split.retired ?? []).filter((r: any) => r.id !== id);
    if (!split.visible.includes(id)) split.visible.push(id);
  }
  writeJson(splitFile, split);
}

export async function scenariosStep(run: Run, spec: Spec): Promise<Loaded> {
  const splitFile = path.join(run.scenarios, "split.json");
  if (exists(splitFile)) {
    const l = loadScenarios(run);
    log(`\nPlanning  Checks and plan\n  ${l.all.length} scenarios already written${l.hidden.length ? `, ${l.hidden.length} hidden from the builder` : ""}`);
    return l;
  }
  log("\nPlanning  Checks written before any code, then a plan for you to approve");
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

  const { scenarios, softened } = tidyScenarios(out.value.scenarios, spec);

  // Optional (heldBackPerRequirement in the config, off by default): a script, not an agent, picks one scenario of
  // each requirement that the builder never sees. It shows whether the builder built to the requirement or to the examples.
  const seed = Date.now() % 2147483647;
  const rand = rng(seed);
  const hiddenIds: string[] = [];
  if ((cfg.heldBackPerRequirement ?? 0) > 0)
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
    picked_by: hiddenIds.length ? "script (seeded random, one per requirement)" : "nothing held back (heldBackPerRequirement is 0)",
    seed,
    hidden: hiddenIds,
    visible: scenarios.filter((s) => !hiddenIds.includes(s.id)).map((s) => s.id),
    exact_text_checks_turned_into_judged: softened,
    written_before_any_code: new Date().toISOString(),
  });
  const kinds = (k: string) => scenarios.filter((s) => s.kind === k).length;
  log(`  ${scenarios.length} scenarios (${kinds("happy")} happy, ${kinds("edge")} edge, ${kinds("negative")} negative)${hiddenIds.length ? `; ${hiddenIds.length} hidden from the builder, one per requirement` : ""}`);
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
