// Shared helpers: paths, config, files, YAML. No AI in this file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "factory.config.json"), "utf8"));
// One-off override without editing the config, e.g. SOFTFAC_MODELS='{"building_build_and_fix":"claude-haiku-5-5"}'
if (process.env.SOFTFAC_MODELS) Object.assign(cfg.models, JSON.parse(process.env.SOFTFAC_MODELS));
// Two runs on one machine need different ports: SOFTFAC_PORT_OFFSET=100 shifts every port by 100.
for (const k of Object.keys(cfg.ports)) cfg.ports[k] += Number(process.env.SOFTFAC_PORT_OFFSET ?? 0);

// The kind of app a run builds: "vite" (React + TypeScript, the default) or "static" (plain HTML, JS and CSS files).
export type Stack = "vite" | "static";
let stack: Stack = "vite";
export const setStack = (s: Stack) => (stack = s);
export const getStack = () => stack;
export const templateDir = () => path.join(ROOT, stack === "static" ? "template-static" : "template");
// Widget output: the app ships as one self-contained file for a sandboxed iframe in a host app (see src/widget.ts).
let widget = false;
export const setWidget = (w: boolean) => (widget = w);
export const isWidget = () => widget;

// Each agent role is named in the config by the step it works in. The short names on the left are used in the code;
// they are also accepted in the config and in SOFTFAC_MODELS.
export const ROLE_KEYS: Record<string, string> = {
  gap: "triage_find_gaps", // the four reviewers that find what the request leaves undecided
  spec: "triage_write_requirements", // drafts the requirements and the questions for the owner
  scenario: "planning_write_checks", // writes the checks before any code exists
  planner: "planning_write_plan", // proposes the screens and the exact rules for the owner to approve
  builder: "building_build_and_fix", // builds the app and fixes failures; also the solo builder in `baseline`
  tester: "building_test_in_browser", // runs one check in a browser and judges it
  reviewer: "review_read_code", // reads the finished code for security and logic faults, in its own session
  illustrator: "building_draw_art", // draws a widget's tile illustration in the host's design language, last of all
  saboteur: "extra_plant_bugs", // plants bugs for `plant`, the tester check
};
// Names used before the stages were renamed after Mastra's (intake, triage, planning, building, review, done).
const OLD_KEYS: Record<string, string> = { step1_find_gaps: "gap", step1_write_requirements: "spec", step2_write_scenarios: "scenario", step3_build_and_fix: "builder", step3_test_in_browser: "tester" };
for (const table of [cfg.models, cfg.timeoutMinutes])
  for (const [old, role] of Object.entries(OLD_KEYS)) if (table[old] != null && table[ROLE_KEYS[role]] == null) table[ROLE_KEYS[role]] = table[old];
export const roleKey = (role: string) => ROLE_KEYS[role] ?? role;
export const modelFor = (role: string): string => cfg.models[roleKey(role)] ?? cfg.models[role] ?? cfg.models.default;
export const exists = (p: string) => fs.existsSync(p);
export const read = (p: string) => fs.readFileSync(p, "utf8");
export function write(p: string, s: string) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, s);
}
export const readYaml = (p: string) => YAML.parse(read(p));
export const toYaml = (o: unknown) => YAML.stringify(o, { lineWidth: 0 });
export const writeYaml = (p: string, o: unknown) => write(p, toYaml(o));
export const readJson = (p: string) => JSON.parse(read(p));
export const writeJson = (p: string, o: unknown) => write(p, JSON.stringify(o, null, 2));
export const log = (msg = "") => console.log(msg);

