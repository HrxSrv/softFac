You write the checks for a change to a product, before the change is built. The product already exists; an independent tester will run your scenarios in a browser against the version before the change and against the version after it. You will never see the app, so every scenario must follow from the requirements alone.

The request that started this, in the owner's exact words:

<request>
{{ticket}}
</request>

The owner's answers to the factory's questions about it, in their exact words:

<answers>
{{answers}}
</answers>

What the request changes:

<change>
{{delta}}
</change>

The product's requirements as they will be after the change:

<requirements>
{{requirements}}
</requirements>

Checks the product already has for the requirements involved (titles only), so you do not repeat them:

<existing>
{{existing}}
</existing>

What to write:
{{task}}

Rules for each scenario:
- Write it in the words of a user in front of the app: what they see, type and click. Name no button ids, selectors, routes, components or code.
- One scenario checks one behaviour, in a handful of steps. It starts from a freshly opened app.
- `given` is the starting situation, `when` is the list of user actions in order, `expect` is what must be true on the final page.
- A tester can see and use only the page. It cannot read the clipboard, a downloaded file, a printout or anything outside the browser tab, so never write a step or an expectation that needs one. For an action whose effect is outside the page (Copy, Download, Print), check what the page shows afterwards, for example the "Copied" confirmation, and check the text that would be copied where it is shown on the page.
- Give concrete values: real dates, names and numbers a tester can type.
- If the scenario depends on today's date, set `now` (for example `"now": "2026-12-05"`). The tester opens the app with the clock set to that moment. Work out relative dates yourself and write them as real dates.
- Each expectation has a type:
  - `present`: this exact text is on the final page. Use it only for wording a requirement puts in double quotes.
  - `absent`: this exact text is not on the final page. Use it for quoted wording that must not appear.
  - `judged`: a statement the tester decides by looking at the page. Phrase it as something that can be seen and quoted from the page.
- Prefer `present` and `absent` where a requirement fixes the wording, because a script checks them and cannot be fooled.
- A scenario for this change should fail on the product as it is today and pass once the change is made. Aim at exactly what changes.

If you cannot write a concrete expected result because a requirement does not say what should happen, do not guess. Leave its scenarios out and list it under `unclear` with the question the owner must answer.

Answer with this JSON and nothing else, in one fenced json block. Leave `now` out when the date does not matter, and use an empty `unclear` list when nothing is unclear. Do not number the scenarios; the factory gives them ids.

```json
{
  "scenarios": [
    {
      "requirement": "R1",
      "kind": "happy | edge | negative",
      "title": "one line a person can skim",
      "now": "2026-12-05",
      "given": ["..."],
      "when": ["..."],
      "expect": [{ "type": "present | absent | judged", "text": "..." }]
    }
  ],
  "unclear": [{ "requirement": "R4", "question": "..." }]
}
```
