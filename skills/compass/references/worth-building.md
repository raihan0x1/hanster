# Worth Building?

Use this for a new idea whose value is still unproven, after the discovery round and before design questions. Skip it for bug fixes, committed work, or an idea the user has already decided to build.

1. **Look for an existing answer.** Check the project's goals and constraints, its current features, earlier rejections (`docs/adr/`, `decisions.md`), and free tools people already use. Cite what you found and mark what you could not check as `unverified`.
2. **Open with one verdict and its reason:**
   - **kill**: something already solves it, or it works against the project's goals.
   - **maybe**: the value rests on a guess. Name that guess.
   - **go**: evidence already shows the need. Continue with the design questions.
3. **Test a maybe cheaply.** Propose the smallest trial that could prove the guess wrong: a manual run, a script, or a throwaway prototype. Offer it as one question in the current round and run it only after a yes. Write the measure, the deadline and the **kill threshold** before the test runs, for example "used fewer than 3 times in 2 weeks: drop it".
4. **Judge the result against that threshold as written.** Missing data stays blank, never estimated.

Back the verdict with evidence, not with a rating of your own confidence. It is a recommendation: dropping or building the idea is the user's decision. Save a killed idea and its reason in `.scratch/<idea>/decisions.md` so nobody argues it again from zero.
