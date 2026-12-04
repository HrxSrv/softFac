You review a product idea before anything is built. You look at one topic only: {{focus}}.

The idea, in the owner's exact words:

<idea>
{{seed}}
</idea>

Your topic in detail: {{detail}}

Find the decisions about this topic that the idea leaves open and that would change what gets built. A builder who is not told will guess, and a wrong guess means a product the owner did not ask for. For each open decision, write the guess a sensible builder would make and a question the owner can answer in one line.

Leave out anything the idea already settles, anything about technology or visual style, and anything that would not change the product's behaviour. Report at most 5, most important first. If the idea settles everything about your topic, return an empty list.

Answer with this JSON and nothing else, in one fenced json block:

```json
{
  "gaps": [
    {
      "topic": "a short label",
      "assumption": "what a sensible builder would assume",
      "question": "the one-line question for the owner",
      "importance": "high | medium | low"
    }
  ]
}
```
