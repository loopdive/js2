---
id: 10326
title: "Python AOT: resolve private names in their lexical class scope"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10235, 10323]
---

## Problem

The Python parser rejects names starting with two underscores even at
module scope. This blocks the original `unittest/__init__.py` at
`__unittest = True`. Inside classes the same spelling can mean a private
member. Resolving it requires knowing which class encloses the expression.

## Implementation Plan

- Track the lexical class while parsing its body, including methods and
  nested scopes. Preserve the surrounding scope in bases and decorators.
- Match CPython's rules for underscores, attributes and call keyword labels.
  Keep unrelated names unchanged and refuse unresolved semantics explicitly.
- Compare real programs on Wasm and native with CPython. Rerun the library
  parser survey and check how far the upstream unittest import gets.
- Exercise the original _sitebuiltins._Printer and idlelib.delegator.Delegator.
  The latter needs set.clear to reset its private cache. Share the existing
  heap-aware clearing operation with dictionaries.

## Result

The parser carries the enclosing class through functions, comprehensions
and f-string fields. The binding can differ from the spelling that Python
reports as a class or function name. Bases and decorators use the outer
context. Dotted imports and keyword arguments keep their own spellings.
The upstream Delegator can now clear the set that it uses as a private
cache. Dict and set share the same heap operations for clear and copy.

| Source set | Parsed before | Parsed after | Lost |
| --------- | ------------: | -----------: | ---: |
| CPython 3.13.18 library | 544 / 633 | 591 / 633 | 0 |
| CPython 3.14.6 library | 560 / 655 | 608 / 655 | 0 |
| CPython 3.14.6 test module entry files | 306 / 492 | 316 / 492 | 0 |

The first two rows use tests/dogfood/python-stdlib-parse.mjs. The third
parses the module file or package initializer for each name in the
official discovery inventory. Parsing alone earns no passing test cases.

With the 3.14.6 library, the linear staged compiler initialized 42 modules,
up from 38, preserving all 38. WasmGC also initialized 42. On both backends
8 of 9 planned probes ran and all 8 matched the local Python 3.14.7.
Additional checks compiled unmodified _sitebuiltins and idlelib.delegator
on WasmGC, linear Wasm and native ARM64. The printer rendered two lines
and reported a count of 2. Reading a delegated attribute added one cache
entry and resetcache removed it.

Ten more unittest files parse. Loading the original unittest package now
reaches abc.py line 28, where abstractclassmethod inherits from classmethod.
The staged compiler still refuses that base.
