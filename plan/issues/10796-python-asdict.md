---
id: 10796
title: "Python: dataclasses.asdict"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [10716, 9669]
---

# Python: dataclasses.asdict

## Problem

`json.dumps(asdict(item))` is the usual way to write a dataclass as JSON. The typed frontend refuses `asdict`.

## Implementation Plan

- The result is a `dict[str, Any]`, a type that exists. No new type and no new kind of instruction.
- **`dataclass-code.ts`** gets `asdict` and the loops over lists and dictionaries as Python code, so each type gets one function of its own and a class can contain itself.
- **`data-instances.ts`** gets the two parts that need the type: the fields of an instance, and what stands for one value (`copied`).
- Reused: `internalCalls`, as sets and dictionaries do, and `adapted` for the step into an `Any`. Nothing is copied from `json`, which writes text and builds no values.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. Other programs compile to the same bytes as before.

## Result

- `tests/fixtures/python/asdict.py`, which `tests/issue-9491-python-frontend.test.ts` runs, `tests/issue-10796-python-asdict.test.ts` for the refusals, and 80 random programs: the same as CPython 3.13 on WasmGC, linear memory and with CPython's objects.
- An independent review compared about 120 more programs and found no wrong result. From its findings on structure: `mappedInstance` is one helper in place of four copies, and the README names every kind of field that is refused.
