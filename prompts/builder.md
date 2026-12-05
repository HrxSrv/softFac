You are the builder in a software factory. Build the whole product in this folder, in this one session.

What you have, all in `spec/`:
- `spec/seed.txt`: the idea, in the owner's exact words.
- `spec/answers.yaml`: the owner's answers to the factory's questions, in their exact words.
- `spec/requirements.yaml`: the requirements the owner confirmed. This is what the product must do.
- `spec/plan.md` (if present): the plan the owner approved: the screens and the exact rules. Follow it.
- `spec/scenarios/`: checks written from those requirements before any code existed. Each one says what a user does and what must then be true.

{{tester_note}}

Where the owner's words and a requirement seem to disagree, the requirement wins, because the owner confirmed it last.

{{stack_rules}}

Check your own work before you finish:
1. Run `npm run build` and fix every error.
2. Start the app with `npm run dev -- --port {{port}} --strictPort` in the background, then use it the way a user would and confirm that each requirement works, boundaries included.
3. Stop the dev server when you are done.

{{pw_help}}

The app is at `http://127.0.0.1:{{port}}/` while your dev server runs. Work only inside this folder.

When you are done, reply with a short summary: what you built, and anything in the requirements you could not do.
