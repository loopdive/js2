---
id: 9936
title: "Make no object that only carries numbers to a function"
status: done
completed: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
language_feature: objects
goal: performance
related: [8530, 8948, 9433, 9918]
---

# Make no object that only carries numbers to a function

The module demo (issue 9918, PR 9692) found two slow
forms of one loop:

```ts
function lineTotal(item: Item): number { return item.price * item.count; }
for (let i = 0; i < count; i++) total = (total + lineTotal({ name: "", price: i & 1023, count: 3 })) % 1000003;
```

Measured 2026-12-27 on main 69bdfd2016, Node 24, one million passes, best of 40 runs, unoptimized / `-O4`:

| form | before | after |
| --- | --- | --- |
| `lineTotal(price, count)`, numbers only | 3.3 / 3.3 ms | 3.3 / 3.3 ms |
| an object in each pass | 22.3 / 22.6 ms, 23.3 / 8.1 kB | 3.3 / 3.4 ms, 5.6 / 0.2 kB |
| the same, and the module exports a function that calls `lineTotal`, too | 31.4 / 33.3 ms | 3.3 / 3.3 ms |

## Causes

1. The literal is a struct (`class.new`, #9433). `passes/scalar-records.ts` removes only objects with a property table
   (`js.object.create-default`), and no pass answered `class.instanceof` for an object the function made itself. So the
   struct stayed, with its casts, and with it a second object per pass from which its prototype was read. The numbers
   went through the struct, so nothing knew their range and the remainder was one of doubles.
2. If the function also gets objects from outside, each of its reads tests for the struct and has the general property
   access behind the test. That is too much code to copy into the loop. A call that hands it a known struct needs none of
   it.

## Implementation Plan

All of it is in the shared middle end, so both backends get it.

- `passes/fold-instance-tests.ts`: the class of a value, from its type or its `class.new`, and the `class.instanceof` that
  this answers.
- `passes/scalar-instances.ts`: removes a `class.new` whose uses are all field reads, field stores, casts to its own
  class and questions for its kind. Beside `scalar-records.ts` and not in it, because that file moves to the shared
  columns right now (agreed with that lane).
- `passes/instance-versions.ts`: a function without the tests that the known structs of a call answer. `inlineSmall` asks
  for it after the function itself, and applies its limits for size and calls to it unchanged.
- `isA` moves from `classes/sealed-values.ts` and `isKindQuestion` from `scalar-records.ts` to `core/node-questions.ts`, as several files ask them.

### Acceptance criteria

- Both forms take as long as the one with numbers only.
- An object that anything else can see stays, with one test for each such use.
- Random programs answer like Node on both backends.
- No Octane program and no Acorn build gets slower.
- One concern in each new module, and no second copy of a predicate.

## Limits

- A function that is too large also without the tests is called as before, with a struct made for each call.
- A store to a string field keeps the object: a slot holds no string.
- In a module without any top-level code, a struct that has to stay still makes one more object, to read its prototype
  from: there is no module start that owns a global to keep it in (`classes/sealed-program.ts`, `addHome`).

## Result

- The times are in the table above. The remainder is one of integers again, because the numbers no longer pass through a
  struct.
- `tests/issue-9936-local-instances.test.ts`: each use that removes an instance or keeps it, the copy of a function with
  the tests, the two loops above, and ten programs on both backends.
- About 1,000 random programs with literals, classes, aliases, stores, loops, `try` and helpers that the host calls, too,
  answer like Node on both backends. In 476 of them the pass removed instances from 513 functions, from 74 of them with stores.
- Speed guard, 2026-12-27, final code against main of that hour: both Acorn builds and deltablue are byte-identical;
  crypto, richards, raytrace and navier-stokes are within 1 %. Splay takes 0.79 ms (before: 0.86 ms), but it varies
  between runs on this machine, from 1.48 times as long to 1.73 times as fast. Ten alternating runs of an earlier state
  and its base in processes of their own took the same time within 2 %.
- `tests/helpers/temporary-objects.ts`: its objects that would show a wrong reuse of memory were no longer made, so they
  are compared now, which keeps them.
- Adversarial review by an agent with fresh context, 2026-12-27: no wrong result in about 50 written and 1,881 random
  programs. It found two copies of one predicate (`isA`), versions that were not tried where the whole body exists but
  has too many calls, seven guards without a test, and a second `slot.write` helper. All are fixed, and each guard has a
  test that fails without it. While working that in, the speed guard caught a wrong order of two checks in `isFieldUse`
  that made four Octane programs fail to compile. It has a test now, too.
