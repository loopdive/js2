---
id: 11035
title: "The global URL of a program for Node is the one of node:url"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: node-library
goal: npm-library-support
related: [11027, 11030]
sprint: Backlog
---

# #11035 — The global URL of a program for Node is the one of node:url

## Problem

js2 has a small `URL` of its own. A program that imports `node:url` gets Node's module beside it, so that it has two
classes: `pathToFileURL("/a") instanceof URL` answers false. Packages that take a path or a URL ask just that
(`toPath` of unicorn-magic, in find-up), and then pass the URL on as a path. Two of find-up's own tests fail so.

## Implementation Plan

`module-files.ts` already takes `performance`, `navigator`, `console` and the web streams from Node's library where js2's
own are not enough, each by a rule in `node-*.ts` over `globalsAsNeeded`. `URL` and `URLSearchParams` join them: Node's are
the global ones where a file imports `url` or uses `URLPattern`, js2's own everywhere else, so that a program without the module does not grow.

- `node-url.ts`: that rule.
- `globalsAsNeeded` can be held to some globals of a module, because `URLPattern` is of `url` too and always Node's.
- A request or a response took only js2's own `URLSearchParams` for the fields of a form, by `instanceof`. It asks for the
  tag now (`body.ts`), so that it knows Node's as well, as it already does for streams.
- `globalOf` is the one place that says for which global an import stands.

### Acceptance criteria

- `instanceof`, and the classes themselves, answer as in Node where the program imports `url`.
- A program that only uses the global takes nothing of Node's library.

## Result

Both hold (`tests/issue-11035-global-url.test.ts`).
