// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("keeps the original getter receiver after an own data shadow is removed", async () => {
  await agreesWithNode(
    `
      function read(receiver) { return receiver.slotValue; }
      var parent = {}, calls = 0;
      Object.defineProperty(parent, "slotValue", { get: function () { calls++; return this.receiverValue; } });
      var child = Object.create(parent);
      child.receiverValue = 9;
      Object.defineProperty(child, "slotValue", {value: 7, configurable: true});
      var out = "" + read(child) + read(child);
      delete child.slotValue;
      out += ":" + read(child) + ":" + calls;
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);
