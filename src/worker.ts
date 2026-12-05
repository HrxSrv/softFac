// The worker: builds for a host app (loompa). It asks the host for the next approved idea, runs it through the
// factory as a widget, reports each stage as it happens, and hands back the tested widget. The host never has to
// reach this machine: the worker makes every call. The contract is in docs/loompa.md.
import fs from "node:fs";
import path from "node:path";
import { collect } from "./dashboard.ts";
import { pipeline } from "./pipeline.ts";
import { exists, loadState, log, read, readJson, runPaths, saveState, write } from "./util.ts";

type Job = { id: string | number; name: string; blurb?: string; prd: string; evidence?: { id: string | number; url: string }[] };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The six stages of the work item, as the host's Factory panel shows them. */
function statusOf(id: string) {
  const d: any = collect(id);
  const item = d.workItems[0];
  const now = item.stages.find((s: any) => s.state === "running" || s.state === "stopped") ?? [...item.stages].reverse().find((s: any) => s.state === "done");
  const judged = d.checks.filter((c: any) => ["pass", "fail", "invalid"].includes(c.verdict));
  return {
    stage: now?.name ?? "Intake",
    state: now?.state ?? "waiting",
    detail: now?.detail ?? "",
    stages: item.stages.map((s: any) => ({ name: s.name, state: s.state, detail: s.detail })),
    checks: d.checks.length ? { total: d.checks.length, passed: judged.filter((c: any) => c.verdict === "pass").length, failed: judged.filter((c: any) => c.verdict === "fail").length } : null,
    agents: d.agents.active.map((a: any) => a.who),
  };
}

export async function runWorker(opt: { url: string; token?: string; once?: boolean; pollSeconds?: number }) {
  const base = opt.url.replace(/\/+$/, "");
  const headers: Record<string, string> = { "content-type": "application/json", ...(opt.token ? { authorization: `Bearer ${opt.token}` } : {}) };
  const post = async (p: string, body: unknown) => {
    try {
      const r = await fetch(base + p, { method: "POST", headers, body: JSON.stringify(body) });
      if (!r.ok) log(`  (the host answered ${r.status} to ${p})`);
      return r.ok;
    } catch (e: any) {
      log(`  (could not reach the host for ${p}: ${e.message})`);
      return false;
    }
  };
  log(`Factory worker: asking ${base} for approved ideas. Stop with Ctrl-C.`);

  for (;;) {
    let job: Job | null = null;
    try {
      const r = await fetch(`${base}/api/factory/next`, { headers });
      if (r.status === 200) job = ((await r.json()) as any).job ?? null;
      else if (r.status !== 204) log(`  (the host answered ${r.status} to /api/factory/next)`);
    } catch (e: any) {
      log(`  (could not reach the host: ${e.message})`);
    }
    if (!job) {
      if (opt.once) return;
      await sleep((opt.pollSeconds ?? 5) * 1000);
      continue;
    }

    // Intake: the approved idea becomes a work item. Its PRD is kept word for word.
    const id = `loompa-${String(job.id).replace(/[^A-Za-z0-9-]/g, "-")}`;
    const run = runPaths(id);
    const jobPath = `/api/factory/jobs/${encodeURIComponent(String(job.id))}`;
    log(`\nIntake  Work item ${id}: ${job.name}`);
    if (!exists(run.seed)) {
      write(run.seed, `# ${job.name}\n\n${job.blurb ?? ""}\n\n${job.prd}`.trim() + "\n");
      saveState(run, { ...loadState(run), stack: "vite", widget: true, stage: "intake", intake: { from: "loompa", at: new Date().toISOString(), name: job.name, description: job.blurb ?? "", source: `loompa job ${job.id}` } });
      // Screenshots the idea came from, for the record. (Agents do not read them yet: the PRD is the spec.)
      for (const e of job.evidence ?? []) {
        try {
          const r = await fetch(e.url.startsWith("http") ? e.url : base + e.url, { headers: opt.token ? { authorization: `Bearer ${opt.token}` } : {} });
          if (r.ok) {
            const ext = (r.headers.get("content-type") ?? "").includes("png") ? "png" : "jpg";
            const file = path.join(run.dir, "intake", `capture-${String(e.id).replace(/[^A-Za-z0-9-]/g, "")}.${ext}`);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
          }
        } catch {}
      }
    }

    // Report every change of stage while the factory works.
    let last = "";
    let stop = false;
    const reporter = (async () => {
      while (!stop) {
        try {
          const s = statusOf(id);
          const key = JSON.stringify(s);
          if (key !== last) {
            last = key;
            await post(`${jobPath}/status`, { ...s, updated_at: new Date().toISOString() });
          }
        } catch {}
        await sleep(3000);
      }
    })();

    let error = "";
    try {
      // Nobody sits at this terminal, so proposals are accepted automatically and the ship gate is strict:
      // a build with a failing check or an open blocking finding is held, not published.
      await pipeline(id, { yes: true });
    } catch (e: any) {
      error = e.message ?? String(e);
      log(`  The factory stopped on ${id}: ${error}`);
    }
    stop = true;
    await reporter;

    // Done, or an honest failure.
    const state = loadState(run);
    const dir = path.join(run.dir, "widget");
    const evidence = exists(path.join(run.dir, "evidence.html")) ? read(path.join(run.dir, "evidence.html")) : null;
    let status: any = null;
    try {
      status = statusOf(id);
    } catch {}
    if (state.done && exists(path.join(dir, "manifest.json"))) {
      const preview = path.join(dir, "preview.png");
      const ok = await post(`${jobPath}/result`, {
        ok: true,
        manifest: readJson(path.join(dir, "manifest.json")),
        widget_html: read(path.join(dir, "widget.html")),
        preview_png_base64: exists(preview) ? fs.readFileSync(preview).toString("base64") : null,
        art_svg: exists(path.join(dir, "art.svg")) ? read(path.join(dir, "art.svg")) : null,
        stages: status?.stages ?? null,
      });
      log(ok ? `  Handed the widget for "${job.name}" back to the host.` : `  The host did not accept the widget for "${job.name}". It is in ${path.relative(process.cwd(), dir)}.`);
    } else {
      const reason = error || (state.stage === "held" ? `held at review: ${state.held}` : "the factory did not finish");
      await post(`${jobPath}/result`, { ok: false, reason, stages: status?.stages ?? null });
      log(`  Told the host that "${job.name}" was not published: ${reason}`);
    }
    // The evidence page goes on its own: it holds every check's screenshot, so it is a few megabytes,
    // and a host that cannot take it should still get the widget.
    if (evidence) {
      try {
        const r = await fetch(`${base}${jobPath}/evidence`, { method: "POST", headers: { ...headers, "content-type": "text/html; charset=utf-8" }, body: evidence });
        if (!r.ok) log(`  (the host answered ${r.status} to the evidence page, ${Math.round(evidence.length / 1e6)} MB)`);
      } catch (e: any) {
        log(`  (could not send the evidence page: ${e.message})`);
      }
    }
    if (opt.once) return;
  }
}
