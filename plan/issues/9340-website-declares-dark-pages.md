---
id: 9340
title: "Browsers darken white parts of the website because its pages don't declare a colour scheme"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: bug
area: website
goal: test-infrastructure
sprint: current
---

# #9340 — the pages declare their colour scheme

## Problem

In Safari with a dark system appearance, the homepage's "Playground" button and the needle of the pass rate ring are
dark grey. Both are plain white in our styles (`--fg` and `#fff`), unchanged since before 2026-12-19. Safari 27.3 adds
[Adaptive Dark Mode](https://webkit.org/blog/18541/), which recolours pages that don't signal dark mode support.
Chrome's automatic dark theme does the same: with it switched on, Chromium shows the same dark button.

That Safari's feature is the cause is inferred from this match. It was not reproduced in Safari itself.

## Implementation Plan

- Every dark page without a declaration gets `<meta name="color-scheme" content="light dark" />`, the signal that
  WebKit documents as leaving a page unchanged. `dark` alone would describe our pages more closely, but WebKit's text
  does not mention it.
- Pages that already declare a scheme stay as they are.

Acceptance: `tests/issue-9340.test.ts` finds a declaration on every page, also on pages added later; with Chrome's
automatic dark theme the button and the needle are white; without it the pages look the same, except that check boxes and
unstyled links take the browser's dark style when the system is dark.
