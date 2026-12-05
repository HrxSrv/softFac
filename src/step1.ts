// Step 1: the owner's free text becomes requirements, and nothing is built until the owner confirms them.
import path from "node:path";
import { askData } from "./agent.ts";
import { ask } from "./io.ts";
import { cfg, exists, log, prompt, read, readYaml, toYaml, writeYaml } from "./util.ts";
import type { Run } from "./util.ts";

export type Requirement = {
  id: string;
  statement: string;
  origin: "human" | "assumed";
  source?: string;
  priority: "must" | "should";
  status: "draft" | "confirmed";
  clarifications?: string[];
};
export type Spec = { summary: string; confirmed: boolean; confirmed_by: string; stats: any; requirements: Requirement[] };

// One reviewer per kind of gap. Reviewers who each look for one kind of problem find more than reviewers sharing one checklist.
const LENSES = [
  { key: "inputs", focus: "inputs and data", detail: "What the user gives the app and in what form; which values are allowed; what data the app starts with; what it has to remember." },
  { key: "errors", focus: "error cases and edge cases", detail: "Missing, wrong or borderline input; exact boundaries (is the limit itself inside or outside?); steps done in the wrong order; what the app says when something is wrong." },
  { key: "limits", focus: "limits and scope", detail: "What is deliberately left out; sizes and counts; which variants of the situation are covered and which are not." },
  { key: "user", focus: "the user and the result", detail: "Who uses this and what they already know; which language they read; what exactly they should walk away with; the exact wording of the results that matter." },
];

function checkSpec(v: any, wantQuestions: boolean): string | null {
  if (typeof v.summary !== "string" || !v.summary.trim()) return "summary is missing";
  if (!Array.isArray(v.requirements) || v.requirements.length === 0) return "requirements must be a non-empty list";
  if (v.requirements.length > 10) return `there are ${v.requirements.length} requirements; merge or drop the least important to get to 10 or fewer`;
  const seen = new Set<string>();
  for (const r of v.requirements) {
    if (!/^R\d+$/.test(r?.id ?? "")) return `requirement id "${r?.id}" must look like R1, R2`;
    if (seen.has(r.id)) return `requirement id ${r.id} is used twice`;
    seen.add(r.id);
    if (typeof r.statement !== "string" || r.statement.trim().length < 15) return `${r.id}: the statement is missing`;
    if (r.origin !== "human" && r.origin !== "assumed") return `${r.id}: origin must be human or assumed`;
    if (r.priority !== "must" && r.priority !== "should") return `${r.id}: priority must be must or should`;
  }
  if (wantQuestions) {
    if (!Array.isArray(v.questions)) return "questions must be a list (it may be empty)";
    if (v.questions.length > cfg.maxQuestions) return `ask at most ${cfg.maxQuestions} questions`;
    for (const q of v.questions)
      if (typeof q?.text !== "string" || q.default === undefined) return "every question needs text and default";
  }
  return null;
}

function show(reqs: Requirement[]) {
  for (const r of reqs)
    log(`    ${r.id.padEnd(3)} [${r.priority.padEnd(6)}] ${r.origin === "human" ? "(yours)  " : "(assumed)"} ${r.statement}`);
}

/** Requirements that arrive already decided (a benchmark's task list). Step 1 is skipped and the record says why. */
export function importRequirements(run: Run, summary: string, given: { statement: string; source: string }[], by: string): Spec {
  const requirements: Requirement[] = given.map((r, i) => ({ id: `R${i + 1}`, statement: r.statement.trim(), origin: "human", source: r.source, priority: "must", status: "confirmed" }));
  const spec: Spec = {
    summary: summary.trim(),
    confirmed: true,
    confirmed_by: by,
    stats: { open_decisions_found: 0, questions_asked: 0, answered_in_own_words: 0, draft_requirements_assumed: 0, final_requirements: requirements.length, final_still_assumed: 0, changes_at_confirmation: 0, note: `step 1 skipped: requirements given by ${by}` },
    requirements,
  };
  writeYaml(run.req, spec);
  return spec;
}

