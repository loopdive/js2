// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10036) What a program cannot load, does not have or is never passed takes none of its objects out of sight.
import { describe, expect, it } from "vitest";
import { BACKENDS, compiled, keepsText, runs } from "./helpers/whole-program.js";

const SLOW = 120_000;
const MARK = "marked text";
const byBackend = (programs: Readonly<Record<string, string>>) =>
  BACKENDS.flatMap((backend) => Object.entries(programs).map(([name, code]) => [backend, name, code] as const));

/** Its method has a text that the module holds only where something can call the method. */
const BOX = `const box = { use() { return "${MARK}"; } }; if (Object.keys(box).length !== 1) throw "box";`;

const LEAVES_OUT: Readonly<Record<string, string>> = {
  "an import of a module that the program does not hold": `
    let host; import("node:diagnostics_channel").then((m) => { host = m; }, () => {});
    const publish = () => { if (host) host.publish(box); }; publish();`,
  "process beside such an import": `
    import("node:diagnostics_channel").catch(() => {});
    const host = typeof process === "object" && process ? process : {};
    if (typeof host.emitWarning === "function") host.emitWarning(box);`,
  "the second parameter of toJSON": `
    const value = { toJSON(key, context) { if (context) context.take(box); return key; } };
    if (JSON.stringify({ a: value }) !== '{"a":"a"}') throw 1;`,
  "a parameter of toString": `
    const value = { toString(context) { if (context) context.take(box); return "text"; } };
    if (value + "" !== "text" || [value].join() !== "text") throw 1;`,
};

const KEEPS: Readonly<Record<string, string>> = {
  "an import of the program itself": `
    export const take = (value) => value.use();
    import("./test.js").then((m) => { if (m.take(box) !== "${MARK}") throw 1; });`,
  "an import of a computed module": `
    export const take = (value) => value.use(); const names = ["./test", ".js"];
    import(names.join("")).then((m) => m.take(box));`,
  "the key that toJSON gets": `
    const value = { toJSON(key) { return key === "a" ? box.use() : 0; } };
    if (JSON.stringify({ a: value, b: value }) !== '{"a":"${MARK}","b":0}') throw 1;`,
  "what the program passes to toJSON itself": `
    const value = { toJSON(key, context) { return context ? context.take(box) : key; } };
    if (JSON.stringify([value]) !== '["0"]' || value.toJSON("", { take: (each) => each.use() }) !== "${MARK}") throw 1;`,
  "a method under a name that is computed": `
    const names = ["to", "JSON"]; const value = {}; value[names.join("")] = (key) => (key === "a" ? box.use() : 0);
    if (JSON.stringify({ a: value }) !== '{"a":"${MARK}"}') throw 1;`,
};

const goalOf = (code: string) => ({ scriptGoal: !code.includes("export ") });

describe("(#10036) packages stay in sight", () => {
  it.each(byBackend(LEAVES_OUT))(
    "%s: %s",
    async (backend, _name, code) => {
      const result = await compiled(BOX + code, backend, goalOf(code));
      expect(keepsText(result, backend, MARK)).toBe(false);
      runs(result.binary);
    },
    SLOW,
  );

  it.each(byBackend(KEEPS))(
    "%s keeps what needs it: %s",
    async (backend, _name, code) => {
      const result = await compiled(BOX + code, backend, goalOf(code));
      expect(keepsText(result, backend, MARK)).toBe(true);
      runs(result.binary);
    },
    SLOW,
  );
});
