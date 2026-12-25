---
id: 7603
title: "Return undefined after a normally completing function tail"
status: done
completed: 2026-12-03
pr: 7763
created: 2026-11-27
updated: 2026-12-03
priority: high
goal: core-semantics
related: [7590, 7604, 7684]
assignee: "ttraenkler/codex"
---

## Implementation Plan

A trailing `var` statement in a regular function with a void or dynamic result shares the existing Prepared
normal-completion path. Lower it with the ordinary statement emitter, then use the existing implicit return.
Declaration instantiation, initializer effects and abrupt completion stay in their existing paths. Use the shared
`isVarDeclarationList` rule so lexical and resource declarations do not enter this arm.

The strict Prepared producer lowers its source-owned bodies directly. This change uses that existing authority
and does not broaden the separate structural selector's admission.

## Verification

Run the five original ES5 cases that covered the earlier combined tail experiment, in both modes with the
original harness. Compare direct Node witnesses for initialized and hoisted `var` bindings, early return,
an abrupt initializer and skipped later declarators. Verify that a resource declaration still refuses by name.

Current main passes eight of the ten required variants in the fixed comparison. The patch passes all ten,
adding both modes of `S12.2_A3.js`. All passing variants execute the original harness in required standalone
WasmGC with zero imports.

The focused suite compares Node and Prepared WasmGC on five execution witnesses, including an initializer
that throws before the next declarator. It also checks that a trailing resource declaration retains its
named refusal. Adversarial review confirmed that shared `var` recognition and the existing Prepared
source-owned statement path preserve the separate structural selector and return contracts.
