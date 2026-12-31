// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { DirectoryWatches } from "../src/cli/directory-watches.js";

it("polls through an asynchronous watch error without resolving the graph in a tight loop", () => {
  let now = 0;
  const changed = vi.fn();
  const open = vi.fn((_dir: string, notify: () => void) =>
    Object.assign(new EventEmitter().on("change", notify), { close: vi.fn() }),
  );
  const watches = new DirectoryWatches(changed, open, () => now);
  const dirs = new Set(["src", "lib"]);
  watches.follow(dirs);
  const [first, other] = open.mock.results.map((result) => result.value);
  first.emit("error", new Error("EMFILE"));
  expect(first.close).toHaveBeenCalledOnce();
  expect(watches.polling).toBe(true);
  for (now = 500; now < 10_000; now += 500) watches.follow(dirs);
  expect(open).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenCalledOnce();
  other.emit("change");
  expect(changed).toHaveBeenCalledTimes(2);
  watches.follow(dirs);
  expect(open).toHaveBeenCalledTimes(3);
  expect(watches.polling).toBe(false);
  first.emit("error", new Error("late"));
  expect(watches.polling).toBe(false);
  watches.follow(new Set(["lib"]));
  expect(open.mock.results[2]!.value.close).toHaveBeenCalledOnce();
  expect(other.close).not.toHaveBeenCalled();
});

it("forgets a directory which failed to open when the import is removed", () => {
  const open = vi.fn(() => {
    throw new Error("watch limit");
  });
  const watches = new DirectoryWatches(vi.fn(), open);
  watches.subscribe("missing");
  watches.follow(new Set(["missing"]));
  expect(open).toHaveBeenCalledOnce();
  expect(watches.polling).toBe(true);
  watches.follow(new Set());
  expect(watches.polling).toBe(false);
});
