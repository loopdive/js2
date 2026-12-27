---
id: 10146
title: "Python at a prompt in the playground"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
language_feature: python
goal: ir-full-coverage
depends_on: [10090, 10110]
---

# A Python prompt in the playground

The interactive session (#10090, #10110) works in a terminal only. The playground gets it as one more tab.

## Implementation Plan

Measured first, 2026-12-27, Node 22, head bf51d3d6d, median of three cold runs: warming the compiler up takes 1.5 s and makes the
first hot command faster, a loop of 3 million passes from 290 to 136 ms, `fib(27)` from 240 to 87 ms, counting 160,000 words from
1,409 to 959 ms. So the page warms up too, while nobody waits.

- `website/playground/python-prompt-worker.ts` holds the session, away from the page. `python-prompt.ts` is the tab,
  `python-command-line.ts` the field where a command is typed, `python-transcript.ts` what was printed. In `main.ts` only the tab is added.
- **Stopping a command.** A worker gets no message while a command runs, and shared memory needs headers that GitHub Pages does not
  send. So the page makes the URL of an empty object for each command, the worker asks for it ten times a second, and Stop revokes it.
- **Nested calls.** A browser's worker has room for 80 to 300 interpreted calls, Python allows 1000. Compiled calls take less:
  from the 60th nested call on the session compiles a function that calls itself at once (`SessionHost.safeDepth`).
- `src/compiler/python-session.ts` gets `compilingSession` and `warmUp`, which the terminal had for itself.

Acceptance criteria:

- [x] A command's result shows, state is kept, an endless loop can be stopped without losing it, `import` finds the files in the editor.
- [x] The page stays usable while a command prints for ever.
- [x] The compiler loads only when the tab is opened.
- [x] Quality: terminal and page share the session, the rule for whole commands and the warm-up.

## Result

Checked in Chromium with the built page (with #10108, without which the website does not build), also at the size of a phone, one run each on
4 shared cores: the tab is ready after 4 s, `deep(900)` works. While `while True: print("line")` runs, the page draws a frame every 16 ms
(median; the longest took 50 ms), and Stop takes 0.1 to 0.3 s.

A review with fresh eyes found no wrong answers and ten faults, all fixed: one error ended deep recursion for the session, endless
output delayed Stop by 19 s and could end the command, more output was dropped than necessary, small helpers were compiled when called deeply,
the limit of 100 calls was too high, Ctrl-C did not copy a selection, the state was wrong while loading, Enter inside a line did
not run it, and undo was broken.

Limits:

- A command can be stopped once. If it catches `KeyboardInterrupt` and goes on, Start over ends it.
- A deep recursion that the compiler refuses ends with a `RecursionError` after 80 to 300 calls, and so does one that raises something else further down.
- A module that was imported stays as it was, as in Python. After a change in the editor, Start over.
- Firefox and Safari are not tested.
