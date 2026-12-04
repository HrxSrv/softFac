// Starts one agent: a headless coding-agent session with one job, a fixed folder and a fixed list of things it may do.
// The factory script decides what each agent may touch; agents never start each other.
//
// Which tool runs an agent is a setting per step ("models" in factory.config.json, e.g. "step3_build_and_fix"):
//   "claude-opus-5-5"            Claude Code (the default when no tool is named)
//   "claude:claude-sonnet-5-5"   Claude Code, named explicitly
//   "agy:gemini-4-neon-high"     Antigravity CLI
// A new tool needs one entry in RUNNERS below: how to start it, and how to read its event stream.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, cfg, extractData, log, modelFor, roleKey } from "./util.ts";

export type AgentOpts = {
  role: string; // picks the tool, the model and the time limit
  label: string; // transcript file name
  prompt: string;
  cwd: string; // the only folder the agent's file tools can reach
  transcripts: string;
  tools?: string; // e.g. "Bash,Read,Edit,Write,Glob,Grep"; empty = no tools
  allowed?: string[]; // what the agent may do; anything else is refused, nobody is asked
  resume?: string; // continue an earlier session
  env?: Record<string, string>;
};
export type Call = { tool: string; input: string };
export type AgentResult = {
  ok: boolean;
  text: string;
  sessionId: string;
  costUsd: number; // 0 when the tool does not report cost
  tokens: number;
  durationMs: number;
  turns: number;
  transcript: string;
  calls: Call[]; // every tool call the agent made, for the access check
  denials: { tool: string; input: string }[];
  runner: string;
  model: string;
  error?: string;
};

export const ledger: { role: string; label: string; runner: string; model: string; costUsd: number; costKnown: boolean; tokens: number; durationMs: number; turns: number }[] = [];

/** "agy:gemini-4-neon-high" -> { runner: "agy", model: "gemini-4-neon-high" }; a bare model name means Claude Code. */
export function agentFor(role: string): { runner: string; model: string } {
  const value = modelFor(role);
  const i = value.indexOf(":");
  if (i > 0 && RUNNERS[value.slice(0, i)]) return { runner: value.slice(0, i), model: value.slice(i + 1) };
  return { runner: "claude", model: value };
}

type Parsed = { ok: boolean; text: string; sessionId: string; costUsd: number; tokens: number; durationMs: number; turns: number; calls: Call[]; denials: { tool: string; input: string }[]; error?: string };
type Runner = {
  command: string;
  reportsCost: boolean;
  args(o: AgentOpts, model: string, minutes: number): { args: string[]; stdin?: string };
  parse(events: any[], stderr: string): Parsed;
};

