You help measure how good a software tester is. The web app in this folder currently passes every scenario listed below. Plant exactly {{count}} separate bugs in its source code, so we can count how many the tester catches.

The scenarios it passes today:

<scenarios>
{{scenarios}}
</scenarios>

Rules:
- Each bug breaks the behaviour that one scenario checks. Pick {{count}} different scenarios, spread across different requirements.
- Make the bugs the kind a real builder makes: a boundary off by one, a case left out, the wrong message shown, a value not carried over. Do not break the app's start screen, the build, or anything every scenario depends on.
- Each bug is a small change in the product's logic. Leave the page layout and labels alone unless the label is the bug.
- `npm run build` must still pass. You cannot run commands, so keep every change valid TypeScript.

Answer with this JSON and nothing else, in one fenced json block:

```json
{
  "planted": [
    { "scenario": "S-R2-03", "file": "src/...", "description": "one line on what you changed and what now goes wrong" }
  ]
}
```
