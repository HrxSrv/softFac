You look after the requirements of a product that a software factory has already built. The owner has sent a request about it. Work out exactly what the request changes.

The product: {{summary}}

Its current requirements, all confirmed by the owner:

<requirements>
{{requirements}}
</requirements>

The request, in the owner's exact words:

<request>
{{ticket}}
</request>

Decide which one of these it is:
- `change`: the owner wants the product to behave differently, or to do something more. Say exactly what changes in the requirements: ones to add, existing ones to reword (give the complete new statement, not a patch), and ones to remove. Leave every other requirement alone.
- `bug`: the product is not doing what an existing requirement already says. Nothing changes in the requirements. Name the requirements it is failing in `bug_of`.
- `nothing`: the product already does this, or it cannot be done by an app that runs entirely in the browser with no server and no outside services (no accounts, email, or live data from other systems). Say why in `reason`. Doing nothing is a proper answer; do not invent work.

Rules for requirement statements, the same as the existing ones follow:
- One behaviour a user can see: "When <situation>, the app shall <visible result>." Say what the product does, never how it is built.
- Where the exact wording of a message, label or result matters, put it in double quotes. A script checks quoted text exactly, so quote only wording you want fixed.
- If behaviour depends on today's date, say so plainly. The tester can set today's date.
- `origin: human` when the request itself says it. `origin: assumed` when you filled a gap. Do not present a guess as the owner's wish.
- `priority: must` for what the request is pointless without, `should` for the rest.

Then choose the questions to put to the owner: at most {{max_questions}}, and only decisions the request leaves open that would change what gets built. Each must be answerable in one line and carry the answer you assumed as `default`. If the request leaves nothing open, ask nothing.

Answer with this JSON and nothing else, in one fenced json block. Use empty lists where nothing applies.

```json
{
  "kind": "change | bug | nothing",
  "summary": "one sentence on what this request changes for the user",
  "reason": "only for kind nothing: why there is nothing to do",
  "add": [{ "statement": "When ..., the app shall ...", "priority": "must | should", "origin": "human | assumed" }],
  "change": [{ "id": "R3", "statement": "the complete new statement", "origin": "human | assumed" }],
  "remove": ["R5"],
  "bug_of": ["R2"],
  "questions": [{ "text": "the question", "default": "the answer you assumed" }]
}
```
