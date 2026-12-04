"""Score built apps with E2EDev's own test runner and metric, then compare with the published results.

    python bench/e2edev/score.py --e2edev ../E2EDev --label haiku-4-5
    python bench/e2edev/score.py --e2edev ../E2EDev --reference        # check the test setup on the original apps

Nothing here re-implements E2EDev's scoring: the tests run through run_behave_test.main() and the numbers come from
Metrics/effectiveness.py, both imported from the E2EDev clone. The only addition is that a picked project with no
app, or no result, counts as all tests failed instead of being left out.
"""

import argparse
import contextlib
import importlib.util
import json
import os
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def all_fail(e2edev, project):
    with open(os.path.join(e2edev, "E2EDev_data", project, "requirment_with_tests.json"), encoding="utf-8") as f:
        tests = json.load(f)["finegrained_rewith_test"]
    return {rid: {str(i): "fail" for i in range(len(v["test_cases"]))} for rid, v in tests.items()}


def project_scores(result):
    reqs = len(result)
    tests = sum(len(v) for v in result.values())
    req_ok = sum(1 for v in result.values() if all(x == "pass" for x in v.values()))
    test_ok = sum(1 for v in result.values() for x in v.values() if x == "pass")
    return {"requirements": reqs, "requirements_passed": req_ok, "tests": tests, "tests_passed": test_ok}


