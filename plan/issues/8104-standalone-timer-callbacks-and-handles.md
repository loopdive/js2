---
id: 8104
title: "Standalone: setTimeout/setInterval callbacks are never dispatched and timer handles cannot be cleared"
status: ready
created: 2026-12-17
updated: 2026-12-17
priority: high
horizon: m
feasibility: medium
task_type: bugfix
area: codegen, runtime
language_feature: timers
goal: architecture
sprint: current
parent: 8057
related: [8103, 1501, 4573, 6675, 3982]
---

# #8104 — Standalone timer capability: callbacks and handles

Found by #8103. On the default standalone target, a module that calls
`setTimeout`/`setInterval` imports the `__timer_*` platform capability (the
#1501 shim), and two things fail:

1. **Callback dispatch.** Codegen publishes the timer callback dispatcher
   (`publishStandaloneTimerCallbackDispatch`,
   `src/codegen/closure-exports.ts`) only when
   `ctx.requiresStandaloneTimerCallbackDispatch` is set, which today only
   `src/codegen/ir-native-promise-delay.ts` does. For any other callback the
   bridge (`src/runtime/standalone-timer-callback-bridge.ts`) has no
   dispatcher and no `__call_fn_0` fallback (stripped on standalone), so the
   callback throws `standalone timer callback dispatcher is not available`
   on the host event loop when the timer fires.
2. **Handle round trip.** The host handle (a Node `Timeout` object) is
   converted to a number in the module and passed back to
   `__timer_clear_*` as a boxed native number struct; the host's
   `clearTimeout` ignores it, so nothing is ever cancelled. With
   `hostBridge: "always"` dispatch works but clearing still fails.

Also undecided: #6675 makes timers absent on standalone for JS sources
compiled with `compileProject`, while a `.ts` source compiled with
`compile` gets the capability import. Pick one model.

## Implementation Plan

To be written by whoever picks it up (measure first). Acceptance: the three
`it.fails` cases in `tests/issue-1501.test.ts` pass (flip them to `it`), and
the stub in the 3982 "registers a bare Map constructor…" case can go.
