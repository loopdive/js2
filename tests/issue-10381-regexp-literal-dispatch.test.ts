// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import {
  agreesWithNode,
  compileDeferredModule,
  freshRealmOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

// Cross two dispatch boundaries and leave a final single-entry group.
const literals = Array.from({ length: 129 }, (_, i) => `/(?<word>k${i})$/${i % 2 ? "gi" : "g"}`);
const factory = `function make() { return [${literals.join(",")}]; }`;

it("dispatches before constructing the matcher", async () => {
  const { wat } = await compileDeferredModule(`${factory} export function get(i: number) { return make()[i]; }`, {
    emitWat: true,
  });
  const body = watFunction(wat, "__regexp_create_matcher");
  expect(body).toContain("br_table");
  expect(body.indexOf("br_table")).toBeLessThan(body.indexOf("struct.new"));
});

for (const backend of ["wasmgc", "linear"] as const) {
  it(`selects every pattern, keeps captures and gives each literal fresh state on ${backend}`, async () => {
    const source = `${factory}
      var out = "", a = make(), b = make();
      for (var i = 0; i < a.length; i++) {
        var match = a[i].exec((i % 2 ? "K" : "k") + i);
        out += match.groups.word + ":" + a[i].lastIndex + "/" + b[i].lastIndex + ";";
      }`;
    await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
  });
}
