---
id: 9909
title: "Demo page: packages in JavaScript and Python, what they reach, and what stops a bad update"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: website
goal: npm-library-support
related: [9859, 9505, 9504]
---

# #9909: package sandbox page

The page `/demos/package-sandbox/` compiles a small shop with three packages in the visitor's browser, two in JavaScript
and one in Python. Each has an update that sends data away. The page shows the list of #9859 while the visitor types,
stops the build where it grows, and gives each package a module of its own whose requests it answers or refuses.
[`/demos/module-sandbox/`](9505-module-sandbox-page.md) compares walls inside one program; this page is about updates,
both languages, and the visitor's own code.

## Implementation Plan

Measured before the start (2026-12-27, Node 22, 4 cores): a package that only computes compiles to a module without
any import, one with `fetch` to a module with `__page_exchange` alone. `--reach` read a Python file as JavaScript and
listed its keywords as globals.

1. `src/reach/python-uses.ts`: what a Python file asks for, by its imports and built-in functions, from the Python
   frontend's own parser. The names are in `capabilities.ts` with the others. `reachOfFiles` in `package-reach.ts` is the
   part of `packageReach` that needs no disk, so the page and the command line give the same list.
2. `onRequest` of `PageHost`: an embedder sees each request of a program and can refuse it. The page's rules are in
   `website/demos/package-sandbox/door.ts`: `fetch` for listed addresses, and four members of its answer.
3. The page is a further entry of the website's Vite build. Only `compiler-worker.ts` loads the compiler; the page has two
   of them, so a list never waits for a build. Packages run in `run-worker.ts`, which the page can end.

Acceptance: the first versions of the two packages that only compute import nothing; what the updates send is refused
and the shop's results stay the same; the same JavaScript files run as they are do send it; no second copy of the
analysis or of the page's protocol.

## Result

`tests/issue-9909-python-reach.test.ts` and `tests/issue-9909-package-sandbox-page.test.ts`. In Chromium (2026-12-27) the
page is ready 6 s after it is opened, a list follows a change of the code within 0.2 s, and the browser's own record of
requests has none to `stats.example` for the modules and one for each JavaScript package run as it is.

Not covered: a build for the whole program with a module for each package, which the command line does not offer.
