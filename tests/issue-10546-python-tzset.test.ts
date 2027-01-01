// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

it("keeps the original slim wheel and installs historical system transitions", async () => {
  const lines = await linesOf(`from datetime import datetime, timezone
from importlib.resources import files
from pathlib import Path
from zoneinfo import ZoneInfo, reset_tzpath

root = Path('/usr/share/zoneinfo')
for key, instant in [('America/Nuuk', datetime(2023, 10, 29, 1, 0, 1)),
                     ('America/Scoresbysund', datetime(1982, 3, 28, 1))]:
    instant = instant.replace(tzinfo=timezone.utc)
    with files('tzdata.zoneinfo').joinpath(key).open('rb') as stream:
        expected = instant.astimezone(ZoneInfo.from_file(stream))
    actual = instant.astimezone(ZoneInfo(key))
    assert (actual.fold, actual.dst()) == (expected.fold, expected.dst())

reset_tzpath([root])
for key in ('America/New_York', 'Asia/Tehran'):
    system = (root / key).read_bytes()
    wheel = files('tzdata.zoneinfo').joinpath(key).read_bytes()
    assert system[:4] == wheel[:4] == b'TZif'
    assert int.from_bytes(system[32:36], 'big') > 0
    assert int.from_bytes(wheel[32:36], 'big') == 0
    with files('tzdata.zoneinfo').joinpath(key).open('rb') as stream:
        original = ZoneInfo.from_file(stream)
    for year in (1975, 2021, 2036):
        for month in (1, 7):
            dt = datetime(year, month, 1)
            assert original.utcoffset(dt) == ZoneInfo(key).utcoffset(dt)
    print(key)
assert (root / 'zone.tab').is_file()`);
  expect(lines).toEqual(["America/New_York", "Asia/Tehran"]);
}, 30000);

it("switches POSIX rules and returns to the guest's own UTC default", async () => {
  const lines = await linesOf(`import os, time
from datetime import datetime, timezone

def show(month):
    t = datetime(2024, month, 2, 12, tzinfo=timezone.utc).timestamp()
    local = time.localtime(t)
    assert time.mktime(local) == t
    print(local.tm_hour, local.tm_isdst, local.tm_gmtoff, local.tm_zone)

assert 'TZ' not in os.environ
show(1)
os.environ['TZ'] = 'EST5EDT,M3.2.0,M11.1.0'
time.tzset()
print(time.timezone, time.altzone, time.daylight, *time.tzname)
show(1)
show(7)
del os.environ['TZ']
time.tzset()
show(7)`);
  expect(lines).toEqual(["12 0 0 UTC", "18000 14400 1 EST EDT", "7 0 -18000 EST", "8 1 -14400 EDT", "12 0 0 UTC"]);
}, 30000);

it("uses the packaged TZif files for fractional offsets and a repeated half hour", async () => {
  const lines = await linesOf(`import os, time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

def check(name, dt):
    os.environ['TZ'] = name
    time.tzset()
    t = dt.timestamp()
    local = datetime.fromtimestamp(t)
    expected = dt.astimezone(ZoneInfo(name))
    assert local == expected.replace(tzinfo=None)
    assert local.fold == expected.fold and local.timestamp() == t
    print(local.isoformat(), local.fold, time.localtime(t).tm_gmtoff)

check('Asia/Kathmandu', datetime(2024, 1, 1, tzinfo=timezone.utc))
for h, m in [(14, 45), (15, 15)]:
    check('Australia/Lord_Howe', datetime(2024, 4, 6, h, m, tzinfo=timezone.utc))`);
  expect(lines).toEqual(["2024-01-01T05:45:00 0 20700", "2024-04-07T01:45:00 0 39600", "2024-04-07T01:45:00 1 37800"]);
}, 30000);

it("keeps local weekdays under recurring DST rules across Gregorian cycles", async () => {
  const lines = await linesOf(`import os, time
from datetime import datetime

os.environ['TZ'] = 'EST+05EDT,M3.2.0,M11.1.0'
time.tzset()
for year in (1612, 2012, 2412):
    dt = datetime(year, 3, 4, 23, 59, 59)
    t = dt.timestamp()
    assert time.localtime(t).tm_wday == dt.weekday()
    print(time.strftime('%w', time.localtime(t)), time.strftime('%w', time.localtime(t + 1)))`);
  expect(lines).toEqual(["0 1", "0 1", "0 1"]);
}, 30000);
