// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { linesOf } from "./helpers/python-interpreter.js";

it("loads time zone rules from the original distribution in a saved interpreter", async () => {
  const lines = await linesOf(`from datetime import datetime, timezone
from importlib.metadata import distribution
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones, reset_tzpath

reset_tzpath(())
dist = distribution("tzdata")
assert dist.read_text("RECORD")
assert "Europe/Berlin" in available_timezones()
berlin = ZoneInfo("Europe/Berlin")
for hour in (0, 1):
    instant = datetime(2025, 10, 26, hour, 30, tzinfo=timezone.utc)
    local = instant.astimezone(berlin)
    assert local.astimezone(timezone.utc) == instant
    print(local.isoformat(), local.fold)
print(datetime(2025, 1, 1, tzinfo=ZoneInfo("Asia/Kathmandu")).strftime("%z"))
try:
    ZoneInfo("Etc/NoSuchZone")
except ZoneInfoNotFoundError:
    print("missing")`);
  expect(lines).toEqual(["2025-10-26T02:30:00+02:00 0", "2025-10-26T02:30:00+01:00 1", "+0545", "missing"]);
}, 30000);
