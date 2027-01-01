---
id: 10604
title: "Select prelinked CommonJS children by the live guest package map"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10595, 10599, 10601]
---

# Select prelinked CommonJS children by the live guest package map

## Implementation Plan

- Allow multiple images for an exact Node eval command when each names
  a distinct package map snapshot. Match the real guest path and text.
- Ask the parent to read its own map only for such a registration. Keep
  unregistered requests denied and host filesystem lookup out of the port.
- Use the existing native Node worker to link declared maps. Translate
  package URLs from the guest namespace into the project while linking.
- Check alternate content, changed links, missing maps, argument changes,
  static launches and both WASI backends with the original Node test.

## Live maps and startup options

The integration run archived for this issue registered all 23 children of
Node 24.24.0 test-require-package-map.js, including the two guest maps.
Both WASI targets passed all 23 subtests. The earlier 21/23 result for
issue 10601 predates those two registrations.

The separate test-package-map-cli.js initially passed only its relative
and absolute path cases on each target. Its two other launches exercise
NODE_OPTIONS and the experimental warning. A registered eval command
now includes the exact NODE_OPTIONS spelling in its launch key. The
loader parses quoted arguments before explicit CLI options, keeps them
out of process.execArgv and never forwards them to the host executable.
Unsupported options cannot grant new child launches.

The linker records mapped CommonJS requests. The command calls Node's
emitExperimentalWarning on the first executed lookup, including a
resolve-only call or a miss. Builtins and unused paths stay silent.
A build-time package lookup hook alone does not enable CLI warnings.
The command still needs explicit eval registrations and package sources.
This does not implement arbitrary NODE_OPTIONS or an ES module CLI.
