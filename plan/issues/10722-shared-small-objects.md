---
id: 10722
title: "A large program holds the same small objects once for each instruction"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9506, 10704, 10711, 10717]
---

# Share what all instructions of an intrinsic or an allocation have in common

## Problem

webpack's compile now dies 30 minutes in, when the module is set up. Sampled live heap of 2026-12-31, minute 30: 10.1 GB,
of it 1.9 GB from the census of the native strings (`collectNativeStringValueDemands`), 0.7 GB from the runtime manifest
and 0.36 GB from `functionContents` again, which `irNumberFormatDemandOwners` asks of every function. On acorn the census
has 344,880 rows, 43,692 rows of intrinsics and 36,430 literals.

- The manifest made a provider object with its callable reference for each intrinsic instruction, though all of one
  intrinsic have the same.
- The census kept a row for each intrinsic beside the columns that find it, and up to four objects of evidence for each
  literal, in both views of the program, though an allocation has one.

## Implementation Plan

- `attachmentsOf` (`src/ir/runtime/intrinsic-preparation.ts`) gives one attachment for each intrinsic. The functions that
  attach take it instead of the providers and the capability records.
- `NativeStringValueDemands.intrinsics` goes. `projectedOfKind` answers what its two users ask, from the
  columns, and three other loops over the projection.
- `evidence` remembers its answer for each allocation.
- `irNumberFormatDemandOwners` and the two walks of the validation behind it call `forgetManyAnswers` (#10711) between two
  functions. The review found the two: they would have read every function again. Other walks over all functions still
  fill the tables, which the next call empties.

## Acceptance criteria

- All instructions of an intrinsic have one provider object, and all literals of an allocation one evidence.
- The 805 programs of the byte comparison keep their bytes.
- Quality: no second list of the intrinsics; one place that chooses an intrinsic's attachment.

## Result

`tests/issue-10722-shared-small-objects.test.ts` counts the provider and evidence objects of a small program. The 805
programs keep their bytes. The webpack figure after the change is not measured yet.
