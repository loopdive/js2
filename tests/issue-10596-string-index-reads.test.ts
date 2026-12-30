// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("keeps virtual indices ahead of inherited data and getters on a String wrapper in the chain", async () => {
  await agreesWithNode(
    `
      function read(o, name) { return o[name]; }
      var hits = 0, parent = String.prototype, wrapper = new String("ab");
      var child = Object.create(wrapper);
      Object.defineProperty(parent, "0", {
        configurable: true, get: function () { hits++; return "wrong"; }
      });
      parent["01"] = "leading";
      parent["-0"] = "minus";
      parent["2"] = "outside";
      var out = [read(wrapper, "0"), read(child, "0"), read(child, "1"),
        read(child, "2"), read(child, "01"), read(wrapper, "-0"), read(wrapper, "length"), hits].join(":");
      delete parent["0"];
      delete parent["01"];
      delete parent["-0"];
      delete parent["2"];
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("observes root changes after named misses with both a primitive and a boxed receiver", async () => {
  await agreesWithNode(
    `
      function read(o) { return o.probe; }
      var root = Object.prototype, wrapper = new String("ab"), hits = 0;
      var out = String(read("ab")) + ":" + String(read(wrapper));
      root.probe = 12;
      out += ":" + read("ab") + ":" + read(wrapper);
      Object.defineProperty(root, "probe", {
        configurable: true, get: function () { "use strict"; hits++; return typeof this; }
      });
      out += ":" + read("ab") + ":" + read(wrapper) + ":" + hits;
      Object.defineProperty(wrapper, "probe", { value: 42, configurable: true });
      out += ":" + read(wrapper);
      delete wrapper.probe;
      delete root.probe;
      out += ":" + String(read(wrapper));
    `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("does not turn a method omitted by the String realm into an absent key", async () => {
  await abortsAtRunTime(
    `function read(o, key) { return o[key]; }
     var method = read(new String("ab"), "norm" + "alize");`,
    runnerOptions(),
    "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold",
  );
}, 180_000);