const RUNNERS: Record<string, Runner> = {
  // Claude Code, headless. --restricted confines the file tools to the folder; dontAsk refuses anything not allowed.
  claude: {
    command: "claude",
    reportsCost: true,
    args(o, model) {
      const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model];
      // No user settings, plugins, memory or MCP servers: every agent starts from the same clean state.
      args.push("--safe-mode", "--restricted", "--strict-mcp-config", "--no-chrome", "--disable-slash-commands");
      args.push("--permission-mode", "dontAsk", "--permission-prompts", "none");
      if (o.resume) args.push("--resume", o.resume);
      args.push("--tools", o.tools ?? "");
      if (o.allowed?.length) args.push("--allowedTools", ...o.allowed);
      return { args, stdin: o.prompt };
    },
    parse(events, stderr) {
      const result = [...events].reverse().find((e) => e.type === "result");
      const calls: Call[] = [];
      for (const e of events)
        if (e.type === "assistant")
          for (const b of e.message?.content ?? []) if (b.type === "tool_use") calls.push({ tool: b.name, input: JSON.stringify(b.input ?? {}) });
      const u = result?.usage ?? {};
      return {
        ok: !!result && !result.is_error,
        text: result?.result ?? "",
        sessionId: result?.session_id ?? "",
        costUsd: result?.total_cost_usd ?? 0,
        tokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0),
        durationMs: result?.duration_ms ?? 0,
        turns: result?.num_turns ?? 0,
        calls,
        denials: (result?.permission_denials ?? []).map((d: any) => ({ tool: d.tool_name, input: JSON.stringify(d.tool_input ?? {}).slice(0, 300) })),
        error: result ? (result.is_error ? String(result.result ?? result.subtype) : undefined) : stderr.trim().slice(-500) || "no result",
      };
    },
  },

  // Antigravity CLI, headless. With no agent mode and "request-review", a command runs only if a rule allows it,
  // files outside the folder cannot be read, and anything else is refused because nobody is there to approve it.
  agy: {
    command: "agy",
    reportsCost: false,
    args(o, model, minutes) {
      const cwd = fs.realpathSync(o.cwd);
      const allow: string[] = [];
      let edits = false;
      for (const a of o.allowed ?? []) {
        const m = /^Bash\((.+?) \*\)$/.exec(a);
        if (a === "Bash") allow.push("command(*)");
        else if (m) allow.push(`command(${m[1]})`);
        else if (a === "Edit" || a === "Write") edits = true;
      }
      if (edits) allow.push(`write_file(${cwd})`);
      const settings = { agentMode: edits ? "accept-edits" : "", toolPermission: "request-review", enableTerminalSandbox: false, permissions: { allow } };
      const args = ["--output-format", "stream-json", "--model", model, "--print-timeout", `${minutes * 60}s`, "--disable-slash-commands", "--settings", JSON.stringify(settings)];
      if (o.resume) args.push("--conversation", o.resume);
      args.push("-p", o.prompt);
      return { args };
    },
    parse(events, stderr) {
      const result = [...events].reverse().find((e) => e.event === "result")?.result;
      const init = events.find((e) => e.event === "init");
      const calls: Call[] = [];
      for (const e of events) {
        const s = e.step_update;
        if (e.event === "step_update" && s?.step_type === "tool" && s.state === "DONE" && s.tool_info)
          // Normalised so the access check reads the same for every tool: a shell command is always under "command".
          calls.push({ tool: s.tool_info.name, input: JSON.stringify(s.tool_info.name === "run_command" ? { command: s.tool_info.parameters?.CommandLine } : (s.tool_info.parameters ?? {})) });
      }
      const u = result?.usage ?? {};
      return {
        ok: result?.status === "SUCCESS",
        text: result?.response ?? "",
        sessionId: result?.conversation_id || init?.conversation_id || "",
        costUsd: 0,
        tokens: u.total_tokens ?? 0,
        durationMs: Math.round((result?.duration_seconds ?? 0) * 1000),
        turns: result?.num_turns ?? 0,
        calls,
        denials: (result?.denied_actions ?? []).map((d: any) => ({ tool: d.display_name ?? d.action, input: d.action ?? "" })),
        error: result ? (result.status === "SUCCESS" ? undefined : String(result.error ?? result.status)) : stderr.trim().slice(-500) || "no result",
      };
    },
  },
};

function once(o: AgentOpts): Promise<AgentResult> {
  return new Promise((resolve) => {
    const { runner: name, model } = agentFor(o.role);
    const runner = RUNNERS[name];
    const minutes = cfg.timeoutMinutes[roleKey(o.role)] ?? cfg.timeoutMinutes.default ?? 10;
    fs.mkdirSync(o.transcripts, { recursive: true });
    fs.mkdirSync(o.cwd, { recursive: true });
    const transcript = path.join(o.transcripts, `${o.label}.jsonl`);
    const out = fs.createWriteStream(transcript);
    const { args, stdin } = runner.args(o, model, minutes);
    const child = spawn(runner.command, args, {
      cwd: o.cwd,
      env: { ...process.env, SOFTFAC_ROOT: ROOT, PATH: `${path.join(ROOT, "bin")}:${process.env.PATH}`, ...o.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buf = "";
    let err = "";
    const events: any[] = [];
    const take = (line: string) => {
      if (!line.trim()) return;
      try {
        events.push(JSON.parse(line));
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
    child.on("error", (e) => (err += `\n[factory] could not start "${runner.command}": ${e.message}`));
    const timer = setTimeout(() => {
      err += `\n[factory] stopped after ${minutes} minutes`;
      child.kill("SIGKILL");
    }, (minutes + 1) * 60_000);
    child.on("close", () => {
      clearTimeout(timer);
      take(buf);
      out.end();
      const p = runner.parse(events, err);
      ledger.push({ role: o.role, label: o.label, runner: name, model, costUsd: p.costUsd, costKnown: runner.reportsCost, tokens: p.tokens, durationMs: p.durationMs, turns: p.turns });
      resolve({ ...p, transcript, runner: name, model });
    });
    child.stdin.end(stdin ?? "");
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
  // Some tools end the turn when an action is refused. Tell the agent once or twice to carry on without it.
  for (let n = 1; n <= 2 && r.ok && r.sessionId && r.denials.length && r.runner !== "claude"; n++) {
    const more = await once({ ...o, label: `${o.label}-cont${n}`, resume: r.sessionId, prompt: `The factory refused that action (${r.denials.map((d) => d.tool).join(", ")}); it is not available to you here. Do not try it again. Carry on without it and finish the task.` });
    r = { ...more, calls: [...r.calls, ...more.calls], costUsd: r.costUsd + more.costUsd, tokens: r.tokens + more.tokens, durationMs: r.durationMs + more.durationMs, turns: r.turns + more.turns, sessionId: more.sessionId || r.sessionId };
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
