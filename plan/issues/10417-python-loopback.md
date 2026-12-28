---
id: 10417
title: "Python runtime: support local TCP connections in CPython's socket and SSL modules"
status: in-progress
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10403, 10413, 10393]
depends_on: [10415]
---

## Problem

The 2026-12-28 CPython 3.14.6 run at 4ce0c0c23d5f44 with five test
extensions reached 72 successes and 108 errors in 196 test_ssl cases on
each target. Every error arose while constructing a socket. test_site
also failed on missing getaddrinfo. WASI Preview 1 does not provide a
guest network stack. The interpreter already has isolated descriptors
and pipes and uses OpenSSL memory BIOs.

## Implementation Plan

- Compile the original socketmodule.c against the local IPv4 stream
  operations implemented in scripts/cpython-interpreter. Resolve local
  names and numeric addresses inside the guest. Keep the existing WASI
  platform and thread settings, with no host networking or DNS imports.
- Use the existing open file table in files.c, including duplication and
  renumbering. Reuse pipe buffers and readiness logic for both directions
  of a connection. Implement bind, listen, connect, accept, nonblocking I/O,
  descriptor flags, shutdown and last-close cleanup in the guest.
- Attach OpenSSL to guest descriptors using a non-owning BIO. Retain the
  memory path and certificate checks. Exercise real request and response
  traffic and the failure paths for unattached descriptors and remote hosts.
- Compare unmodified upstream tests on Wasm and native ARM64 with -O3.
  Record changed passing cases, remaining failures and skips. Exercise
  local TLS with a verified certificate and check that pipes still work.
  Verify the guest import surface and regular and test builds.
