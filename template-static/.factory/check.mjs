// The "build" for a plain static app: there is nothing to compile, so check what can be checked without a browser.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const problems = [];
if (!fs.existsSync("index.html")) problems.push("index.html is missing from the top folder");
const html = fs.readdirSync(".").filter((f) => f.endsWith(".html"));
if (html.length > 1) problems.push(`there must be exactly one .html file in the top folder, found: ${html.join(", ")}`);
if (fs.existsSync("index.html") && /<script[^>]*type=["']module["']/i.test(fs.readFileSync("index.html", "utf8")))
  problems.push('index.html uses <script type="module">, which does not load when the file is opened from disk');
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name.startsWith(".") || e.name === "node_modules" || e.name === "spec" ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
for (const f of walk(".").filter((f) => f.endsWith(".js"))) {
  try {
    execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
  } catch (e) {
    problems.push(`${f} has a syntax error:\n${String(e.stderr ?? e.message).trim()}`);
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("ok: index.html present, scripts parse");
