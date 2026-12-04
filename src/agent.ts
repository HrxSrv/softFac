// Starts one agent: a headless Claude Code session with one job, a fixed folder and a fixed tool list.
// The factory script decides what each agent may touch; agents never start each other.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, cfg, extractData, log, modelFor } from "./util.ts";

export type AgentOpts = {
  role: string; // picks the model and the time limit
  label: string; // transcript file name
  prompt: string;
  cwd: string; // the only folder the agent's file tools can reach
  transcripts: string;
  tools?: string; // e.g. "Bash,Read,Edit,Write,Glob,Grep"; empty = no tools
  allowed?: string[]; // permission rules; anything else is refused, nobody is asked
  resume?: string; // continue an earlier session
  env?: Record<string, string>;
};
export type AgentResult = {
  ok: boolean;
  text: string;
  sessionId: string;
  costUsd: number;
  durationMs: number;
  turns: number;
  transcript: string;
  denials: { tool: string; input: string }[];
  error?: string;
};

export const ledger: { role: string; label: string; costUsd: number; durationMs: number; turns: number }[] = [];

function once(o: AgentOpts): Promise<AgentResult> {
  return new Promise((resolve) => {
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", modelFor(o.role)];
    // No user settings, plugins, memory or MCP servers: every agent starts from the same clean state.
    args.push("--safe-mode", "--restricted", "--strict-mcp-config", "--no-chrome", "--disable-slash-commands");
    args.push("--permission-mode", "dontAsk", "--permission-prompts", "none");
    if (o.resume) args.push("--resume", o.resume);
    args.push("--tools", o.tools ?? "");
    if (o.allowed?.length) args.push("--allowedTools", ...o.allowed);

    fs.mkdirSync(o.transcripts, { recursive: true });
    fs.mkdirSync(o.cwd, { recursive: true });
    const transcript = path.join(o.transcripts, `${o.label}.jsonl`);
    const out = fs.createWriteStream(transcript);
    const child = spawn("claude", args, {
      cwd: o.cwd,
      env: { ...process.env, SOFTFAC_ROOT: ROOT, PATH: `${path.join(ROOT, "bin")}:${process.env.PATH}`, ...o.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    let err = "";
    let result: any = null;
    const take = (line: string) => {
      if (!line.includes('"type":"result"')) return;
      try {
        result = JSON.parse(line);
      } catch {}
    };
    child.stdout.on("data", (d) => {
      out.write(d);
      buf += d;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        take(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr.on("data", (d) => (err += d));
    const minutes = cfg.timeoutMinutes[o.role] ?? cfg.timeoutMinutes.writer;
    const timer = setTimeout(() => {
      err += `\n[factory] stopped after ${minutes} minutes`;
      child.kill("SIGKILL");
    }, minutes * 60_000);
    child.on("close", () => {
      clearTimeout(timer);
      take(buf);
      out.end();
      const r: AgentResult = {
        ok: !!result && !result.is_error,
        text: result?.result ?? "",
        sessionId: result?.session_id ?? "",
        costUsd: result?.total_cost_usd ?? 0,
        durationMs: result?.duration_ms ?? 0,
        turns: result?.num_turns ?? 0,
        transcript,
        denials: (result?.permission_denials ?? []).map((d: any) => ({
          tool: d.tool_name,
          input: JSON.stringify(d.tool_input ?? {}).slice(0, 300),
        })),
        error: result ? (result.is_error ? String(result.result ?? result.subtype) : undefined) : err.trim().slice(-500) || "no result",
      };
      ledger.push({ role: o.role, label: o.label, costUsd: r.costUsd, durationMs: r.durationMs, turns: r.turns });
      resolve(r);
    });
    child.stdin.end(o.prompt);
  });
}

export async function runAgent(o: AgentOpts): Promise<AgentResult> {
  let r = await once(o);
  if (!r.ok && !r.sessionId) {
    // The session never started (overload, network). Wait and try once more.
    log(`  … ${o.label}: could not start (${(r.error ?? "").split("\n").pop()}); retrying in 20s`);
    await new Promise((s) => setTimeout(s, 20_000));
    r = await once({ ...o, label: `${o.label}-retry` });
  }
  return r;
}

/** Ask an agent for structured data and check it with plain code. A rejected answer goes back to the same session, twice at most. */
export async function askData(o: AgentOpts, validate: (v: any) => string | null): Promise<{ value: any; res: AgentResult }> {
  let res = await runAgent(o);
  for (let attempt = 1; ; attempt++) {
    let value: any;
    let problem: string | null = null;
    if (!res.ok) problem = `agent failed: ${res.error}`;
    else {
      try {
        value = extractData(res.text);
        problem = value && typeof value === "object" ? validate(value) : "the answer is not a JSON object";
      } catch (e: any) {
        problem = `the JSON could not be parsed: ${e.message}`;
      }
    }
    if (!problem) return { value, res };
    if (attempt > 2 || !res.sessionId) throw new Error(`${o.label}: ${problem}`);
    log(`  … ${o.label}: answer rejected (${problem.slice(0, 160)}); asking for a correction`);
    res = await runAgent({
      ...o,
      label: `${o.label}-fix${attempt}`,
      resume: res.sessionId,
      prompt: `The factory's checker rejected your answer: ${problem}\nOutput the complete corrected JSON only, in one fenced json block.`,
    });
  }
}
