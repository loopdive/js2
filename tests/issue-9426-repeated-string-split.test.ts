// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9426) A string that is split by the same separator again keeps its pieces; every result is still its own array.
// The searches look at several places in one pass.
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { calledIntrinsic } from "../src/ir/core/node-questions.js";
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import {
  compilePreparedBenchmark,
  type PreparedBenchmarkTarget,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";

const repeatedSearch = (second: string) => `
  const texts = ["ax", "bx", "xx", "miss"];
  const needle = "x";
  let total = 0;
  for (let i = 0; i < 12; i++) {
    const text = texts[i % 4];
    if (text.includes(needle)) total++;
    total = total * 3 + ${second};
  }
  return total;`;

const sameSearch = repeatedSearch("text.indexOf(needle)");
const laterSearch = repeatedSearch("text.indexOf(needle, 1)");
const otherSearch = repeatedSearch('text.indexOf("a")');

it("shares only searches under matching string tests with identical operands", () => {
  const count = (body: string, units: number) => {
    const source = `export function run() { ${body} }`;
    const run = finalIr("search.js", source).ir.functions.find(({ name }) => name === "run")!;
    const calls = functionContents(run).ofKind("call").map(calledIntrinsic);
    const direct = calls.filter((name) => name === "js.object.string-index-of-unit").length;
    expect(direct).toBe(units);
    return direct + calls.filter((name) => name === "js.object.string-index-of").length;
  };
  expect(count(sameSearch, 1)).toBe(1);
  expect(count(laterSearch, 1)).toBe(2);
  expect(count(otherSearch, 2)).toBe(2);
});

/** Programs that answer with a number, which has to be the one Node computes. */
const PROGRAMS: Readonly<Record<string, string>> = {
  "a position after a membership test": sameSearch,
  "another starting position": laterSearch,
  "another needle": otherSearch,
  "another receiver": repeatedSearch("texts[(i + 1) % 4].indexOf(needle)"),
  "an earlier branch may be skipped": sameSearch.replace("if (text.includes", "if (i % 3 && text.includes"),
  "a custom method still runs": `
    let calls = 0;
    const custom = { includes() { calls++; return true; }, indexOf() { calls++; return 8; } };
    const texts = ["ax", custom, "miss"];
    const needle = "x";
    let sum = 0;
    for (let i = 0; i < 6; i++) {
      const text = texts[i % 3];
      if (text.includes(needle)) sum++;
      sum = 3 * sum + text.indexOf(needle);
    }
    return sum + 10000 * calls;`,
  "a result is its own array": `
    var text = "a,b,c", sum = 0;
    for (var i = 0; i < 6; i++) {
      var parts = text.split(",");
      sum = sum * 3 + parts.length;
      parts[1] = "longer"; parts.push("d"); parts.length = 2 + (i % 3);
      sum += parts[1].length + parts.length;
    }
    return sum;`,
  "the kept pieces belong to one separator": `
    var text = "a,b;c,d;e", separators = [",", ";", ",", ",", ",", ";", ";", ";", "", "", "", "x", "x", "x"], sum = 0;
    for (var i = 0; i < separators.length; i++) {
      var parts = text.split(separators[i]);
      sum = (sum * 31 + parts.length * 7 + parts[parts.length - 1].length) % 1000003;
    }
    return sum;`,
  "a limit takes the first pieces only": `
    var text = "a,bb,ccc,dddd", limits = [2, 2, 2, 9, 9, 9, 1, 4, 3, 0, 5, undefined, -1, 2], sum = 0;
    for (var i = 0; i < limits.length; i++) {
      var parts = text.split(",", limits[i]);
      sum = (sum * 31 + parts.length * 7 + (parts.length ? parts[parts.length - 1].length : 5)) % 1000003;
    }
    return sum;`,
  "pieces are split again and are keys": `
    var text = "k=1&key=22&k=333", found = {}, sum = 0;
    for (var i = 0; i < 5; i++) {
      var fields = text.split("&");
      for (var j = 0; j < fields.length; j++) {
        var pair = fields[j].split("=");
        found[pair[0]] = (found[pair[0]] || 0) + Number(pair[1]);
        if (pair[0] === "key") sum++;
      }
    }
    return found.k * 100 + found.key + sum;`,
  "many pieces, and strings made at run time": `
    var many = "x,".repeat(150), sum = 0;
    for (var i = 0; i < 4; i++) sum += many.split(",").length + ("p" + i + "-q").split("-")[0].charCodeAt(1);
    var rope = "left" + many.length + ",right";
    for (var j = 0; j < 4; j++) sum += rope.split(",")[1].length + rope.split(",")[0].length;
    return sum;`,
  "searches of every length and place": `
    var sum = 0;
    for (var size = 0; size < 14; size++)
      for (var at = 0; at <= size; at++) {
        var text = "#ab".substring(1, 1) + "aab".repeat(5).substring(0, at) + "xy" + "x".repeat(size - at);
        var view = ("--" + text).substring(2);
        for (var from = 0; from < 3; from++)
          sum = (sum * 31 + view.indexOf("xy", from) + 2 * view.indexOf("xx", from) + 3 * view.indexOf("b", from)
            + 5 * view.indexOf("", from) + (view.includes("axy") ? 7 : 0) + view.lastIndexOf("x") + 9) % 1000003;
      }
    return sum;`,
  "affixes and parts of views": `
    var view = ("[The quick fox]" + "").substring(1, 14), sum = 0;
    for (var at = 0; at < 14; at++)
      sum = sum * 2 + (view.startsWith("quick", at) ? 1 : 0) + (view.endsWith("quick", at) ? 1 : 0)
        + view.substring(at, 13 - at).length + view.repeat(at % 3).length;
    return sum;`,
};

/** Splits before `run` is called, which may happen while the program is compiled. */
const TOP_LEVEL = `
  var text = "ab,c,def", first = text.split(","), second = text.split(","), third = text.split(",");
  second[0] = "changed";`;
const AFTER_TOP_LEVEL = `
    var again = text.split(",");
    return first.length * 1000 + second[0].length * 100 + third[0].length * 10 + again[0].length;`;

/** The program of `topLevel` and a function `run` with the statements `body`. */
async function compiled(target: PreparedBenchmarkTarget, body: string, topLevel = ""): Promise<BufferSource> {
  const build = await compilePreparedBenchmark(
    typedEntryProgram(`${topLevel}\nexport function run() {${body}\n}`, [{ name: "run", arity: 0 }]),
    { target, optimizeLevel: 0 },
  );
  if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
  return build.binary as BufferSource;
}

describe.each<PreparedBenchmarkTarget>(["standalone", "linear"])("#9426 strings on %s", (target) => {
  const agreesWithNode = async (body: string, topLevel?: string) => {
    const { instance } = await WebAssembly.instantiate(await compiled(target, body, topLevel), {});
    const run = instance.exports.run as () => number;
    const expected = new Function((topLevel ?? "") + body)() as number;
    expect([run(), run()]).toEqual([expected, expected]);
  };
  it.each(Object.entries(PROGRAMS))("%s", (_name, body) => agreesWithNode(body));
  it("splits at the top level", () => agreesWithNode(AFTER_TOP_LEVEL, TOP_LEVEL));
});

/** A literal lasts as long as the program, and so does in linear memory what it ever referred to. */
describe("#9426 a literal does not fill linear memory", () => {
  it.each([
    ["with separators that take turns", `text.split(((i >> 1) & 1) ? "," : ";").length`],
    ["with separators made at run time", `text.split("b" + (i & 3)).length + text.split("" + (i & 1)).length`],
    ["with pieces that are split again", `text.split(";")[1].split(";")[0].split("").length`],
  ])("%s", async (_name, split) => {
    const program = binaryen.readBinary(
      (await compiled(
        "linear",
        `var n = 0; for (var i = 0; i < 20000; i++) n += ${split}; return n;`,
        `var text = "a,b;c1,d;e";`,
      )) as Uint8Array,
    );
    program.addMemoryExport("0", "memory");
    const { instance } = await WebAssembly.instantiate(program.emitBinary() as BufferSource, {});
    const { memory, run } = instance.exports as { memory: WebAssembly.Memory; run: () => number };
    const bytesAfter = (calls: number) => {
      for (let call = 0; call < calls; call++) run();
      return memory.buffer.byteLength;
    };
    const settled = bytesAfter(5);
    expect(bytesAfter(30)).toBe(settled);
  });
});
