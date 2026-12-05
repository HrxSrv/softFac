// The app's tile illustration. An agent draws it as SVG in the host app's design language (template-widget/
// art-style.md) as the last step of building; this script checks the drawing is plain, safe SVG, renders it,
// and lets the agent look at the rendering once and correct it. No picture is better than a wrong one: if the
// drawing never passes the checks, the app ships without art and the host shows its own placeholder.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { runAgent } from "./agent.ts";
import { freePort, sh } from "./app.ts";
import { ROOT, cfg, exists, loadState, log, prompt, read, readYaml, write } from "./util.ts";
import type { Run } from "./util.ts";

const ALLOWED = new Set(["svg", "defs", "radialGradient", "stop", "g", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "title"]);
const MAX_BYTES = 16_000;

export const artPaths = (run: Run) => ({ dir: path.join(run.dir, "art"), svg: path.join(run.dir, "widget", "art.svg"), png: path.join(run.dir, "widget", "art.png") });

/** The SVG in an agent's answer, or null. */
function extractSvg(text: string): string | null {
  const m = /<svg[\s\S]*<\/svg>/i.exec(text);
  return m ? m[0].trim() : null;
}

/** Why this is not a drawing we can ship, or null when it is fine. */
export function checkSvg(svg: string): string | null {
  if (svg.length > MAX_BYTES) return `it is ${svg.length} characters; keep it under ${MAX_BYTES} by using fewer, simpler shapes`;
  if (!/^<svg[^>]*\sviewBox="0 0 320 200"/.test(svg)) return 'the svg element must have viewBox="0 0 320 200"';
  if (!/^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg)) return 'the svg element needs xmlns="http://www.w3.org/2000/svg"';
  if (/<!--|<!\[CDATA\[|<\?|<!DOCTYPE|<!ENTITY/i.test(svg)) return "no comments, CDATA, processing instructions or doctype";
  for (const m of svg.matchAll(/<\/?([A-Za-z][\w:-]*)/g)) if (!ALLOWED.has(m[1])) return `the element <${m[1]}> is not allowed; use only ${[...ALLOWED].join(", ")}`;
  if (/\son\w+\s*=/i.test(svg)) return "no event attributes";
  if (/\s(?:xlink:)?href\s*=|\sstyle\s*=|\sclass\s*=/i.test(svg)) return "no href, style or class attributes; put colours in fill and stroke attributes";
  for (const m of svg.matchAll(/url\(([^)]*)\)/g)) if (!/^\s*#[\w-]+\s*$/.test(m[1])) return "url(...) may only point at a gradient in this file, like url(#glow)";
  if (/javascript:|data:|https?:\/\/(?!www\.w3\.org\/2000\/svg")/i.test(svg)) return "no outside addresses or data: values";
  const shapes = (svg.match(/<(rect|circle|ellipse|line|polyline|polygon|path)\b/g) ?? []).length;
  if (shapes < 6) return "it has almost no shapes; draw the subject";
  if (shapes > 70) return `it has ${shapes} shapes; simplify to about 40`;
  return null;
}

/** Render an SVG to a PNG with the factory's browser, at twice the canvas size. */
async function render(svg: string, png: string, port: number, session: string): Promise<boolean> {
  freePort(port);
  const page = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}svg{display:block;width:640px;height:400px}</style></head><body>${svg}</body></html>`;
  const server = http.createServer((_q, r) => r.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", () => ok()));
  const dir = path.dirname(png);
  write(path.join(dir, ".playwright", "cli.config.json"), JSON.stringify({ browser: { contextOptions: { viewport: { width: 640, height: 400 } } } }));
  const pw = (args: string[]) => sh(path.join(ROOT, "bin", "pw"), args, dir, { env: { SOFTFAC_ROOT: ROOT, PW_SESSION: session }, timeoutMs: 60_000 });
  try {
    await pw(["open", `http://127.0.0.1:${port}/`]);
    await pw(["screenshot", `--filename=${png}`]);
    await pw(["close"]);
  } finally {
    server.close();
    server.closeAllConnections?.();
    fs.rmSync(path.join(dir, ".playwright"), { recursive: true, force: true });
    fs.rmSync(path.join(dir, ".playwright-cli"), { recursive: true, force: true });
  }
  return exists(png);
}

/** Draw the tile illustration for a finished widget. Returns the path of the SVG, or null when there is none. */
export async function illustrate(run: Run, opts: { redo?: boolean } = {}): Promise<string | null> {
  const p = artPaths(run);
  const state = loadState(run);
  if (!state.done || !exists(path.join(run.dir, "widget", "widget.html"))) return null;
  if (exists(p.svg) && !opts.redo) return p.svg;
  const style = path.join(ROOT, "template-widget", "art-style.md");
  if (!exists(style)) return null;
  log("\n  Drawing the app's illustration in the host's design language");
  const spec = readYaml(run.req);
  const seed = read(run.seed);
  const heading = /^#\s+(.+)$/m.exec(seed)?.[1].trim();
  const name = state.intake?.name ?? heading ?? run.id;
  const base = { role: "illustrator", cwd: p.dir, transcripts: run.transcripts };
  fs.rmSync(p.dir, { recursive: true, force: true });
  fs.mkdirSync(p.dir, { recursive: true });

  // 1. Draw. An answer that is not plain, safe SVG goes back with the reason, twice at most.
  let res = await runAgent({
    ...base,
    label: "illustrator",
    prompt: prompt("illustrator", { name, description: state.intake?.description ?? spec.summary ?? "", requirements: (spec.requirements ?? []).map((r: any) => `- ${r.statement}`).join("\n"), art_style: read(style).trim() }),
  });
  let svg: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const got = res.ok ? extractSvg(res.text) : null;
    const problem = got ? checkSvg(got) : "no <svg>…</svg> was found in the answer";
    if (got && !problem) {
      svg = got;
      break;
    }
    if (attempt === 2 || !res.sessionId) break;
    res = await runAgent({ ...base, label: `illustrator-fix${attempt + 1}`, resume: res.sessionId, prompt: `That drawing cannot be used: ${problem}. Answer with the complete corrected SVG and nothing else, in one fenced svg block.` });
  }
  if (!svg) {
    log("  … no usable illustration came back; the app ships without one");
    return null;
  }

  // 2. Look. The agent sees its drawing rendered and may correct it once.
  const port = cfg.ports.test;
  const session = `a-${run.id}`.replace(/[^A-Za-z0-9-]/g, "-");
  const look = path.join(p.dir, "art.png");
  if (await render(svg, look, port, session)) {
    const again = await runAgent({
      ...base,
      label: "illustrator-look",
      resume: res.sessionId,
      tools: "Read",
      allowed: ["Read"],
      prompt: `Your drawing has been rendered to art.png in your folder. Read that file and look at it as the app's owner would, small, on a tile beside others. Check it against the design language: does it say what "${name}" does at a glance, is anything cramped, clipped, off-centre or outside the palette, does the gold foil read as foil on the card's corner and stay an accent, is there anything that reads as text? If it is right, answer with the single word OK. If not, answer with the complete corrected SVG in one fenced svg block.`,
    });
    const better = again.ok ? extractSvg(again.text) : null;
    if (better && !checkSvg(better)) {
      svg = better;
      log("  The illustrator looked at the rendering and corrected the drawing");
    }
  }
  write(p.svg, svg + "\n");
  await render(svg, p.png, port, session);
  log(`  Illustration written to ${path.relative(process.cwd(), p.svg)}`);
  return p.svg;
}