export async function requirementsStep(run: Run): Promise<Spec> {
  if (exists(run.req) && readYaml(run.req).confirmed) {
    const spec = readYaml(run.req) as Spec;
    log(`\nTriage  Requirements\n  ${spec.requirements.length} requirements, already confirmed`);
    return spec;
  }
  log("\nTriage  Agents look for gaps and contradictions; you answer and confirm the requirements");
  const seed = read(run.seed);
  const base = { cwd: run.spec, transcripts: run.transcripts };

  // 1a. Specialist reviewers look for what the idea leaves undecided.
  const found = await Promise.all(
    LENSES.map(async (l) => {
      try {
        const { value } = await askData(
          { ...base, role: "gap", label: `gap-${l.key}`, prompt: prompt("gap-finder", { seed, focus: l.focus, detail: l.detail }) },
          (v) => (Array.isArray(v.gaps) ? null : "gaps must be a list"),
        );
        return value.gaps.map((g: any) => ({ lens: l.key, ...g }));
      } catch (e: any) {
        log(`  … gap-finder "${l.focus}" gave no usable answer (${e.message.slice(0, 80)}); continuing without it`);
        return [];
      }
    }),
  );
  const gaps = found.flat();
  writeYaml(path.join(run.spec, "gaps.yaml"), { gaps });
  log(`  ${LENSES.length} gap-finders found ${gaps.length} open decisions`);

  // 1b. Draft requirements, each marked as the owner's or as a guess.
  const draft = await askData(
    { ...base, role: "spec", label: "spec-draft", prompt: prompt("spec-writer", { seed, gaps: toYaml(gaps), max_questions: cfg.maxQuestions }) },
    (v) => checkSpec(v, true),
  );
  writeYaml(path.join(run.spec, "draft.yaml"), draft.value);
  const dr: Requirement[] = draft.value.requirements;
  const assumedInDraft = dr.filter((r) => r.origin === "assumed").length;
  log(`  Draft: ${dr.length} requirements, ${dr.length - assumedInDraft} from your words, ${assumedInDraft} assumed`);

  // 1c. The owner decides the questions that matter most. This step cannot be skipped by an agent.
  const questions: any[] = draft.value.questions;
  const answers: any[] = [];
  for (const [i, q] of questions.entries()) {
    const a = await ask(`\n  Question ${i + 1} of ${questions.length}: ${q.text}\n  (Enter accepts: ${q.default})`);
    answers.push({ id: q.id ?? `Q${i + 1}`, question: q.text, default: String(q.default), answer: a.text || "(accepted)", by: a.by });
  }
  writeYaml(run.answers, { answers });

  // 1d. Fold the answers in, then show everything for confirmation.
  let session = draft.res.sessionId;
  let current = draft.value;
  if (answers.length) {
    const upd = await askData(
      { ...base, role: "spec", label: "spec-answers", resume: session, prompt: prompt("spec-answers", { answers: toYaml(answers) }) },
      (v) => checkSpec(v, false),
    );
    current = upd.value;
    session = upd.res.sessionId;
  }
  let confirmedBy = "human";
  let changes = 0;
  for (;;) {
    log(`\n  ${current.summary.trim()}\n\n  Requirements to confirm:`);
    show(current.requirements);
    const a = await ask(`\n  Press Enter to confirm all ${current.requirements.length}, or type what to change.`);
    confirmedBy = a.by;
    if (!a.text) break;
    if (++changes > 5) throw new Error("Too many rounds of changes; edit spec/draft.yaml by hand and run resume.");
    answers.push({ id: `change-${changes}`, question: "Requested change at confirmation", default: "", answer: a.text, by: a.by });
    writeYaml(run.answers, { answers });
    const upd = await askData(
      { ...base, role: "spec", label: `spec-change-${changes}`, resume: session, prompt: `The owner read the requirements and asked for this change, in their exact words:\n\n<change>\n${a.text}\n</change>\n\nApply it. A requirement the owner changed becomes origin: human. Answer with the complete JSON (summary and requirements) and nothing else.` },
      (v) => checkSpec(v, false),
    );
    current = upd.value;
    session = upd.res.sessionId;
  }

  // Only this script marks a requirement confirmed; whatever status an agent wrote is ignored.
  const requirements: Requirement[] = current.requirements.map((r: any) => ({
    id: r.id,
    statement: String(r.statement).trim(),
    origin: r.origin,
    ...(r.source ? { source: String(r.source) } : {}),
    priority: r.priority,
    status: "confirmed",
  }));
  const spec: Spec = {
    summary: current.summary.trim(),
    confirmed: true,
    confirmed_by: confirmedBy,
    stats: {
      open_decisions_found: gaps.length,
      questions_asked: questions.length,
      answered_in_own_words: answers.filter((a) => a.answer !== "(accepted)" && a.by !== "auto").length,
      draft_requirements_assumed: assumedInDraft,
      final_requirements: requirements.length,
      final_still_assumed: requirements.filter((r) => r.origin === "assumed").length,
      changes_at_confirmation: changes,
    },
    requirements,
  };
  writeYaml(run.req, spec);
  log(`  All ${requirements.length} requirements confirmed${confirmedBy === "human" ? "" : ` (${confirmedBy}, not by a person)`}`);
  return spec;
}
