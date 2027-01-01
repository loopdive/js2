---
id: 10840
title: "Python AOT: compile socket.py over private guest descriptors"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10417, 10819, 10623]
---

## Problem

The original socket module needs _socket, including its constants and
descriptor operations. The missing import prevents discovery of tests
that use sockets directly or through other standard libraries.

## Approach

Use the pinned socket.py, the guest's WASI constants and the evaluator's
private descriptor table. Compare loopback traffic, error paths and
readiness against the CPython guest on both standalone backends.

## Implementation and verification

The generated socket.py is unchanged. The new _socket uses bounded pipes,
packet queues and the guest resolver compiled by Clang. It shares descriptor
allocation, duplication and close with posix. The resolver has no Wasm imports.
The exception hierarchy maps WASI errno values and preserves arguments set
by custom OSError constructors. Both generation checks and typecheck passed.

tests/issue-10840-python-socket.test.ts compares the public constants, address
conversion, refusal, TCP, UDP, poll, selectors, wrappers and error constructors
against guest output on Linear and WasmGC. The pinned WASI ABI uses
AF_INET=1, SOCK_STREAM=6 and SOCK_DGRAM=5.

The original test.test_exception_hierarchy ran 16 tests on each backend.
The same 15 test IDs passed as in CPython 3.14.6 on WASI. The same Windows
translation case was skipped. This is an incomplete module. The strict
comparison also passed 400 executions across 28 complete modules per backend.
The 28 include test_bufio and test_errno.

The guest skips test_socket, test_select, test_selectors and test_socketserver
at module level. test_timeout skips its module setup. The direct evaluator
still needs enum.auto on the asyncio import path and time.sleep for selectors.
The endpoint model covers private IPv4 loopback, without host networking,
concurrent blocking waits, TLS or IPv6.