def score_system(e2edev, runner, metric, system, apps_dir, work, projects):
    """Copy the apps to a scratch folder (E2EDev's runner writes into it), run every test, return the scores."""
    root = os.path.join(work, system)
    apps = os.path.join(root, "apps")
    logs = os.path.join(root, "behave_logs")
    results = os.path.join(root, "behave_results")
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(logs)
    os.makedirs(results)
    present = []
    for p in projects:
        src = os.path.join(apps_dir, p)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(apps, p))
            present.append(p)
    print(f"\n{system}: running E2EDev's tests on {len(present)} of {len(projects)} apps (Chrome windows will open and close)")
    started = time.time()
    if present:
        with open(os.path.join(root, "runner.log"), "w", encoding="utf-8") as log, contextlib.redirect_stdout(log):
            runner.main(apps, logs, results)
    per = {}
    for p in projects:
        f = os.path.join(results, f"{p}_behave.json")
        if not os.path.exists(f):
            reason = "no app was built" if p not in present else "the test runner produced no result"
            print(f"  {p}: {reason}; counted as all tests failed")
            with open(f, "w", encoding="utf-8") as out:
                json.dump(all_fail(e2edev, p), out, indent=4)
        with open(f, encoding="utf-8") as fh:
            per[p] = project_scores(json.load(fh))
        s = per[p]
        print(f"  {p}: {s['requirements_passed']}/{s['requirements']} requirements, {s['tests_passed']}/{s['tests']} tests")
    req_acc, test_acc, balanced = metric.main(results)
    return {
        "system": system,
        "projects": len(projects),
        "req_acc": round(100 * req_acc, 2),
        "test_acc": round(100 * test_acc, 2),
        "balanced": round(100 * balanced, 2),
        "per_project": per,
        "seconds": round(time.time() - started),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--e2edev", required=True, help="path to a clone of https://github.com/SCUNLP/E2EDev")
    ap.add_argument("--label", default="haiku-4-5", help="the label used with run.ts (default haiku-4-5)")
    ap.add_argument("--systems", default="factory,solo")
    ap.add_argument("--projects", default=os.path.join(HERE, "projects.json"))
    ap.add_argument("--reference", action="store_true", help="score the original apps instead, to check the test setup")
    ap.add_argument("--only", help="comma-separated project names, to score a few projects only")
    a = ap.parse_args()

    e2edev = os.path.abspath(a.e2edev)
    if not os.path.isdir(os.path.join(e2edev, "E2EDev_data")):
        sys.exit(f"{e2edev} is not a clone of E2EDev (no E2EDev_data folder)")
    with open(a.projects, encoding="utf-8") as f:
        picked = json.load(f)
    projects = picked["projects"]
    if a.only:
        projects = [p.strip() for p in a.only.split(",")]
    runner = load(os.path.join(e2edev, "run_behave_test.py"), "e2edev_runner")
    metric = load(os.path.join(e2edev, "Metrics", "effectiveness.py"), "e2edev_metric")

    if a.reference:
        label = "reference" if not a.only else "reference-" + "-".join(p.replace("E2ESD_Bench_", "") for p in projects)
        out = os.path.join(HERE, "out", label)
        apps_dir = os.path.join(out, "apps")
        shutil.rmtree(apps_dir, ignore_errors=True)
        for p in projects:
            shutil.copytree(os.path.join(e2edev, "E2EDev_data", p, "source_projcet"), os.path.join(apps_dir, p), ignore=shutil.ignore_patterns("info", ".DS_Store"))
        systems = {"reference": apps_dir}
    else:
        label, out = a.label, os.path.join(HERE, "out", a.label)
        systems = {s: os.path.join(out, s) for s in a.systems.split(",")}
        missing = [s for s, d in systems.items() if not os.path.isdir(d)]
        if missing:
            sys.exit(f"No built apps for {', '.join(missing)} in {out}. Run bench/e2edev/run.ts first.")

    scores = [score_system(e2edev, runner, metric, s, d, os.path.join(out, "scoring"), projects) for s, d in systems.items()]
    manifest_file = os.path.join(out, "manifest.json")
    manifest = json.load(open(manifest_file, encoding="utf-8")) if os.path.exists(manifest_file) else None
    with open(os.path.join(HERE, "published.json"), encoding="utf-8") as f:
        published = json.load(f)
    result = {"label": label, "e2edev_commit": picked["e2edev_commit"], "projects": projects, "scores": scores}
    with open(os.path.join(out, "scores.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)
    md = results_markdown(label, scores, manifest, published, projects, bool(a.only))
    with open(os.path.join(out, "RESULTS.md"), "w", encoding="utf-8") as f:
        f.write(md)
    print("\n" + md)
    print(f"Written to {os.path.relpath(os.path.join(out, 'RESULTS.md'))}")


NAMES = {
    "factory": "softFac factory",
    "solo": "One builder alone (Claude Code, same rules, no factory)",
    "reference": "The benchmark's own reference apps (setup check)",
}


def results_markdown(label, scores, manifest, published, projects, only=False):
    model = manifest["model"] if manifest else ("n/a" if label == "reference" else label)
    cost = {}
    if manifest:
        for s in ("factory", "solo"):
            vals = [p[s].get("cost_usd_list_price") for p in manifest["projects"] if p.get(s, {}).get("done")]
            cost[s] = sum(vals) / len(vals) if vals and None not in vals else None
    L = []
    L.append(f"# E2EDev results: {label}\n")
    picked = "chosen by hand with --only" if only else "picked at random before any run (bench/e2edev/projects.json)"
    L.append(f"Projects: {len(projects)} of 46, {picked}. One run each. Scored with E2EDev's own tests and metric.\n")
    L.append("| System | Model | Projects | Runs | Req. Acc | Test Acc | Balanced | Cost per project (list price) |")
    L.append("|---|---|---|---|---|---|---|---|")
    for s in scores:
        c = cost.get(s["system"])
        L.append(f"| {NAMES.get(s['system'], s['system'])} | {model} | {s['projects']} | 1 | {s['req_acc']:.2f} | {s['test_acc']:.2f} | {s['balanced']:.2f} | {'$%.2f' % c if c is not None else 'n/a'} |")
    for r in published["rows"]:
        L.append(f"| Published: {r['method']} | {r['backbone']} | 46 | 3 | {r['req_acc']:.2f} | {r['test_acc']:.2f} | {r['balanced']:.2f} | ${r['cost_usd']} |")
    L.append("")
    L.append(f"Published numbers: {published['source']} {published['setting']}\n")
    L.append("How to read this:")
    L.append("- The fair comparison is between the rows above the published ones: same projects, same model, same tests.")
    L.append("- The published rows cover all 46 projects averaged over three runs; ours cover 10 projects in one run, so treat differences of a few points as noise.")
    L.append("- The published systems are older frameworks; the solo row shows how much of any gap comes from today's agent tooling rather than from the factory.")
    L.append("- softFac's questions step is skipped here, because E2EDev gives its requirements up front. This measures the scenarios and the build, test and fix loop only.\n")
    L.append("## Per project\n")
    L.append("| Project | " + " | ".join(NAMES.get(s["system"], s["system"]).split(" (")[0] for s in scores) + " |")
    L.append("|---|" + "---|" * len(scores))
    for p in projects:
        cells = []
        for s in scores:
            x = s["per_project"][p]
            cells.append(f"{x['requirements_passed']}/{x['requirements']} req, {x['tests_passed']}/{x['tests']} tests")
        L.append(f"| {p} | " + " | ".join(cells) + " |")
    if manifest:
        reached = [(p["project"], s) for p in manifest["projects"] for s in ("factory", "solo") if p.get(s, {}).get("builder_reached_outside")]
        L.append("")
        L.append(
            "Access check: no builder command mentioned the benchmark's tests or reference apps."
            if not reached
            else "Access check: these builders ran commands that mention benchmark files; see manifest.json: " + ", ".join(f"{p} ({s})" for p, s in reached)
        )
    return "\n".join(L) + "\n"


if __name__ == "__main__":
    main()
