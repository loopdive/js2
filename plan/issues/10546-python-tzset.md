---
id: 10546
title: "Python runtime: support time.tzset and local timezone conversion"
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [10535]
---

## Problem

The guest can load zoneinfo from the packaged Python tzdata wheel. The
WASI libc has no local timezone tables, so CPython omits time.tzset.
The 3.14.6 suite reports 51 skip events explicitly requiring tzset.
Programs cannot select local time using TZ for datetime, mktime or
time.localtime.

## Implementation Plan

Use the original IANA localtime.c with the tzdata already inside the
guest. Verify the pinned archive before extracting any source, including
on a cache hit. Compile it with the same target and threading mode as
the guest and enable CPython's original time module in build.sh.
Keep the packaged default independent of the host timezone. Reuse the
build's existing source checks and feature handling.

Verify POSIX rules and named IANA zones, non-hour transitions, repeated
switches, unset TZ, round trips and independent guest instances.
Run the unchanged CPython time, datetime and related suites on Wasm
and native ARM64 -O3. Record new successes, losses, remaining skips and
cost. Keep the platform and all upstream skip rules intact.

The original datetimetester.py also reads /usr/share/zoneinfo directly.
The pinned wheel uses slim TZif files with zero transitions in the first
table. Build the IANA zic from the same verified source and compile the
wheel's tzdata.zi into the complete system format. Keep the original
wheel intact and share the path handling between packages and tests.
Check both data versions, real transitions, the default search path,
the independent package lookup and both targets. A Wasm experiment
with the full data gained twelve datetime tests.

## Initial result

The package links IANA tzcode 2026f against the original tzdata wheel.
The extracted localtime.c reduces the day count modulo seven before
converting to int. Otherwise POSIX rules extrapolated from TIME_T_MIN
can report Friday for Sunday even in 2012. A standalone C program on
ARM64 reproduced the problem. The new weekday regression in
tests/issue-10546-python-tzset.test.ts failed before the correction.
The build rejects a corrupt cached archive. Of the 1,181 library files
only the HAVE_WORKING_TZSET setting in sysconfig changed. The shared
guest_function helper now keeps the pipe and tzset declarations current
in a cached build.

The packaged Wasm interpreter passed 3,585 of 3,764 tests in twelve
unmodified CPython modules, up from 3,543. With pthreads and cache
writes, the same selection on Wasm and native ARM64 -O3 produced
identical rows, with 3,618 successes, 143 skip events and no errors.
All previous successes remained. The 42 extra passes cover datetime
(30), email (5), logging (4), strptime (2) and time (1). Both weekly
rollover tests now pass. The 26 historical tzdata comparisons in
test_zoneinfo still fail. Nine formerly skipped tests now reach a
different prerequisite, including the LHST spelling, a system zoneinfo
directory or a default zone other than UTC. The driver still exits 1.

The packaged reactor grew 10,136 bytes. After two warmups per build,
32 interleaved Wasm runs per build doing 5,000 localtime calls each
had medians of 56.3 ms before and 51.4 ms after. The initial shorter
run showed the opposite ordering under concurrent load. These
overlapping samples do not establish a speed change.

## System zone data

The default interpreter still uses the original wheel for ZoneInfo.
Switching its default search path to the dual-table files changed
summer-time inference or fold values in 13 zones. A regression for
America/Nuuk and America/Scoresbysund failed with that search path.
It passes with the original lookup and with the system files available
to applications that select them explicitly. The system copy uses the
upstream zic output without altering either table. Both the package
builder and the CPython runner now install library files through the
same method on RunningInterpreter.

The 1,181 existing files are byte-identical to the first tzset build.
The system directory adds 598 TZif files and six metadata files,
42,685 extra bytes compressed. A separate build reproduced both the
Wasm reactor and compressed library byte for byte. All 15 project tests
across three suites passed, as did type checking, formatting, lint and
all seven repository gates.

With current tzdata 2026.6 the same twelve unmodified modules in the
unthreaded package now report 6,105 successes out of 6,272 tests and
164 skip events. The 26 historical subtest failures remain visible.
Twelve previously skipped datetime tests now succeed. Discovery adds
2,508 further successes in dynamically generated ZoneInfoTest classes.
All prior successes remain. Count the new cases separately because
discovery changed.

The separate 2020.1 package has 594 zones. The same twelve modules
report 6,152 successes out of 6,314 with 164 skip events. The frozen
zoneinfo comparisons pass. One email test fails because that release
predates the Europe/Kyiv name. Neither result is a clean suite run.
