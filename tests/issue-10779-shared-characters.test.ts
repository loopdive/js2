// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10779) A text of one ASCII character that is cut out of another is made once. Each program runs compiled and in Node. */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const EDGES = `"\\0a\\x7f\\x80\\xff\\u0100\\ud83d\\ude00"`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "each way to cut out a character, at the edges of ASCII": `var s = ${EDGES};
    function all(i) { return [s[i], s.charAt(i), s.at(i), s.slice(i, i + 1), s.substring(i + 1, i), s.substr(i, 1), s.split("")[i]]; }
    for (var i = 0; i < s.length; i++) print(all(i).map(function (c) { return c.length + ":" + c.charCodeAt(0); }).join());
    for (var c of s) print(c.length + ":" + c.codePointAt(0));`,
  "all characters twice": `var s = ""; for (var i = 0; i < 260; i++) s += String.fromCharCode(i);
    var wrong = 0; for (var n = 0; n < 2; n++) for (i = 0; i < 260; i++) {
      if (s[i] !== String.fromCharCode(i) || s.slice(i, i + 1).charCodeAt(0) !== i || s[i].length !== 1) wrong++; }
    print(wrong);`,
  "no character and two": `var s = "ab"; print(s.slice(1, 1).length); print(s.charAt(2).length); print(s[2]); print(s.slice(0, 2)); print(s.slice(-1));`,
  "comparisons with literals and with others": `var s = "(a(b"; print(s[0] === s[2]); print(s[0] === "("); print(s[0] === s[1]); print(s[1] < s[3]);
    switch (s[2]) { case "a": print("letter"); break; case "(": print("open"); }`,
  "keys of objects and Maps": `var s = "abca1", o = {}, m = new Map();
    for (var c of s) { o[c] = (o[c] || 0) + 1; m.set(c, (m.get(c) || 0) + 1); }
    print(JSON.stringify(o)); print(JSON.stringify([...m])); print(o.a); print(m.get("a")); print("b" in o); print([7, 8][s[4]]);`,
  "texts made of such characters": `var s = "xyz", t = ""; for (var i = s.length; i--; ) t += s[i]; print(t); print(s[0].concat(s[0])); print(s[1].repeat(3));
    print(s[2].padStart(3, s[0])); print(s[0].toUpperCase()); print(s[0]);`,
  "a text of parts and an object of a text": `function join(a, b) { return a + b; }
    var s = join("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bcccccccccccccccccccccccccccccccccccc");
    print(s[36]); print(s.slice(35, 36)); print(new String("pq")[1]); print("".slice.call(12345, 2, 3)); print("".charAt.call(["q"], 0));`,
};

describe("a character cut out of a text", () => {
  for (const [name, program] of Object.entries(PROGRAMS))
    it(name, () => printsAsNode(`${program} print("end");`, ["wasmgc", "linear"]), 60_000);

  it("comes from the table", async () => {
    const result = await compileAfterRpc(`var s = "ab"; if (s.slice(1) !== "b") throw 1;`, {
      ...runnerOptions(),
      emitWat: true,
    });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const get = watFunction(result.wat!, "native-realm:shared-characters:text");
    expect(get).toMatch(/array\.get/);
    expect(get).toMatch(/array\.set/);
  }, 60_000);
});
