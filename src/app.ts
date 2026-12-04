// Installs, builds and serves a product. Plain commands only; every product starts the same way.
import { execFileSync, spawn } from "node:child_process";

export function sh(cmd: string, args: string[], cwd: string, opts: { timeoutMs?: number; env?: Record<string, string> } = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { cwd, env: { ...process.env, ...opts.env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => c.kill("SIGKILL"), opts.timeoutMs ?? 300_000);
    c.on("close", (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, out });
    });
    c.on("error", (e) => {
      clearTimeout(t);
      resolve({ code: 1, out: out + String(e) });
    });
  });
}

/** Stop whatever is still listening on a port (a dev server an agent left running, or an earlier run). */
export function freePort(port: number) {
  try {
    // Only what is listening on the port. Without -sTCP:LISTEN this would also match a browser that has the app open.
    const pids = execFileSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
    for (const pid of pids) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {}
    }
  } catch {}
}

export async function installDeps(dir: string) {
  let r = await sh("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], dir, { timeoutMs: 600_000 });
  if (r.code !== 0) r = await sh("npm", ["install", "--no-audit", "--no-fund"], dir, { timeoutMs: 600_000 });
  return r;
}

export const buildApp = (dir: string) => sh("npm", ["run", "build"], dir, { timeoutMs: 300_000 });

export async function serve(dir: string, port: number): Promise<{ ok: boolean; url: string; stop: () => void; out: string }> {
  freePort(port);
  const c = spawn("npm", ["run", "preview", "--", "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  c.stdout.on("data", (d) => (out += d));
  c.stderr.on("data", (d) => (out += d));
  const url = `http://127.0.0.1:${port}`;
  const stop = () => {
    try {
      process.kill(-c.pid!, "SIGKILL");
    } catch {}
    freePort(port);
  };
  for (let i = 0; i < 60; i++) {
    await new Promise((s) => setTimeout(s, 500));
    try {
      if ((await fetch(url)).ok) return { ok: true, url, stop, out };
    } catch {}
  }
  stop();
  return { ok: false, url, stop, out };
}
