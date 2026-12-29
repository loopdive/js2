---
id: 10417
title: "Python runtime: support local IPv4 connections in CPython's socket and SSL modules"
status: done
created: 2026-12-28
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

### Follow-up from the first guest run

The TCP implementation raised test_ssl from 72 to 87 passes on Wasm.
The remaining 92 errors comprised 90 attempts to start threads, a missing
recvfrom method and a failed attempt to create a UDP socket before checking
TLS rejection. Provide CPython's sendto and recvfrom interfaces, a bounded
UDP receive queue with source addresses and datagram boundaries, and a
separate UDP port namespace. Check the actual message exchange, peeking
and truncation as well as CPython's rejection of TLS on datagrams.

## Implementation

- Keep CPython's socketmodule.c and Lib/socket.py, including its
  socketpair fallback. The build makes the missing declarations available
  to both CPython and guest C extensions. It takes the netdb declarations
  from SDK 29, with the C accessor for h_errno. Changing a generated
  header invalidates the cached build through pyconfig.h while preserving
  the upstream Makefile dependencies.
- Keep the guest port list in loopback.c and datagram buffers in
  datagrams.c. TCP uses one existing pipe buffer per direction. The open
  file table owns the socket until its last descriptor closes, including
  descriptors produced by dup and renumber. Polling, positional I/O errors
  and file metadata use that same table.
- Isolate address parsing and service names in resolver.c. Only loopback
  peers inside the interpreter are reachable. Numeric addresses elsewhere
  can be parsed but connection and send operations reject them. The Wasm
  imports are unchanged. The only three services remain the wall clock,
  the monotonic clock and the random source.
- Use OpenSSL's descriptor BIO in ssl-fd.h with BIO_NOCLOSE. CPython
  retains ownership. The original MemoryBIO path and TLS verification
  are unchanged. There are no changes to upstream tests or test selection.

## Review and regressions

The independent review identified a blocking TLS retry after a refused
connect_ex. A bounded Wasm probe reproduced the hang. The descriptor BIO
now treats ENOTCONN as final for synchronous guest connections. Both
the original blocking probe and a direct handshake on an unconnected
socket returned ENOTCONN. The regression uses nonblocking mode so a
future retry bug reports an error instead of stalling the suite.

The review also found that shared UDP ports could lose a packet for an
earlier receiver, WAITALL could consume a partial read with the writer
open, and a C extension could not free a detached resolver sublist.
The first two failed under the original local implementation and passed
after peer-aware delivery and a read preflight. Resolver results now have
independent allocations. A new Clang-built extension detaches and frees
the second result before using the first to connect a Python-owned
socket. The tests also exercise descriptor exhaustion during accept.

A second review reproduced an infinite TLS retry when os.set_blocking
on a duplicate changed the shared descriptor flags. The original socket
still reported a blocking timeout. The probe exceeded 14 seconds before
the fix. PySSL_select now reads F_GETFL before retrying. The same probe
returns SSLWantReadError and the peer receives the TLS record header.

## Result, 2026-12-29

On Wasm and native macOS ARM64 with Clang -O3, the original CPython
3.14.6 test_ssl cases now pass 89 of 196, up from 72. Both targets
passed the same 17 additional test IDs and lost none. The 90 errors
all report an attempt to start a thread. The upstream network resource
checks for test_timeout_connect_ex and test_site's license URL skip
when the hosts are unreachable. CPython still skips test_socket and
test_select on WASI. test_hmac passes 142 of 145 on both targets. The
three skipped cases require at least 8 GiB.

The regular build produced identical output on Wasm and ARM64 for a
guest C extension connecting a Python socket, datagram delivery, partial
reads, a verified TLS 1.3 exchange, hostname rejection and both retry
regressions. All 31 focused project tests passed. The two build paths
reproduced the regular and test interpreters byte for byte. Of the 548
library entries only the guest sysconfig changed. All 4,067 original
exports remain, with 16 more operations and no new imports.

The IR and native backends are unchanged. The native executable runs
the same embedded C interpreter. External networking, IPv6 transport
and parallel guest threads remain outside this issue.
