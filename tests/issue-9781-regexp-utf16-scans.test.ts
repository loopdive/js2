// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";

const source = String.raw`
var out = "";
function check(re, text, start) {
  re.lastIndex = start;
  var m = re.exec(text);
  out += (m ? m.index + "," + m[0].length + "," + m[1] : "-") + "," + re.lastIndex + ";";
}
var pad = "abcdefghijklmnopqrstuvwxyz0123456789";
for (var n = 0; n <= 33; ++n) {
  var a = pad.slice(0,n);
  var s = ("雪" + a + "雪!雪?雪").slice(1,-1);
  check(/雪/g,s,0);
  check(/雪/g,s,n+1);
  check(/雪/g,s,s.length+1);
  check(/雪/y,s,0);
  check(/雪/y,s,n);
  check(/雪\?/g,s,0);
  check(/^([^雪]*)雪/g,s,0);
  check(/^([^雪]*)雪/g,a,0);
  check(/([^雪]*)雪\?/g,s,1);
  check(/([^雪]*)a/g,s,0);
  check(/[^雪]*雪|!/g,s,0);
  check(/\x00/g,a + "\0",0);
  check(/[^\uffff]*\uffff/g,a + "\uffff",0);
  check(/\ude00/g,a + "😀",0);
  check(/雪/g,a + "\u00ea",0);
}
`;
describe("#9781 RegExp UTF-16 scans", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, { timeout: 120_000 }, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
  it("emits eight-lane comparisons for searches and delimiter runs", { timeout: 120_000 }, async () => {
    for (const expr of ["/雪/", "/^[^雪]*雪/"]) {
      const { wat, errors } = await compileAfterRpc(
        "export function check(s:string):boolean{return " + expr + ".test(s)}",
        { ir: true, target: "linear", sourceMap: false, optimize: false, emitWat: true },
      );
      expect(errors.filter((e) => e.severity === "error")).toEqual([]);
      expect(wat).toContain("i16x8.bitmask");
    }
  });
});
