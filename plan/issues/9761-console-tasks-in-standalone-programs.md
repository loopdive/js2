---
id: 9761
title: "Run console tasks in standalone programs"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [7709, 9220, 9654]
---

# Run console tasks in standalone programs

Both dynamic React drivers abort on the unmodelled console at startup.
The source reads console.createTask and creates its first debugging task
while loading the package. A process-only driver starts. Replacing the
process dependency for diagnosis still reproduces the console trap.

## Implementation Plan

Use one demand-selected library in src/stdlib/console, supplied through
global-libraries.ts. Register createTask on the existing console row
without adding a console output channel. Use the existing realm library
builder, the standard weak collection and the program's own callback
support. No package detection or backend-specific lowering.

Compare creation, validation, branding, callback invocation and thrown
values with Node. Preserve unknown-member failures and existing console
output. Confirm programs that never name the feature need no task
implementation. Run both unmodified dynamic package drivers. Separate
startup and checksum evidence from warm timing.

## Result

The standalone realm installs the library on demand. A private WeakSet
brands tasks, and captured intrinsics support detached creation, nested
callbacks and exceptions even after prototype changes. The implementation
records no inspector stacks. A computed key that no source names cannot
bring in a library by itself.

The native console contract now describes the methods beside the other
console declarations. The old selector sequence is unchanged, and the task
selector comes last. Output, aliased output and a program without console
are each byte-identical to 8337bc255e6aa on both backends. The pinned
selector test expects a different hash even on that base. Comparing every
existing selector directly gave no differences.

The React and React DOM 19.2.6 dynamic import programs start without host
imports on WasmGC and Linear Memory. The old direct backend refuses both
at validation of a store to an immutable field in swap. These import
programs read version and format text. They measure no rendering work.

On 2026-12-26 the six focused suites passed 137 cases, including the new
library selection and executable controls. All 151 selected standalone IR
Test262 files passed across WeakSet add and has, Reflect.apply and
Object.defineProperty. No full-edition result is claimed here.

## Permanent regression tests

The #9761 group in tests/issue-7709-prepared-console.test.ts covers
library demand, the two standalone backends, invalid names and receivers,
captured intrinsics, mutation, return values and thrown exceptions.
