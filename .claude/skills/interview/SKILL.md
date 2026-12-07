---
name: interview
description: "A relentless interview to sharpen a plan or design. Use when the user says interview me, grill me, sharpen this plan, stress-test this design, or hands over a plan, spec or idea that still has open decisions. Asks one question at a time, each with 2-4 options, pros and cons, and a recommendation, until every decision is settled."
---

# Interview: sharpen a plan through questions

Turn a vague plan or design into a settled one by interviewing the user, one decision at a time. Do not build anything until the interview is done.

## Process

1. **Read first.** Read the plan and the code or docs it touches. Never ask what the repo already answers.
2. **List the open decisions** privately: design, architecture, naming, dependencies, data shape, UI behaviour, scope, edge cases, failure modes, tests, rollout. Order them so each answer unlocks the next.
3. **Ask one question at a time** (use AskUserQuestion). Each question has:
   - 2-4 distinct options,
   - the pros and cons of each,
   - a recommendation, listed first and marked `(Recommended)`.
4. **Follow the answer.** If it opens a new decision or contradicts an earlier one, ask about that next. Challenge vague answers ("it depends", "whatever is easiest") and push for a concrete choice.
5. **Be relentless, not repetitive.** Keep going until no open decision remains. Never re-ask a settled one. Skip questions whose answer is obvious from the code.
6. **Finish with a summary:** the decisions made, one line each, plus anything still unresolved. Ask whether to proceed to implementation.

## Rules

- Never decide silently; every real decision goes to the user.
- One question per turn. No bundled multi-part questions.
- No implementing, editing files or running builds during the interview.
- If the user says "stop" or "just pick", stop asking, state the defaults you will use, and proceed only when they confirm.
