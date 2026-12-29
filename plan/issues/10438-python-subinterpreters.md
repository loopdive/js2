---
id: 10438
title: "Python runtime: build CPython's subinterpreters and cross-interpreter queues and channels"
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10103, 10323, 10393, 10403]
depends_on: [10417]
---

## Problem

The CPython 3.14.6 WASI build omits _interpreters, _interpqueues and
_interpchannels. The guest already creates interpreters via the C API.
The Python standard library cannot use them. On the preceding Wasm and
ARM64 builds the official test__interpreters, test__interpchannels and
test_crossinterp modules skip on import. test_interpreters runs five
skipped cases and no successful cases.

## Implementation Plan

- Compile the three original C modules in scripts/cpython-interpreter/build.sh
  against the same headers and runtime as the other builtins. Keep the
  standard library sources, official tests and selection unchanged.
- Replace the duplicate declarations and registration rows in program.c
  with one list. Keep the guest's thread capabilities accurate. Running
  several interpreters sequentially does not require worker threads.
- Check independent execution state, exception propagation, communication
  and destruction using the packaged interpreter. Check previously passing
  cases and compare the affected official modules on Wasm and native
  ARM64 with -O3, including the C test extensions. Investigate any loss of
  a previous pass, traps or timeouts. Record new capability limits.
- Verify that rebuilding reproduces the shipped interpreter, that existing
  imports and exports remain available and that the packaged library only
  changes if the target configuration requires it.

## Findings during the first Wasm run

The first run loaded all three modules. In test__interpreters four
test classes store an integer interpreter ID in self.id. This shadowed
unittest's id method and aborted our result collector on a success.
Preserve callable custom IDs and use the case class's id method when
the instance stores data there. The upstream test source and all verdict
rules stay unchanged. Compare successful IDs including multiplicity.

The subinterpreter import test for a failing C initializer now runs and
needs _testsinglephase. Add it through the existing test-only source list
and verify the loaded initializers. Compare against both the preceding
five-extension measurement and a control with the same six extensions.

## Results on 2026-12-29

The CPython 3.14.6 runner selected all 492 official modules on both Wasm
and macOS ARM64 through js2 LLVM and Clang -O3. It used the eight verified
hashlib files and a 900 s limit per invocation. Compare successful IDs
including multiplicity against 57b9fd8d24562d with five test extensions.

| Per target | Previous | With subinterpreters |
| --- | ---: | ---: |
| Tests started | 35,555 | 35,966 |
| Successes | 32,361 | 32,753 |
| Failures | 0 | 3 |
| Errors | 117 | 175 |
| Skipped modules | 154 | 151 |

All previous successes remain. With the same six C test extensions,
21 modules covering every changed row gain 384 successes on both targets
(4,105 to 4,489). On the preceding runtime adding _testsinglephase alone
takes 4,097 to 4,105, seven in test_import and one in test_capi.
The four interpreter modules now pass 353 cases between them. The 58
additional errors involve starting threads. Two assertions expect working
threads and one expects an isolated interpreter to reject os.execl before
it reaches the absent execv. Both full reports remain red. test_hmac
passes 142 of 145 on each target, with three 8 GiB resource skips.

The regular programs gave identical output on both targets. All 35
focused project tests passed. Rebuilding reproduced the regular and test
interpreters, library archive and six extensions byte for byte. The
regular interpreter grew from 10,986,203 to 11,035,052 bytes. The library,
three imports and 4,083 export names and kinds are unchanged. The indirect
function table minimum grows by 82 slots. For existing C module imports
and a zlib round trip, 20 alternating pairs after two warmup pairs measured
median thread CPU time of 170.4 ms before and 173.2 ms after. The ranges
overlap (151.5 to 184.6 ms and 161.0 to 223.0 ms).

The independent review found a wording issue about socket ownership.
Document that all interpreters in a WASI guest share its network state.
