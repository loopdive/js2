// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("observes deletion and redefinition on a partially modelled constructor", async () => {
  await agreesWithNode(
    `
    var TA = Object.getPrototypeOf(Int8Array);
    var out = typeof TA.of + "|" + typeof TA.from;
    out += "|" + delete TA.of;
    out += "|" + TA.hasOwnProperty("of") + "|" + delete TA.of;
    out += "|" + Object.getOwnPropertyDescriptor(TA, "of") + "|" + typeof TA.from;
    Object.defineProperty(TA, "of", {value: 42, configurable: true});
    out += "|" + TA.hasOwnProperty("of") + "|" + TA.of;
    out += "|" + delete Map.name;
    out += "|" + Map.hasOwnProperty("name") + "|" + Set.hasOwnProperty("name");
    out += "|" + delete Set.length;
    out += "|" + Set.hasOwnProperty("length") + "|" + Map.hasOwnProperty("length");
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300000);

it("does not transfer a seeded key to another incomplete singleton", async () => {
  await abortsAtRunTime(
    `
    var key = "is" + "View";
    var out = typeof ArrayBuffer.isView + "|" + Map.hasOwnProperty(key);
  `,
    runnerOptions(),
    undefined,
    freshRealmOut,
  );
}, 300000);
