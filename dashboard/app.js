// softFac dashboard. Read-only: polls the local API every two seconds and renders with Geist components.
// Organised the way factory dashboards are: what is happening now, what needs you, the work items moving through
// the stations, the checks that decide what ships, and the agents doing the work.
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var TABS = ["overview", "work", "checks", "agents"];
  var FILTERS = ["all", "fail", "invalid", "pass", "waiting"];
  var q = new URLSearchParams(location.search);
  var state = {
    runId: q.get("run"), tab: TABS.indexOf(q.get("tab")) >= 0 ? q.get("tab") : "overview",
    item: q.get("item"), filter: FILTERS.indexOf(q.get("filter")) >= 0 ? q.get("filter") : "all",
    data: null, last: "", open: {},
  };

  // ---------- Geist pieces ----------
  function badge(text, color, high) { return '<span class="badge sm ' + color + (high ? "" : " subtle") + '">' + esc(text) + "</span>"; }
  var STATUS = { QUEUED: "Queued", BUILDING: "Building", READY: "Ready", ERROR: "Error", CANCELED: "Canceled" };
  function statusDot(s) { return '<span class="status" title="This product is ' + STATUS[s].toLowerCase() + '"><span class="status-dot ' + s + '" aria-hidden="true"></span><span class="text-label-14">' + STATUS[s] + "</span></span>"; }
  function ago(t) {
    if (!t) return "—";
    var s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return s + "s ago"; if (s < 3600) return Math.floor(s / 60) + "m ago"; if (s < 86400) return Math.floor(s / 3600) + "h ago";
    return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  function dur(ms) { var s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + "s" : s < 3600 ? Math.floor(s / 60) + "m " + (s % 60) + "s" : Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m"; }
  function link(params, label, cls) { return '<a class="' + (cls || "link") + '" href="' + href(params) + '" data-nav="' + esc(JSON.stringify(params)) + '">' + label + "</a>"; }
  function href(p) { var u = new URLSearchParams(); u.set("run", state.runId || ""); if (p.tab && p.tab !== "overview") u.set("tab", p.tab); if (p.item) u.set("item", p.item); if (p.filter && p.filter !== "all") u.set("filter", p.filter); return "?" + u.toString(); }
  var VERDICT = { pass: ["Passed", "green"], fail: ["Failed", "red"], invalid: ["Not Judged", "amber"], testing: ["Testing", "blue"], retesting: ["Re-Testing", "blue"], waiting: ["Queued", "gray"] };
  var ITEM = { queued: ["Queued", "gray"], in_progress: ["In Progress", "blue"], stopped: ["Stopped", "amber"], shipped: ["Shipped", "green"], failed: ["Not Shipped", "red"], not_reproduced: ["Not Reproduced", "amber"], rejected: ["Nothing to Build", "gray"], held: ["Held at Review", "amber"] };
  var STEP = { triage_find_gaps: "Triage · Find Gaps", triage_write_requirements: "Triage · Write Requirements", planning_write_checks: "Planning · Write Checks", planning_write_plan: "Planning · Write Plan", building_build_and_fix: "Building · Build and Fix", building_test_in_browser: "Building · Test in Browser", building_draw_art: "Building · Draw the Illustration", review_read_code: "Review · Read the Code", extra_plant_bugs: "Plant Bugs", other: "Other" };
  // Short names sit under the tracker; the long ones say what the station is doing.
  var STAGE_LONG = { Intake: "Taking in the request", Triage: "Working out the requirements", Planning: "Writing the checks and the plan", Building: "Building and testing", Review: "Reviewing the code", Done: "Shipping" };
  var CHEVRON = '<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';

  function stages(list) {
    return '<div class="stages">' + list.map(function (s) {
      return '<div class="stage ' + s.state + '"><span class="node"></span><span class="label text-label-13">' + esc(s.name) + '</span><span class="detail text-label-12">' + esc(s.detail || (s.state === "running" ? "Working" : s.state === "skipped" ? "Not needed" : "")) + "</span></div>";
    }).join("") + "</div>";
  }
  function cells(list) { return '<div class="cells">' + list.map(function (c) { return '<span class="cell ' + c.verdict + '" title="' + esc(c.id + " · " + VERDICT[c.verdict][0] + " · " + c.title) + '"></span>'; }).join("") + "</div>"; }
  function section(title, sub, body, right) {
    return '<section class="section"><div class="section-head"><div><h2 class="text-heading-20">' + esc(title) + "</h2>" + (sub ? '<p class="text-copy-14 muted">' + sub + "</p>" : "") + "</div>" + (right || "") + "</div>" + body + "</section>";
  }
  function empty(title, text, code) { return '<div class="material-base empty"><h3 class="text-heading-16">' + esc(title) + '</h3><p class="text-copy-14" style="margin:0">' + esc(text) + "</p>" + (code ? "<code>" + esc(code) + "</code>" : "") + "</div>"; }
  function item(d, id) { return d.workItems.filter(function (w) { return w.id === id; })[0]; }

  // ---------- Overview: now, needs you, health, requirements ----------
  function overview(d) {
    var t = d.totals;
    var cur = d.current ? item(d, d.current) : null;
    var lastDone = d.workItems.filter(function (w) { return w.endedAt; }).sort(function (a, b) { return b.endedAt - a.endedAt; })[0];
    var focus = cur || lastDone || d.workItems[0];
    var html = '<div class="page">';

    html += '<header class="page-head"><div><div class="text-label-13 muted">Product · <span class="mono">' + esc(d.id) + "</span>" + (d.version ? " · Version " + d.version + " live" : "") + "</div>" +
      '<h1 class="text-heading-32">' + esc(d.title) + "</h1>" + (d.summary ? '<p class="text-copy-16">' + esc(d.summary) + "</p>" : "") + "</div>" +
      '<div class="side">' + statusDot(d.status) + (d.evidence ? '<a class="button secondary small" href="' + d.evidence + '" target="_blank" rel="noopener">Open Evidence</a>' : "") + "</div></header>";

    // Now
    var running = focus.stages.filter(function (s) { return s.state === "running" || s.state === "stopped"; })[0];
    var headline = cur
      ? (cur.id === "BUILD" ? "Building version 1" : cur.id + " · " + cur.title)
      : d.version ? "Version " + d.version + " is live. Nothing is running." : "Nothing is running.";
    var sub = cur
      ? (running ? (cur.status === "stopped" ? "Stopped: " : "") + (STAGE_LONG[running.name] || running.name) + (running.detail && running.state !== "running" ? " · " + running.detail : "") : "")
      : lastDone ? "Last finished: " + (lastDone.id === "BUILD" ? "the first build" : lastDone.id) + ", " + ago(lastDone.endedAt) : "";
    var now = '<div class="material-base now"><div class="now-line"><div><div class="what text-heading-16">' + esc(headline) + '</div><div class="text-copy-14 muted">' + esc(sub) + "</div></div>" +
      (cur ? '<span class="text-label-13 muted">Started ' + ago(cur.startedAt) + "</span>" : "") + "</div>" + stages(focus.stages);
    if (d.phase === "testing" && cur) {
      var done = t.passing + t.failing + t.notJudged;
      var w = function (n) { return t.checks ? (100 * n / t.checks).toFixed(2) + "%" : "0"; };
      now += '<div class="progress"><div class="now-line"><span class="text-label-13 strong">Testing round ' + d.round + '</span><span class="text-label-13 muted num">' + done + " of " + t.checks + ' checks done</span></div><div class="progress-track"><span class="pass" style="width:' + w(t.passing) + '"></span><span class="fail" style="width:' + w(t.failing) + '"></span><span class="invalid" style="width:' + w(t.notJudged) + '"></span></div></div>';
    }
    if (d.agents.active.length) {
      now += '<div class="now-agents">' + d.agents.active.slice(0, 4).map(function (a) {
        return '<div class="agent-line"><span class="dot"></span><span class="text-label-14 strong">' + esc(a.who) + '</span><span class="act text-label-13-mono">' + esc(a.lastAction || "Thinking") + '</span><span class="text-label-13 muted num">' + dur(Date.now() - a.startedAt) + "</span></div>";
      }).join("") + (d.agents.active.length > 4 ? '<div class="text-label-13">' + link({ tab: "agents" }, "+" + (d.agents.active.length - 4) + " more agents") + "</div>" : "") + "</div>";
    }
    now += "</div>";
    html += section("Now", null, now);

    // Needs you
    var needs = d.needs.length
      ? '<div class="material-base needs">' + d.needs.map(function (n) {
          var act = "";
          if (n.action && n.action.command) act = "<code>" + esc(n.action.command) + "</code>";
          else if (n.action && n.action.tab) act = link({ tab: n.action.tab, filter: n.action.filter }, "Show checks", "button secondary small");
          else if (n.action && n.action.item) act = link({ tab: "work", item: n.action.item }, "Open " + n.action.item, "button secondary small");
          return '<div class="need"><span class="dot ' + n.tone + '"></span><div><div class="title text-label-14">' + esc(n.title) + '</div><div class="detail text-copy-13">' + esc(n.detail) + "</div></div>" + act + "</div>";
        }).join("") + "</div>"
      : '<div class="material-base all-clear"><span class="dot"></span><span class="text-copy-14">Nothing needs you right now.</span></div>';
    html += section("Needs You", null, needs);

    // Health
    var shipped = d.workItems.filter(function (x) { return x.id !== "BUILD" && x.status === "shipped"; }).length;
    var notRun = d.checks.filter(function (c) { return c.verdict === "waiting"; }).length;
    var mustOpen = d.requirements.filter(function (r) { return r.priority === "must" && r.met === null; }).length;
    var mustFailing = d.requirements.filter(function (r) { return r.priority === "must" && r.met === false; }).length;
    var queued = d.workItems.filter(function (x) { return x.status === "queued"; }).length;
    html += section("Health", null, '<div class="material-base numbers">' +
      number("Checks Passing", t.passing, t.checks, [t.failing ? t.failing + " failing" : "", t.notJudged ? t.notJudged + " not judged" : "", t.testing ? t.testing + " being tested" : "", notRun ? notRun + " not run yet" : ""].filter(Boolean).join(" · ") || (t.checks ? "All passing" : "No checks yet")) +
      number("Must Requirements Met", t.mustMet, t.mustTotal, [mustFailing ? mustFailing + " not met" : "", mustOpen ? mustOpen + " waiting for checks to run" : ""].filter(Boolean).join(" · ") || (t.mustTotal ? "Every must is met" : "—")) +
      number("Live Version", d.version ? "v" + d.version : "—", null, shipped + " change" + (shipped === 1 ? "" : "s") + " shipped · " + queued + " queued") + "</div>");

    // Requirements
    if (d.requirements.length) {
      html += section("Requirements", "Each square is one check, written before the code. " + link({ tab: "checks" }, "See every check"),
        '<div class="material-base reqs">' + d.requirements.map(function (r) {
          var mine = d.checks.filter(function (c) { return c.requirement === r.id; });
          return '<a class="req-row" href="' + href({ tab: "checks" }) + '" data-nav=\'' + esc(JSON.stringify({ tab: "checks" })) + '\'><span class="rid text-label-13-mono">' + esc(r.id) + '</span><span class="stmt text-copy-14">' + esc(r.statement) + '</span><span class="right">' + cells(mine) + '<span class="count text-label-13">' + (r.total ? r.passed + "/" + r.total : "—") + "</span></span></a>";
        }).join("") + "</div>");
    }
    return html + "</div>";
  }
  function number(label, value, of, sub) {
    return '<div class="number"><span class="text-label-13 muted">' + esc(label) + '</span><span class="value text-heading-32">' + esc(value) + (of != null ? '<span class="of"> / ' + esc(of) + "</span>" : "") + '</span><span class="text-label-13 muted">' + esc(sub) + "</span></div>";
  }

  // ---------- Work: a board of work items, and one item's page ----------
  function work(d) {
    if (state.item && item(d, state.item)) return workItem(d, item(d, state.item));
    var cols = ["Intake", "Triage", "Planning", "Building", "Review", "Done"];
    var board = '<div class="board">' + cols.map(function (c) {
      var items = d.workItems.filter(function (w) { return w.column === c; });
      return '<div class="column' + (items.length ? "" : " is-empty") + '"><div class="column-head"><span class="name text-label-13">' + c + '</span><span class="text-label-13 muted num">' + items.length + "</span></div>" +
        (items.length ? items.map(card).join("") : '<div class="placeholder text-label-13">None</div>') + "</div>";
    }).join("") + "</div>";
    return '<div class="page wide">' + section("Work", "Every request moves through the same six stages, the first build and each change request or bug report alike. People decide at Triage (requirements), Planning (the plan) and Review (ship or not).", board,
      '<code class="text-label-12-mono muted">bin/factory ticket ' + esc(d.id) + ' "…"</code>') + "</div>";
  }
  function card(w) {
    var s = ITEM[w.status] || [w.status, "gray"];
    var running = w.stages.filter(function (x) { return x.state === "running" || x.state === "stopped"; })[0];
    var meta = w.status === "in_progress" || w.status === "stopped" ? (running ? running.name + (running.detail ? " · " + running.detail : "") : "") :
      w.status === "shipped" ? "Version " + w.version + (w.checks && w.checks.newTotal != null ? " · " + w.checks.newPassed + "/" + w.checks.newTotal + " new checks" : "") :
      w.outcome && w.outcome.reason ? w.outcome.reason : "Filed " + ago(w.startedAt);
    return '<a class="material-base card" href="' + href({ tab: "work", item: w.id }) + '" data-nav=\'' + esc(JSON.stringify({ tab: "work", item: w.id })) + '\'><div class="top"><span class="text-label-13-mono strong">' + esc(w.id === "BUILD" ? "V1" : w.id) + "</span>" + badge(w.kind, "gray") + '</div><div class="title text-copy-14">' + esc(w.title) + "</div>" +
      '<div class="segments" aria-label="Stations">' + w.stages.map(function (x) { return '<span class="seg ' + x.state + '" title="' + esc(x.name + " · " + x.state) + '"></span>'; }).join("") + "</div>" +
      '<div class="top">' + badge(s[0], s[1]) + '<span class="meta text-label-12">' + esc(meta) + "</span></div></a>";
  }
  function workItem(d, w) {
    var s = ITEM[w.status] || [w.status, "gray"];
    var html = '<div class="page"><div>' + link({ tab: "work" }, "← All work", "back text-label-13") + "</div>";
    html += '<header class="page-head"><div><div class="text-label-13 muted"><span class="mono">' + esc(w.id === "BUILD" ? "V1" : w.id) + "</span> · " + esc(w.kind) + " · filed " + ago(w.startedAt) + "</div>" +
      '<h1 class="text-heading-24">' + esc(w.title) + "</h1></div>" + '<div class="side">' + badge(s[0], s[1]) + (w.evidence ? '<a class="button secondary small" href="' + w.evidence + '" target="_blank" rel="noopener">Open Evidence</a>' : "") + "</div></header>";
    html += '<div class="material-base now">' + stages(w.stages) + "</div>";
    html += section("Request", "In the owner's exact words.", '<p class="quote text-copy-14">' + esc(w.request) + "</p>");
    if (w.decisions && w.decisions.length)
      html += section("Decisions", "What the factory asked, and the answer.", '<dl class="material-base desc">' + w.decisions.map(function (a) {
        return '<div><dt class="text-copy-14">' + esc(a.question) + '</dt><dd class="text-copy-14">' + (a.answer === "(accepted)" ? '<span class="muted">Accepted:</span> ' + esc(a.default) : esc(a.answer)) + "</dd></div>";
      }).join("") + "</dl>");
    if (w.change) {
      var c = w.change, rows = [];
      c.added.forEach(function (r) { rows.push(["Added " + r.id, r.statement, null]); });
      c.changed.forEach(function (r) { rows.push(["Changed " + r.id, r.to, r.from]); });
      c.removed.forEach(function (r) { rows.push(["Removed " + r.id, r.statement, null]); });
      var body = c.kind === "nothing" ? '<p class="quote text-copy-14">' + esc(c.reason) + "</p>" : c.kind === "bug" ? '<p class="quote text-copy-14">No requirement changes. The report says the product is not doing what ' + esc(c.bugOf.join(", ")) + " already says.</p>" :
        '<div class="material-base changes">' + rows.map(function (r) { return '<div class="change"><span class="text-label-13 strong">' + esc(r[0]) + '</span><div><div class="text-copy-14 strong">' + esc(r[1]) + "</div>" + (r[2] ? '<div class="was text-copy-13">It used to say: ' + esc(r[2]) + "</div>" : "") + "</div></div>"; }).join("") + "</div>";
      html += section("What It Changes", c.summary ? esc(c.summary) : null, body);
    }
    if (w.plan) {
      var pl = w.plan;
      html += section("Plan", (pl.approvedBy ? "Approved by " + esc(pl.approvedBy) + " before any code was written. " : "") + esc(pl.deliverable),
        '<div class="material-base table-wrap"><table class="table"><thead><tr><th>Screen</th><th>Shows</th><th>The User Can</th></tr></thead><tbody>' + pl.screens.map(function (x) {
          return '<tr><td class="strong">' + esc(x.name) + "</td><td>" + esc(x.shows) + "</td><td>" + esc(x.user_can) + "</td></tr>";
        }).join("") + "</tbody></table></div>" +
        (pl.rules.length ? '<dl class="material-base desc">' + pl.rules.map(function (r) { return '<div><dt class="text-copy-14 mono">' + esc(r.requirement) + '</dt><dd class="text-copy-14">' + esc(r.logic) + "</dd></div>"; }).join("") + "</dl>" : ""));
    }
    if (w.review) {
      var rv = w.review, blocking = rv.findings.filter(function (f) { return f.severity === "blocking"; }).length;
      var decision = rv.decision === "ship" ? badge("Approved to Ship", "green") : badge("Held", "amber");
      html += section("Review", "A reviewer who did not write the code read all of it. " + esc(rv.summary), '<div class="review-head">' + decision + '<span class="text-label-13 muted">by ' + esc(rv.by) + (rv.reason ? ": “" + esc(rv.reason) + "”" : "") + "</span>" +
        badge(blocking + " Blocking", blocking ? "red" : "gray") + badge((rv.findings.length - blocking) + " Advice", "gray") + "</div>" +
        (rv.fix ? '<p class="quote text-copy-14">Blocking findings went back to the builder and every check ran again: ' + esc(rv.fix.after) + ". The fix was " + (rv.fix.kept ? "kept." : "thrown away (" + esc(rv.fix.why) + ").") + "</p>" : "") +
        (rv.findings.length ? '<div class="material-base table-wrap"><table class="table"><thead><tr><th>Finding</th><th>Where</th><th>Problem</th><th>Fix</th></tr></thead><tbody>' + rv.findings.map(function (f) {
          return "<tr><td>" + badge(f.id + " " + (f.severity === "blocking" ? "Blocking" : "Advice"), f.severity === "blocking" ? "red" : "gray") + '</td><td class="mono text-label-13">' + esc(f.file + (f.line ? ":" + f.line : "")) + "</td><td>" + esc(f.problem) + "</td><td>" + esc(f.fix) + "</td></tr>";
        }).join("") + "</tbody></table></div>" : ""));
    }
    if (w.widget) {
      var wd = w.widget;
      html += section("Widget", "The one file that ships: " + wd.kb + " KB, everything inline. Tested as shipped, in a " + wd.embed.width + " × " + wd.embed.height + " window, under the sandbox the host uses.",
        '<div class="widget-out">' + (wd.preview ? '<img class="material-base" src="' + wd.preview + '" alt="The widget at its size" width="' + Math.round(wd.embed.width / 2) + '">' : "") +
        '<dl class="material-base desc"><div><dt class="text-copy-14">Sandbox</dt><dd class="text-copy-14 mono">' + esc(wd.embed.sandbox) + '</dd></div><div><dt class="text-copy-14">Content security policy</dt><dd class="text-copy-14 mono">' + esc(wd.embed.csp) + '</dd></div><div><dt class="text-copy-14">Acceptance checks from the request</dt><dd class="text-copy-14">' + wd.acceptance.passed + " of " + wd.acceptance.total + ' give the same result</dd></div><div><dt class="text-copy-14">Forbidden uses found in the source</dt><dd class="text-copy-14">' + wd.scan + '</dd></div><div><dt class="text-copy-14">File</dt><dd class="text-copy-14"><a class="link" href="' + wd.file + '" target="_blank" rel="noopener">Open widget.html</a></dd></div></dl></div>');
    }
    if (w.checks && w.checks.newTotal != null)
      html += section("Checks", "A change ships only if its own checks pass and every earlier check still passes.", '<div class="material-base numbers">' +
        number("New Checks Passing", w.checks.newPassed, w.checks.newTotal, w.checks.failedBefore + " failed before the change, as they should") +
        number("Earlier Checks Still Passing", w.checks.earlierPassed, w.checks.earlierTotal, w.checks.earlierPassed === w.checks.earlierTotal ? "Nothing broke" : "Something that worked now fails") +
        number("Rounds", w.rounds.length, null, w.rounds.length === 1 ? "Right first time" : "Build, test and fix") + "</div>");
    if (w.rounds.length)
      html += section("Rounds", null, '<div class="material-base table-wrap"><table class="table"><thead><tr><th>Round</th><th>Checks Passing</th><th>Failing</th><th>Not Judged</th><th>Result</th></tr></thead><tbody>' + w.rounds.map(function (r) {
        var res = !r.finished ? badge("Running", "blue") : r.buildOk === false ? badge("Build Failed", "red") : r.failed ? badge("Sent Back", "amber") : badge("Clean", "green");
        return '<tr><td class="num">' + r.round + '</td><td class="num">' + (r.finished ? r.passed + " / " + r.total : "—") + '</td><td class="num">' + (r.finished ? r.failed : "—") + '</td><td class="num">' + (r.finished ? r.invalid : "—") + "</td><td>" + res + "</td></tr>";
      }).join("") + "</tbody></table></div>");
    if (w.outcome && w.outcome.status !== "shipped" && w.outcome.reason) html += section("Why It Did Not Ship", null, '<p class="quote text-copy-14">' + esc(w.outcome.reason) + (w.outcome.regressions.length ? ". Broke: " + esc(w.outcome.regressions.join(", ")) : "") + "</p>");
    return html + "</div>";
  }

  // ---------- Checks: grouped by requirement, failures first ----------
  function checks(d) {
    if (!d.checks.length) return '<div class="page">' + section("Checks", null, empty("No checks yet", "The scenario writer has not finished. Checks appear here as soon as they are written.")) + "</div>";
    var count = function (v) { return d.checks.filter(function (c) { return v === "all" || c.verdict === v || (v === "waiting" && (c.verdict === "testing" || c.verdict === "retesting")); }).length; };
    var names = { all: "All", fail: "Failed", invalid: "Not Judged", pass: "Passed", waiting: "Queued" };
    var pills = '<div class="filters">' + FILTERS.map(function (f) { var n = count(f); return n || f === "all" ? '<button class="pill" data-filter="' + f + '" aria-pressed="' + (state.filter === f) + '">' + names[f] + ' <span class="n">' + n + "</span></button>" : ""; }).join("") + "</div>";
    var match = function (c) { return state.filter === "all" || c.verdict === state.filter || (state.filter === "waiting" && (c.verdict === "testing" || c.verdict === "retesting")); };
    var groups = d.requirements.map(function (r) {
      var mine = d.checks.filter(function (c) { return c.requirement === r.id; });
      var shown = mine.filter(match);
      if (!shown.length) return "";
      var problem = mine.some(function (c) { return c.verdict === "fail" || c.verdict === "invalid"; });
      var open = state.open[r.id] != null ? state.open[r.id] : state.filter !== "all" || problem;
      return '<details class="material-base group" data-group="' + esc(r.id) + '"' + (open ? " open" : "") + "><summary>" + CHEVRON + '<span class="text-label-13-mono strong">' + esc(r.id) + '</span><span class="stmt text-copy-14">' + esc(r.statement) + '</span><span class="right">' +
        badge(r.priority === "must" ? "Must" : "Should", r.priority === "must" ? "blue" : "gray") + badge(r.origin === "human" ? "Owner" : "Assumed", r.origin === "human" ? "green" : "amber") +
        '<span class="count text-label-13">' + r.passed + "/" + r.total + "</span></span></summary>" +
        '<div class="table-wrap"><table class="table"><thead><tr><th>Check</th><th>What It Checks</th><th>Kind</th><th>Decided By</th><th>Result</th><th>Evidence</th></tr></thead><tbody>' +
        shown.map(function (c) {
          var v = VERDICT[c.verdict];
          var by = [c.script ? c.script + " by script" : "", c.tester ? c.tester + " by tester" : ""].filter(Boolean).join(", ") || "—";
          return '<tr><td class="nowrap"><span class="id text-label-13-mono">' + esc(c.id) + '</span></td><td class="wrap">' + esc(c.title) + (c.addedBy ? ' <span class="muted text-label-12">· ' + esc(c.addedBy) + "</span>" : "") + '</td><td class="nowrap">' + badge(c.kind, "gray") + '</td><td class="nowrap text-label-13">' + by + '</td><td class="nowrap">' + badge(v[0], v[1]) + (c.flaky ? ' <span class="muted text-label-12">on re-run</span>' : "") + '</td><td class="nowrap">' + (c.screenshot ? '<a class="link text-label-13" href="' + c.screenshot + '" target="_blank" rel="noopener">Screenshot</a>' : '<span class="muted">—</span>') + "</td></tr>";
        }).join("") + "</tbody></table></div></details>";
    }).join("");
    return '<div class="page">' + section("Checks", "Every check was written before the code it checks. A script decides exact wording from the recorded page; a tester decides the rest and must quote proof.", pills + '<div class="groups">' + (groups || empty("Nothing here", "No check matches this filter.")) + "</div>") + "</div>";
  }

  // ---------- Agents ----------
  function agents(d) {
    var html = '<div class="page">';
    html += section("Working Now", null, d.agents.active.length ? '<div class="material-base table-wrap"><table class="table"><thead><tr><th>Agent</th><th>Step</th><th>Model</th><th>Last Action</th><th>Running For</th></tr></thead><tbody>' + d.agents.active.map(function (a) {
      return '<tr><td class="nowrap strong">' + esc(a.who) + '</td><td class="nowrap">' + esc(STEP[a.step] || a.step) + '</td><td class="nowrap text-label-13-mono">' + esc(a.model) + " · " + esc(a.tool) + '</td><td class="text-label-13-mono" style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + esc(a.lastAction) + '">' + esc(a.lastAction || "Thinking") + '</td><td class="num">' + dur(Date.now() - a.startedAt) + "</td></tr>";
    }).join("") + "</tbody></table></div>" : '<div class="material-base all-clear"><span class="text-copy-14">No agent is working.</span></div>');
    html += section("By Step", "Each stage's agents can run on their own tool and model, set in factory.config.json.", d.agents.steps.length ? '<div class="material-base table-wrap"><table class="table"><thead><tr><th>Step</th><th>Tool and Model</th><th>Sessions</th><th>Agent Minutes</th><th>Tokens</th><th>Cost</th></tr></thead><tbody>' + d.agents.steps.map(function (s) {
      return '<tr><td class="nowrap strong">' + esc(STEP[s.step] || s.step) + '</td><td class="nowrap text-label-13-mono">' + esc(s.tools) + " · " + esc(s.models) + '</td><td class="num">' + s.sessions + '</td><td class="num">' + s.minutes.toFixed(1) + '</td><td class="num">' + (s.tokens ? Math.round(s.tokens / 1000).toLocaleString() + "k" : "—") + '</td><td class="num">' + (s.costUsd != null ? "$" + s.costUsd.toFixed(2) : "—") + "</td></tr>";
    }).join("") + "</tbody></table></div>" : empty("No sessions yet", "Agents appear here as soon as the factory starts them."));
    html += section("Recent Sessions", null, d.agents.recent.length ? '<div class="material-base table-wrap"><table class="table"><thead><tr><th>Agent</th><th>Step</th><th>Model</th><th>Started</th><th>Took</th><th>Result</th></tr></thead><tbody>' + d.agents.recent.map(function (a) {
      var r = a.working ? badge("Working", "blue") : !a.done ? badge("Stopped", "amber") : a.ok ? badge("Done", "green") : badge("Error", "red");
      return '<tr><td class="nowrap strong">' + esc(a.who) + '</td><td class="nowrap">' + esc(STEP[a.step] || a.step) + '</td><td class="nowrap text-label-13-mono">' + esc(a.model) + '</td><td class="nowrap">' + ago(a.startedAt) + '</td><td class="num">' + dur(a.ms) + "</td><td>" + r + "</td></tr>";
    }).join("") + "</tbody></table></div>" : "");
    return html + "</div>";
  }

  // ---------- shell ----------
  function render(force) {
    var d = state.data;
    document.querySelectorAll(".nav-item").forEach(function (a) {
      a.setAttribute("href", href({ tab: a.dataset.tab }));
      if (a.dataset.tab === state.tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    if (!d) { $("#main").innerHTML = '<div class="page">' + empty("No products yet", "Start one, and it appears here while it is being built.", 'bin/factory new "<your idea>"') + "</div>"; return; }
    var t = d.totals;
    var counts = {
      work: (function () { var n = d.workItems.filter(function (w) { return w.status === "in_progress" || w.status === "queued" || w.status === "stopped"; }).length; return n ? badge(String(n), d.current ? "blue" : "gray") : ""; })(),
      checks: t.failing ? badge(String(t.failing), "red") : t.notJudged ? badge(String(t.notJudged), "amber") : "",
      agents: d.agents.active.length ? badge(String(d.agents.active.length), "blue") : "",
    };
    document.querySelectorAll("[data-count]").forEach(function (el) { var h = counts[el.dataset.count] || ""; if (el.innerHTML !== h) el.innerHTML = h; });
    var view = { overview: overview, work: work, checks: checks, agents: agents }[state.tab](d);
    if (!force && view === state.last) return;
    state.last = view;
    $("#main").innerHTML = view;
    document.title = d.title + " · softFac";
  }
  function go(p) {
    state.tab = p.tab || "overview"; state.item = p.item || null; state.filter = p.filter || "all"; state.open = {};
    history.pushState(null, "", href(p)); render(true); window.scrollTo(0, 0);
  }
  function loadRuns() {
    return fetch("/api/runs").then(function (r) { return r.json(); }).then(function (runs) {
      if (!state.runId || !runs.some(function (x) { return x.id === state.runId; })) state.runId = runs.length ? runs[0].id : null;
      var html = runs.map(function (r) { return '<option value="' + esc(r.id) + '"' + (r.id === state.runId ? " selected" : "") + ">" + esc(r.title || r.id) + (r.status === "BUILDING" ? " · building" : r.version ? " · v" + r.version : "") + "</option>"; }).join("");
      var sel = $("#run-select"); if (sel.innerHTML !== html) sel.innerHTML = html;
    });
  }
  function loadRun() {
    if (!state.runId) { state.data = null; render(true); return Promise.resolve(); }
    return fetch("/api/run/" + encodeURIComponent(state.runId)).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) { state.data = d; render(false); });
  }

  $("#run-select").addEventListener("change", function (e) { state.runId = e.target.value; state.last = ""; go({ tab: state.tab }); loadRun(); });
  document.addEventListener("click", function (e) {
    var a = e.target.closest("[data-nav], .nav-item");
    if (a && !e.metaKey && !e.ctrlKey && e.button === 0) { e.preventDefault(); go(a.dataset.nav ? JSON.parse(a.dataset.nav) : { tab: a.dataset.tab }); return; }
    var f = e.target.closest("[data-filter]");
    if (f) { state.filter = f.dataset.filter; state.open = {}; history.replaceState(null, "", href({ tab: "checks", filter: state.filter })); render(true); }
  });
  document.addEventListener("toggle", function (e) { if (e.target.dataset && e.target.dataset.group) state.open[e.target.dataset.group] = e.target.open; }, true);
  window.addEventListener("popstate", function () { var p = new URLSearchParams(location.search); state.tab = TABS.indexOf(p.get("tab")) >= 0 ? p.get("tab") : "overview"; state.item = p.get("item"); state.filter = p.get("filter") || "all"; render(true); });

  function applyTheme(pref) {
    try { localStorage.setItem("softfac-theme", pref); } catch (e) {}
    var dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark-theme", dark); document.documentElement.classList.toggle("light-theme", !dark);
    document.documentElement.setAttribute("data-theme-pref", pref);
    document.querySelectorAll("[data-theme]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.theme === pref)); });
  }
  document.querySelectorAll("[data-theme]").forEach(function (b) { b.addEventListener("click", function () { applyTheme(b.dataset.theme); }); });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () { if (document.documentElement.getAttribute("data-theme-pref") === "system") applyTheme("system"); });
  applyTheme(document.documentElement.getAttribute("data-theme-pref") || "system");

  function tick() { loadRuns().then(loadRun).catch(function () {}).finally(function () { setTimeout(tick, 2000); }); }
  tick();
})();
