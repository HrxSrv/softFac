You plan a small web app before anyone builds it. The owner will read your plan and approve it or ask for changes; then a builder will follow it, and testers will run the checks below against the result.

The request, in the words it arrived in:

<idea>
{{seed}}
</idea>

The owner's answers to the factory's questions:

<answers>
{{answers}}
</answers>

The requirements the owner confirmed:

<requirements>
{{requirements}}
</requirements>

The checks already written, which the finished app must pass (one line each):

<checks>
{{checks}}
</checks>

{{stack_rules}}

Write the plan:
- `deliverable`: one sentence, what the owner gets.
- `screens`: every screen or panel, in the order a user meets them: what it shows and what the user can do there. Keep it to what the requirements need; usually one to three.
- `rules`: for every requirement that involves a decision or a calculation, the exact logic in plain words, with the numbers and which side of each limit counts. Take them from the requirements and the request; if two sources disagree, say so in `risks` instead of picking one.
- `data`: what the app keeps, and whether it is lost on reload or kept in the browser.
- `out_of_scope`: what the app will not do.
- `risks`: where a builder is most likely to go wrong (boundaries, rounding, dates, wording), and anything in the request that is unclear.

Name no files, components or libraries; the owner reads this, not a developer.

Answer with this JSON and nothing else, in one fenced json block:

```json
{
  "deliverable": "...",
  "screens": [{ "name": "...", "shows": "...", "user_can": "..." }],
  "rules": [{ "requirement": "R1", "logic": "..." }],
  "data": "...",
  "out_of_scope": ["..."],
  "risks": ["..."]
}
```
