The independent tester ran every scenario against your build. Some failed.

{{feedback}}

The saved page text, a screenshot and the browser console for each failure are under `spec/failures/round-{{prev_round}}/`. Scenarios marked as newly shown were held back until now; their full text is in the report above and in `spec/scenarios/`.

For each failure:
1. Reproduce it yourself in the browser first (`npm run dev -- --port {{port}} --strictPort` in the background, then `pw`). If you cannot reproduce it, say so in your summary and leave that behaviour alone.
2. Fix the cause in the product's logic. Do not add code that recognises a scenario's particular inputs.
3. Check that the behaviour around it still works.

Finish with `npm run build` passing, and stop the dev server. Reply with a short summary of what was wrong and what you changed.
