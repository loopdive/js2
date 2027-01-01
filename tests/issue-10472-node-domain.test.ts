// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { shippedModule } from "../src/node/library/shipped-modules.js";
import { commands } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

it("requires a system for either spelling of domain", () => {
  for (const id of ["domain", "node:domain"]) {
    expect(shippedModule(id, true)).toBe("domain");
    expect(shippedModule(id, false)).toBeUndefined();
  }
});

// Leave process implicit. Domain itself needs the command's exception capture callback.
const program = `
import domain, { create, Domain } from "node:domain";
import same from "domain";
import { EventEmitter } from "node:events";
import { stat } from "node:fs";
const enumerable = Function.call.bind(Object.prototype.propertyIsEnumerable);
const d = create();
const e = new EventEmitter();
d.add(e);
d.add(e);
console.log("member", same === domain, d instanceof Domain, d.members.length, e.domain === d, enumerable(e, "domain"));
d.remove(e);
console.log("removed", d.members.length, e.domain === d);
d.on("error", err => console.log("caught", err.message, err.domain === d, err.domainThrown, enumerable(err, "domain")));
d.intercept(value => console.log("intercept", value, domain.active === d))(null, 42);
d.run(() => {
  Promise.resolve().then(() => {
    console.log("promise", domain.active === d);
    setTimeout(() => {
      console.log("timer", domain.active === d);
      stat("missing-domain-file", () => {
        console.log("request", domain.active === d);
        throw new Error("from callback");
      });
    }, 1);
  });
});`;

it.each(["wasi", "linear"] as const)(
  "preserves the domain through callback failure on %s",
  async (target) => {
    const expected = execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" });
    expect(expected).toContain("member true true 1 true false\nremoved 0 false\nintercept 42 true");
    expect(expected).toContain("promise true\ntimer true\nrequest true\ncaught from callback true true false");
    const { binary } = await commands(program, {
      target,
      fileName: "main.mjs",
      ir: true,
      skipSemanticDiagnostics: true,
    });
    const result = await runWasiModule(binary, { args: ["main.mjs"] });
    expect(result).toEqual({ status: 0, out: expected, err: "" });
  },
  600_000,
);
