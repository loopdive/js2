#!/usr/bin/env bash
# Sourced by build.sh. Use the same TZif files as Python's zoneinfo.
verified_source tzcode2026f https://data.iana.org/time-zones/releases/tzcode2026f.tar.gz \
  sha256 5a18da01393679ef2559214dc687563f7f3d05691f6f58b7fbc0166f3e796cd6 localtime.c private.h tzfile.h zic.c LICENSE

cat >"$stage/tzdir.h" <<'EOF'
#define TZDIR "/python/lib/python3.14/tzdata/zoneinfo"
#define TZDEFAULT TZDIR "/UTC"
#ifdef __wasm_atomics__
#define THREAD_SAFE 1
#endif
EOF

# Build the host tool from the same verified release as localtime.c.
cat >"$stage/version.h" <<'EOF'
#define PKGVERSION "(js2) "
#define TZVERSION "2026f"
#define REPORT_BUGS_TO "tz@iana.org"
EOF
cc -O2 "$stage/zic.c" -o "$stage/zic"

# POSIX DST rules can map an ordinary date into a 400-year cycle near
# TIME_T_MIN. Reduce the wide day count before storing it in tm_wday (int).
sed -e 's/+ idays);$/+ idays) % DAYSPERWEEK;/' -e '/tmp->tm_wday %= DAYSPERWEEK;/d' \
  "$stage/localtime.c" >"$stage/tz-localtime.c"

# The guest has one identity. CPython reads the offset and name from struct tm.
compile "$stage/tz-localtime.c" -- -DHAVE_GETEUID=0 -DHAVE_GETRESUID=0 -DHAVE_MEMPCPY=1 \
  -DUSG_COMPAT=0 -DHAVE_TZNAME=0 -DNETBSD_INSPIRED=0
