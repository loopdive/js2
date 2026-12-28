---
id: 10242
title: "Python AOT: measure original standard library imports and execution"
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
related: [10045, 10103, 10235]
---

## Problem

The parser census measures syntax. A file can parse but fail while a parent
package loads, while it initializes, or only when a function runs. A bundled
module or a placeholder can also hide the supplied source.

## Implementation Plan

- Share the corpus with the parser census. Preserve that command's output.
- Compile real imports under their package names and verify that the supplied
  file was selected. Run the Wasm and distinguish a successful initialization
  from an exception, a placeholder, or an import of a bundled implementation.
- Compare public API probes with CPython and report untested files separately.
- Use the existing unmodified heapq.py in staged programs too. Handle iterator
  methods and suspension inside its generator. Address the observed list
  deletion and filesystem path protocol gaps in email and genericpath.
- Exercise both good and bad inputs, including packages, shadowing and missing
  dependencies. Record the census and the first observed barriers.

## Result

The staged compiler now imports the unmodified copy of heapq.py in
third_party/cpython/Lib when the application supplies no module. Its Python
errors remain catchable. A missing optional C accelerator lets Python run
its own implementation, including in the prompt. A saved iterator method
keeps its receiver, and a generator can delegate to an iterable or suspend
inside a try body. Yield inside handlers or a try with else or finally and
assignment from yield-from are still refused.

Run the census with Node 25, CPython 3.13.18 sources and python3 on PATH.

```sh
node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Lib wasmgc
node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/Lib linear
```

Omit the backend to keep the syntax-only report. On 8c4821a57dffbd with
this change, the parser accepts 544 of 633 files. Of the 544, eight were
shadowed, 497 refused during translation, and 39 compiled on each backend.
One raised at initialization (idlelib.idle). Of the 38 initialized, 35
came from the supplied directory and three matched their bundled copies
exactly. Of these 38, 30 had no missing lookups. A missing lookup may be an
optional accelerator such as _heapq. The loader can use bundled dependencies.
Initialization alone proves nothing about uncalled functions.

The original email._parseaddr and genericpath exposed list deletion and the
os.fspath protocol, respectively. The other probes cover __future__, bisect,
colorsys, heapq, quopri, random and stat. The reference process only imports
its own library. tests/dogfood/python-quopri.mjs now imports the entire
module and checks four helpers on all 256 byte values on both backends.

The largest refusal group stops at codecs.py (126 files). The missing
_codecs import enters the SystemError handler. Another 81 stop at a class
keyword in enum.py. Later obstacles are unknown until each one is fixed.

Regression coverage lives in tests/issue-10242-python-stdlib-reach.test.ts
and tests/issue-10090-python-prompt.test.ts. The latter uses fileURLToPath
to launch the real Python terminal in a checkout with spaces in its name.
