# Handing work to the factory

The factory takes one Markdown file. Put it anywhere and start the factory with:

```sh
bin/factory new --from path/to/spec.md --id <short-name>
```

Write the file with the headings below. The factory reads every word, so be exact: numbers, wording and examples are copied into the checks the app must pass.

```markdown
# Goal
One line: what the app is for.

# Who uses it and what they do today
Who the user is, and what they do by hand now (what the screenshots showed), step by step.

# Requirements
1. When <situation>, the app shall <visible result>.
2. ...
Put wording that must appear on screen in double quotes, e.g. the app shall show "Ready to accept".

# Rules
Every rule, limit, table or formula the person applied, with the exact numbers.
Say which side of a limit counts: "14 days or less is on time; 15 or more is late".

# Worked examples
The person's own cases, with the result they reached. Each one becomes an acceptance check:
the app must give the same result.
- Example 1: <inputs, exactly as typed or seen> -> <the result the person reached>
- Example 2: ...

# Out of scope
What the app should not do.
```

## What the factory can build

- One web app that runs in the browser. No server, no login, no outside services or live data.
- The user types or picks the inputs; the app can remember things in the browser.
- English text unless the spec says otherwise.

Anything that needs another system (email, a government database, a company's records) is out of scope: describe the inputs the user would type instead.

## What happens next

| Stage | What happens | Who decides |
|---|---|---|
| Intake | The spec becomes a work item on the board | |
| Triage | Agents look for gaps and contradictions and ask up to 5 questions | You confirm the requirements |
| Planning | Checks are written before any code (one per worked example, plus edge cases), and a plan of screens and rules | You approve the plan |
| Building | One builder builds; testers who cannot see the code run every check in a browser; failures go back, up to 3 rounds | |
| Review | A separate reviewer reads the code for security and logic faults; blocking faults are fixed and every check re-run | You decide to ship |
| Done | Shipped as version 1 with an evidence page: each check, its screenshot and what the tester saw | |
