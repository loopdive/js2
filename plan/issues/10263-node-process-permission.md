---
id: 10263
title: Link the pinned child_process module in Node graphs without process permission
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: testing
goal: npm-library-support
related: [10253]
loc-budget-allow:
  # Generated from the pinned Node tree. Adds the Node module and two private bindings.
  - src/node-library/generated/node-files.ts
---

## Measurement

At 7c27f8ba4, the private filesystem is available to Stylelint.
The earlier 255 s dynamic build stopped during unicorn-magic initialization
at promisify(execFile). Node 25.9.0 with --permission admits both named
imports, then throws ERR_ACCESS_DENIED (permission ChildProcess) on a
valid call, also through promisify. No package in this probe needs permission
to launch a process.

## Implementation Plan

Initial approach, superseded after review below.

Link a self-contained module only for named execFile and execFileSync imports
in standalone Node graphs. Reuse module-files and the module statement
helpers for ESM. Leave other imports, CommonJS, WASI and web targets alone.
Check the Node permission error, synchronous promisify behavior, argument
validation and absence of host imports. Repeat the unchanged Stylelint driver.
The module must never invoke a process, return fake output or silently
replace another capability.

## Review and revision

Review of the five-case probe exposed a problem with the limited import approach.
Mixed imports could see a partial module and options need Node's validation
before the permission decision. The pinned checkout loads all nine exports
of child_process in the isolated library. Use it unchanged in explicitly
Node standalone graphs. Deny only at the two native spawn boundaries.
The same graph policy must apply to require, namespace and ESM imports.

Use the runtime's synthetic Linux environment to supply the guest executable
path /usr/bin/node and the absence of an eval command. The first Stylelint
prototype reached global-prefix's process.execPath read. Retain Node's actual
option validation, including callback and shell overloads. Shared process
denial runs independently of the prototype of a guest ChildProcess handle.
The in-memory Node library passed 15 valid and invalid calls, both fork
paths and the ref/unref check on an unstarted handle.

The integration review also exercised disposal of an unstarted handle.
Match the pinned ProcessWrap for a handle without a pid by returning
the existing UV_ESRCH constant. Check kill(0) and disposal on the same
unused guest instance. Select command modules through shippedModule
once, including process, which is already in SHIPPED_MODULES.

## Verification

The dynamic Stylelint 17.14.1 performance driver on the 10040 branch plus
this change produced checksum 47 in Node and in standalone Wasm with no
imports. Prepared compilation took 294.95 s and optimization 23.11 s.
The 26,179,881-byte module has SHA-256
6b4aea2f1ee0cf2fe9484da005f27a31a559acf5892b8a857d2c43c3b0fceb91.
The median of nine alternating paired ratios was 0.1323x Node. This
operation checks the public lint export and input length, not CSS lint speed.

The compiler test uses the project's isolated compile helper. Its public
entry can ask for the clock and a timer, with no host process calls.
All eight checks including promisify, shell, invalid file, argument and
range validation passed. The two resolution tests and both Stylelint
native driver tests passed as well.

After integrating main at 1f69e085 the generated library reproduced with
the pinned checkout. Node 25.9.0 passed the three tests including all
nine standalone cases. On the guest handle, kill(0) returned false and
disposal left killed false. The in-memory library also tolerated repeated
disposal. The Stylelint measurements above predate this integration.
