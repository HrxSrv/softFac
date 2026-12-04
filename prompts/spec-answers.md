The owner answered. Their exact words:

<answers>
{{answers}}
</answers>

"(accepted)" means the owner accepted the default you proposed.

Update the requirements to match the answers. A requirement the owner has now decided, by answering or by accepting the default, becomes `origin: human`, with `source` set to the question id and the owner's words. Requirements nobody asked about keep their origin. Keep ids stable, add or remove requirements only when an answer calls for it, and keep to the same rules as before.

Answer with the complete JSON and nothing else, in one fenced json block:

```json
{
  "summary": "...",
  "requirements": [
    { "id": "R1", "statement": "...", "origin": "human | assumed", "source": "...", "priority": "must | should" }
  ]
}
```
