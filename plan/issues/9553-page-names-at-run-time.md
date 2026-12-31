---
id: 9553
title: "Web pages on the IR path: members of the page's objects by names known only at run time"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
goal: ir-full-coverage
related: [9168, 9298, 9449, 9103]
---

# #9553 — `name in element`, `element[name]`

## Problem

A program on a page knew the page's members only by the names written out in its source (#9168): `PageObject` had an
accessor for each. For any other name it answered as if there were no such member, without an error. Measured on main
`552b9ba5a3` in Chromium (2026-12-25, `el` is an `<input>`):

| Program | JavaScript | js2 |
| --- | --- | --- |
| `"value" in el` | `true` | `false` |
| `el[key]` with `key` = `"tagName"` | `INPUT` | `undefined` |
| `el[key] = "a"` with `key` = `"className"` | sets the class | the page never learns of it |
| `el[key]("class")` with `key` = `"getAttribute"` | `a` | `null` |

`"value" in div` was `true` as soon as the program wrote `.value` anywhere. `delete el.dataset.a` and
`Object.keys(localStorage)` were wrong too. Preact decides by `name in dom` between a property and an attribute, so its
pages got `classname="..."` instead of `class="..."`.

## Implementation Plan

- The page library has a second form of `PageObject` (`page-library.ts`, part `names`): a `Proxy` whose traps ask the page.
  The proxy's target holds the properties that the program added, so these never reach the page, as they may hold
  anything.
- `page-names.ts` decides from the source and its types whether a program needs that form. All others keep the
  accessors.
- Five requests more in `page-abi.ts`: `has`, `takes`, `keys`, `owns`, `delete`. `page-host.ts` answers them by the
  receiver that `get` and `set` use, so a program in an element still changes nothing outside it by itself. It does find
  what other scripts stored on the nodes in its element, which it could not name before.
- `String(proxy)` aborted where the program may also hold a symbol; it now uses the chain that `${proxy}` uses.

Acceptance: each program above answers what JavaScript does, on WasmGC and linear memory; a program without such names
keeps the accessors; one place decides what a program may change (`PageHost.changed`).

## Result

Measured on 2026-12-25 on the branch of #9449 (x64 cloud box, Node 22.24):

- Preact's to-do list in Chromium: the page equals the original's. Work 958 ms (JavaScript 527), before 897 ms with a wrong
  page; 187 KB instead of 162 (Brotli).
- Cost, only in programs with such names: a small one grows from 55.7 to 67.9 KB (Brotli, `-O3`). Time per use:

| | WasmGC, before | after | Linear memory, before | after |
| --- | --- | --- | --- | --- |
| write a member | 2,989 ns | 3,011 ns | 3,084 ns | 3,525 ns |
| read a member | 1,425 ns | 2,292 ns | 1,468 ns | 1,882 ns |
| call a method | 2,129 ns | 3,954 ns | 2,175 ns | 3,848 ns |
| read and write the program's own property | 17 ns | 3,210 ns | 30 ns | 2,775 ns |

A review with fresh context found five regressions in the first version (symbols in `in`, replaced methods, the
program's own accessors, `Object.freeze`, entries with a method's name). All are fixed and among the test's cases.

Still wrong without an error, and not part of this:

- `Object.prototype.toString.call(el)` is `[object Object]`, and `el.constructor` is the program's class.
- `for (const k in el)` lists only the object's own names, not the inherited ones.
- `el[k] === el[k]` is `false` for a method whose name the program does not write out.
- `window[name]` and `name in window` do not find built-ins such as `Map` for a program in an element, unless the name
  is written out.
- Code that only lists the members of an untyped object (`Object.keys(value)`), or deletes one by its name, does not
  bring in the proxy.

`for (... of new URLSearchParams())` throws a TypeError. Untyped code such as `list[index]` in a program with a page
does bring in the proxy, as `list` may be an object of the page.

Tests: `tests/issue-9553-page-names.test.ts` runs the same program as JavaScript on jsdom and compares.
