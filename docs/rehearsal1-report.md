> Copied from `runs/rehearsal1/report.md`. This was a rehearsal on a toy idea, used to test the factory itself: the owner's answers were accepted automatically (`--yes`), and two bugs were put into the app by hand to exercise the fix loop, so round 1 below reflects those hand-made bugs, not the builder.

# Factory run rehearsal1

> A small in-browser checker where a library borrower types a book's due date and immediately sees whether the book is overdue and how much they owe. It is for a single borrower checking one of their own books against today's date, using a fee of 50 yen per day late capped at 1000 yen per book.

**Result: every "must" requirement is met; 38 of 38 scenarios pass (round 2 shipped).**

## 1. Requirements
- 20 open decisions found by 4 gap-finders
- 5 questions put to the owner, 0 answered in their own words
- 8 requirements, all confirmed by: auto (not a person)
- 5 were guesses in the first draft; 0 are still marked assumed after the owner's answers

| Id | Priority | Origin | Requirement |
|---|---|---|---|
| R1 | must | human | When the user opens the app, the app shall show a single field for the book's due date (year, month and day) and a button labelled "Check", with all text in English and no field for a return date. |
| R2 | must | human | When the user checks a due date that is before today, the app shall state that the book is overdue and show the amount owed as 50 yen for each day late up to today, for example 3 days late shows 150 yen. |
| R3 | must | human | When the user checks a due date that is before today, the app shall count every calendar day after the due date up to and including today as one day late (weekends and library closing days included), and show "Overdue by N days — you owe X yen" with N and X filled in; for example a due date one day before today shows "Overdue by 1 days — you owe 50 yen". |
| R4 | must | human | When the user checks a due date that is 20 or more days before today, the app shall show an amount owed of 1000 yen and never more for that book, for example 20 days late and 60 days late both show 1000 yen. |
| R5 | should | human | When the amount owed is capped at 1000 yen (due date 20 or more days before today), the app shall also show the note "(maximum fee of 1000 yen reached)". |
| R6 | must | human | When the user checks a due date that is today or later than today, the app shall show "Not overdue — you owe 0 yen". |
| R7 | should | human | When the user presses "Check" with the due date empty or not a real date (for example 31 February), the app shall show "Please enter a valid due date" and show no fee. |
| R8 | should | human | When the user reloads or reopens the app, the app shall show an empty due date field and no previous result, because it checks one book at a time and remembers nothing. |

## 2. Scenarios
- 38 scenarios written before any code: 11 happy, 18 edge, 9 negative
- 8 held back from the builder, one per requirement, picked by a script (seed 1080121207)
- 64 expectations: 33 decided by a script from the recorded page, 31 judged by the tester with quoted proof

## 3. Build, test, fix
| Round | Builder | Scenarios passing | "Must" requirements met | Could not be judged | Passed only on re-run |
|---|---|---|---|---|---|
| 1 | first build, 2.5 min | 35 of 38 | 4 of 5 | 0 | 0 |
| 2 (shipped) | same session, 0.6 min | 38 of 38 | 5 of 5 | 0 | 0 |

- Held-back scenarios that failed on the first build: 1 of 8 (S-R6-04)
- Held-back scenarios later shown to the builder so it could fix them: 1
- Access check on the builder: it never reached for the held-back scenarios or the test results; 0 action(s) refused

## 4. Against one builder working alone
The same idea was given to one builder with no questions answered, no requirements and no scenarios. The same tester ran the same scenarios. Exact wording was not required of the solo build, since nobody told it the wording.

| | All scenarios | For what the idea itself said | For what was settled in the question step | "Must" requirements met |
|---|---|---|---|---|
| Factory | 38 of 38 (100%) | 12 of 12 | 26 of 26 | 5 of 5 |
| One builder alone | 34 of 38 (89%) | 12 of 12 | 22 of 26 | 5 of 5 |

The scenarios come from the factory's requirements, so the last column of scenarios favours the factory by construction: it measures what a builder misses when nobody asks the owner.

## 5. How good is the tester?
5 bugs were planted in the shipped build, each breaking what one scenario checks. The tester caught 5 of 5. Of the 33 scenarios no bug was aimed at, 2 also failed.

- Caught: S-R4-02, The fee cap only applies when days > CAP_DAYS, and CAP_DAYS is set to 21 instead of 20. A book 21 days late now costs 1050 yen instead of 1000.
- Caught: S-R5-01, The cap-note check changed from uncapped >= MAX_FEE to uncapped > MAX_FEE. At exactly 20 days the fee is still 1000 yen, but the '(maximum fee of 1000 yen reached)' note no longer appears.
- Caught: S-R6-01, The not-overdue check changed from days <= 0 to days < 0. A book due today now shows 'Overdue by 0 days — you owe 0 yen' instead of 'Not overdue — you owe 0 yen'.
- Caught: S-R7-03, isRealDate no longer sets the real year on its test date, so it checks against the leap year 2000. 29 February 2027 is accepted and shows a fee instead of 'Please enter a valid due date'.
- Caught: S-R8-03, The text typed into the due date field is saved to sessionStorage and loaded back on start. After a reload, a date typed but not checked is still in the field instead of the field being empty.

## Cost and time
| Agent | Sessions | Agent-minutes | Cost at list price |
|---|---|---|---|
| gap | 4 | 0.4 | $0.11 |
| spec | 3 | 0.7 | $0.35 |
| scenario | 1 | 1.0 | $0.19 |
| builder | 5 | 4.4 | $2.20 |
| tester | 290 | 69.8 | $15.77 |
| saboteur | 1 | 0.6 | $0.20 |
| **Total** | 304 | 76.9 | $18.82 |

Model: claude-opus-5-5. Agent-minutes add up sessions that ran in parallel, so they exceed the time on the clock.

## Where things are
- `final/`: the shipped app. `spec/`: the idea, the answers and the requirements. `scenarios/`: every scenario, with the held-back ones under `hidden/`.
- `rounds/<n>/results/<scenario>/attempt-<k>/`: the recorded page, a screenshot, the console and the verdict for every check.
- `transcripts/`: everything every agent did.
