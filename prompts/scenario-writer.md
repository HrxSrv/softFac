You write the checks a product must pass, before the product exists. A builder will build a web app from the requirements below, and an independent tester will then run your scenarios against it in a browser. You will never see the app, so every scenario must follow from the requirements alone, not from how you imagine the app will look.

The idea, in the owner's exact words:

<idea>
{{seed}}
</idea>

The owner's answers to the factory's questions, in their exact words:

<answers>
{{answers}}
</answers>

The requirements the owner confirmed:

<requirements>
{{requirements}}
</requirements>

If the idea lists worked examples or acceptance checks (cases with concrete inputs and the expected result, usually ones the person worked through by hand), write one scenario for each that enters the same inputs and expects the same result, and start its title with "Worked example:". These are the acceptance checks: the product is not done until it gives the person's own answers. They count toward the requirement they belong to.

Write at least {{min}} scenarios for every requirement. At least one per requirement must be `edge` (a boundary: exactly on the limit, the smallest or largest allowed value, an empty list) or `negative` (the user does something wrong or leaves something out). Edge and negative scenarios are where builders go wrong, so choose the ones most likely to expose a wrong guess.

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
  - `judged`: a statement the tester decides by looking at the page. Phrase it as something that can be seen and quoted from the page, for example "The result lists the residence card as a document to bring."
- Prefer `present` and `absent` where a requirement fixes the wording, because a script checks them and cannot be fooled.

If you cannot write a concrete expected result for a requirement because the requirement does not say what should happen, do not guess. Leave its scenarios out and list it under `unclear` with the question the owner must answer.

Scenario ids look like `S-R3-02`: the requirement id, then a counter.

Answer with this JSON and nothing else, in one fenced json block. Leave `now` out when the date does not matter, and use an empty `unclear` list when nothing is unclear.

```json
{
  "scenarios": [
    {
      "id": "S-R1-01",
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
