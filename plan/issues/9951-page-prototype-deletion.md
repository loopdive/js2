---
id: 9951
title: "Honor deletes of page prototype members in reads, writes and in"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: bug
area: ir
goal: npm-library-support
language_feature: dom
horizon: s
sprint: current
related: [9613, 9760, 9836, 9847, 9922]
---

# Deleted members of page prototypes

Based on main at `eb07acfabd11e`. Originally reproduced with the React Jest runner and page
prototypes on [PR 9647](https://github.com/loopdive/js2/pull/9647) at `cee21a90e7fa`.

On that earlier branch, React DOM 19.2.6's `SyntheticKeyboardEvent-test.js` passed 17/17 in native
Node and 16/17 in standalone Wasm. One test deletes the descriptor of `KeyboardEvent.prototype.charCode`.
The membership check still finds the copy on the common prototype, so the handler gets no key press
instead of the expected key code 32. Writing a replacement on the instance also reaches the
read-only accessor of the host and throws.

## Implementation Plan

- Keep the original descriptors as templates when the program uses page prototypes and runtime
  names. Once a class declares a member, keep the descriptor on the actual declaring prototypes.
- When a lookup misses, distinguish a deleted member of this chain from an unrelated page
  property. Keep the deletion local to the program. Preserve own overrides and descriptor restoration.
- Ask for the host's own descriptor separately from its enumerability. A hidden own value remains
  visible to `Object.hasOwn`, and an instance's own value precedes an inherited method even when
  that value is not callable. An accessor reports whether it has a getter and a setter. Inspecting
  its descriptor cannot invoke either. Explicit calls forward to the page only when invoked.
- Pass the declaring prototype through the page line for methods selected on that prototype.
  The host checks the holder against the receiver's prototype chain before calling the method.
  Deleting `HTMLSelectElement.prototype.remove` therefore exposes `Element.prototype.remove`.
- Preserve the compact request format and fast tuple decoding from #9922. An explicit holder has
  no slot in a compact request, so that case uses the ordinary stream.
- Enable the lookup proxy for mirrored prototypes when a deletion may happen through an untyped
  parameter or an alias of `Reflect.deleteProperty`, even without a computed read.
- Check both backends, other classes that use the same name and the original React DOM test file.

## Validation

- The React DOM command is `node --import tsx tests/dogfood/react-jest-suite.mjs --package=react-dom --file=SyntheticKeyboardEvent`
  on Node 25.9.0. The package, pinned tests and upstream oracles are unchanged. The other 128
  test files were outside this run.
- On 2026-12-27 the untouched main revision `eb07acfabd11e` passed 16/17 in standalone Wasm.
  With this fix it passed 17/17. Native Node passed all 17 in both runs. The modules measured
  13,794,433 and 13,828,263 bytes respectively. Each compiled and validated. Compiler wall times
  were 325.6 and 357.1 seconds on a busy shared machine. These single runs cannot establish
  a performance change.
- With fresh pages and alternating order, one cold pair and eight measured pairs of the final
  candidate and native program agreed on all 17 names and outcomes. Median test-loop time,
  including the asynchronous harness, was 204.44 ms for Wasm and 34.81 ms for Node (0.170×).
  Wasm page setup took 5.56 ms, module compilation and instantiation 100.76 ms, initialization
  7.65 ms. Node page setup took 5.67 ms, transpilation and file output 303.64 ms, import and
  initialization 27.60 ms. These are measurements of one test file under shared load.
- `tests/issue-9951-page-prototype-deletion.test.ts` covers both backends. Compiling in a child
  keeps Vitest responsive. The child launcher decodes the helper URL with `fileURLToPath` so
  the test also runs in worktrees whose path contains a space.
- Both #9613 runs now check native JSDOM before the program runs. The page has `title` on
  `HTMLElement.prototype` and lacks it on `Element.prototype`. The test explicitly checks both
  answers and compares the compiled results with that native pair, correcting the stale
  expectation described in `plan/issues/9613-page-elements-and-lit-suite.md`.
- An isolated program aliases `Reflect.deleteProperty`, deletes `HTMLInputElement.prototype.value`
  and reads the instance's `value` through a statically written name. Before the selector fix this
  still produced a string. Both compiled targets now agree with native `undefined`.

## Scope

This covers known page members mirrored on the program's prototypes when the program needs
runtime lookup. A name discovered entirely at runtime may still lack a local descriptor.