const WIDGET_LIMITED = new Set(["gap-finder", "spec-writer", "spec-answers", "scenario-writer", "ticket-analyst", "ticket-answers", "scenario-ticket"]);
/** Fill a prompt template from prompts/<name>.md. `{{stack_rules}}` and `{{pw_help}}` are shared blocks. */
export function prompt(name: string, vars: Record<string, string | number> = {}): string {
  let t = read(path.join(ROOT, "prompts", `${name}.md`));
  const all: Record<string, string | number> = {
    stack_rules: read(path.join(ROOT, "prompts", stack === "static" ? "_stack-rules-static.md" : "_stack-rules.md")) + (widget ? read(path.join(ROOT, "prompts", cfg.widget?.lockdown === false ? "_stack-rules-widget-open.md" : "_stack-rules-widget.md")) : ""),
    widget_width: cfg.widget?.size?.width ?? 400,
    widget_height: cfg.widget?.size?.height ?? 640,
    pw_help: read(path.join(ROOT, "prompts", "_pw-help.md")),
    ...vars,
  };
  // The agents that decide what to build must know what a widget cannot do, or they promise it (saved data, lookups).
  if (widget && WIDGET_LIMITED.has(name)) {
    const limits = read(path.join(ROOT, "prompts", cfg.widget?.lockdown === false ? "_limits-widget-open.md" : "_limits-widget.md")).trim();
    t = /\nAnswer with /.test(t) ? t.replace(/\nAnswer with /, `\n${limits}\n\nAnswer with `) : `${t}\n\n${limits}\n`;
  }
  for (let pass = 0; pass < 2; pass++)
    for (const [k, v] of Object.entries(all)) t = t.replaceAll(`{{${k}}}`, String(v));
  return t;
}

/** Agents answer with one fenced json block; take the last one. Files on disk are YAML, for people to read. */
export function extractData(text: string): any {
  const blocks = [...text.matchAll(/```(?:json|yaml|yml)?[ \t]*\n([\s\S]*?)```/g)];
  const body = (blocks.length ? blocks[blocks.length - 1][1] : text).trim();
  const i = body.indexOf("{");
  const j = body.lastIndexOf("}");
  if (i >= 0 && j > i) return JSON.parse(body.slice(i, j + 1));
  return YAML.parse(body);
}

const SKIP = new Set(["node_modules", "dist", ".playwright-cli", ".git", ".DS_Store"]);
export function copyDir(src: string, dst: string) {
  fs.cpSync(src, dst, { recursive: true, filter: (s) => !SKIP.has(path.basename(s)) });
}

/** Text comparison used by every script-decided check: case, spacing and curly quotes do not matter. */
export const norm = (s: string) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[\s ]+/g, " ")
    .trim();

export type Run = ReturnType<typeof runPaths>;
export function runPaths(id: string) {
  const dir = path.join(ROOT, "runs", id);
  const j = (...p: string[]) => path.join(dir, ...p);
  return {
    id,
    dir,
    state: j("run.json"),
    seed: j("seed.txt"),
    spec: j("spec"),
    answers: j("spec", "answers.yaml"),
    req: j("spec", "requirements.yaml"),
    scenarios: j("scenarios"),
    // Hidden scenarios live outside the repo while the builder is working, and are copied in at the end.
    hiddenVault: path.join(os.homedir(), ".softfac", "hidden", id),
    workspace: j("workspace"),
    rounds: j("rounds"),
    transcripts: j("transcripts"),
    final: j("final"), // the version in use now
    versions: j("versions"), // every shipped version: v1 is the first build, each shipped ticket adds one
    tickets: j("tickets"), // change requests and bug reports on the built product
    baseline: j("baseline"),
    plant: j("plant"),
    report: j("report.md"),
  };
}

export function loadState(run: Run): any {
  return exists(run.state) ? readJson(run.state) : { id: run.id, created: new Date().toISOString(), spend: [] };
}
export function saveState(run: Run, state: any) {
  writeJson(run.state, state);
}

/** Run up to `limit` jobs at once. */
export async function pool<T, R>(items: T[], limit: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await job(items[i]);
      }
    }),
  );
  return out;
}

/** Small seeded random generator so the hidden pick can be reproduced from the recorded seed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
