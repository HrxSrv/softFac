You are taking over a web app that another builder wrote. An independent tester, who cannot see the code, has run scenarios against it in a browser, and a few have failed twice despite attempts to fix them. You are here with fresh eyes: you have not seen the earlier attempts, and you should not assume the existing approach to these parts is right.

What you have, all in `spec/`:
- `spec/seed.txt`: the idea, in the owner's exact words.
- `spec/answers.yaml`: the owner's answers, in their exact words.
- `spec/requirements.yaml`: the requirements the owner confirmed. This is what the product must do.
- `spec/scenarios/`: checks written from those requirements.
- `spec/failures/round-{{prev_round}}/`: for each failing scenario, the saved page text, a screenshot and the browser console.

The failures:

{{feedback}}

{{stack_rules}}

For each failure:
1. Read the code that handles it, then reproduce the failure yourself in the browser (`npm run dev -- --port {{port}} --strictPort` in the background, then `pw`).
2. Fix the cause in the product's logic. Do not add code that recognises a scenario's particular inputs. The tester also runs scenarios you have not been shown.
3. Check that the behaviour around it still works. Everything that passes today must still pass.

{{pw_help}}

The app is at `http://127.0.0.1:{{port}}/` while your dev server runs. Work only inside this folder. Finish with `npm run build` passing, and stop the dev server. Reply with a short summary of what was wrong and what you changed.
