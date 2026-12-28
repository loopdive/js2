---
id: 10311
title: "Python AOT: run CPython codecs and original encoding modules"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10242, 10235]
loc-budget-allow:
  # Generated verbatim CPython 3.13.18 source, one entry for each line of the eight new files.
  - src/stdlib/generated/python-library.ts
---

## Problem

The standard library import survey first stops at codecs.py for 126 modules.
There is no _codecs module. CPython's CodecInfo also needs a tuple subclass,
and encodings registers its search function when imported.

## Implementation Plan

- Use the original Python files. Supply the low-level encoding operations and
  registry through the existing staged builtins and module loader. Keep state
  local to the evaluator and use its heap for changes.
- Reuse the tuple operations for subclasses and the ordinary import machinery
  for codec lookup. Refuse cases that would silently change a result.
- Exercise values, exception handling and incremental decoding against CPython.
  Rerun both backends and compare import rows with the previous census.

## Result

The staged evaluator now loads the original codecs.py, encodings package,
aliases, ASCII, Latin-1, UTF-8, UTF-8 with signature and Windows-1252 from
CPython 3.13.18. The generator records file names so the loader recognizes
package initializers. Supplied modules still have priority. CodecInfo uses
the same storage operations as tuples. User iterators preserve their identity.
The registry and low-level codec operations are implemented in TypeScript
for values known during evaluation. No host Python runtime is needed to run
the compiled Wasm.

Run the survey for each backend with Node 25 and CPython on PATH.

```sh
node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Lib wasmgc
node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Lib linear
```

With the full CPython 3.13.18 Lib tree, both backends parsed 544 of 633
sources. Eight were shadowed, 405 refused and 131 compiled. Of these, 130
initialized, up from 38, and idlelib.idle still raised at initialization.
All 38 previous successes remain. 120 initialized without missing lookups.
Each backend matched the isolated CPython 3.14.7 answers on 86 of 86 API
probes. For 71 character maps the probe decodes all 256 bytes using replace
and re-encodes with ignore, comparing code points, counts and bytes.

Successful initialization does not imply support for all APIs. Some modules
only reference an unsupported function at import time. Calling one (including
the UTF-16 and UTF-32 primitives), passing an unsupported error mode on bad
input, or using a custom text decoder that needs a memoryview will refuse.
The fixture in tests/fixtures/python/stdlib-codecs.py checks the bundled
subset without any external source directory, including incremental decoding
and error reports. It compares supplementary characters by code point because
the residual text representation still disallows them.
