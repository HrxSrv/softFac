A separate reviewer read your code before it ships and found problems that must be fixed first:

{{findings}}

The requirements are in `spec/requirements.yaml` and the approved plan, if there is one, in `spec/plan.md`.

For each finding:
1. Confirm it in the code, and reproduce it in the browser if it shows there (`npm run dev -- --port {{port}} --strictPort` in the background, then `pw`).
2. Fix the cause. If you are sure a finding is wrong, leave that code alone and say why in your summary.
3. Keep everything else working. Every check will be run again, and your fix is thrown away if anything that passed before now fails.

{{pw_help}}

Finish with `npm run build` passing, and stop the dev server. Reply with a short summary: each finding, and what you did about it.
