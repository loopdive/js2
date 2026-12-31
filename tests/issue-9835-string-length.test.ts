// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { checkAppendLimit } from "./helpers/append-limit.js";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

const join = `
function joinWords() {
  var text = "";
  for (var i = 0; i < arguments.length; i++) {
    var value = arguments[i];
    if (value) {
      text && (text += " / ");
      text += value;
    }
  }
  return text;
}
`;

const cases = [
  [
    "counts UTF-16 units, skips and separators",
    `
    return joinWords("", "𝕊", 0, "α", false, 150, "\\ud800").length + joinWords().length;
  `,
  ],
  [
    "keeps content for another caller",
    `
    const size = joinWords("aa",115).length;
    return size + (joinWords("aa","𝕊") === "aa / 𝕊" ? 7 : 0);
  `,
  ],
  [
    "performs conversions in order even when the first one yields empty text",
    `
    let log=0;
    const a={valueOf(){log=log*10+1;return ""}};
    const b={valueOf(){log=log*10+2;return "𝕊"}};
    return joinWords(a,b,13).length+log*100;
  `,
  ],
  [
    "preserves exceptions and stops at the throwing operand",
    `
    let log=0;
    const x={valueOf(){log++;throw new Error("x")}};
    const y={valueOf(){log+=100;return 3}};
    try{return joinWords("abc",x,y).length}catch(e){return log}
  `,
  ],
] as const;

describe.each(["standalone", "linear"] as const)("string length results on %s", (target) => {
  async function check(source: string, projected: boolean, prefer?: "compact") {
    const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
    const { values, binary } = await runProgram(program, ["run"], { target, prefer, preserveNames: true });
    expect(values).toEqual([expected(source)]);
    expect(binary.includes("joinWords$length")).toBe(projected);
  }
  it("throws before the next iteration when an append exceeds the native limit", async () => {
    await checkAppendLimit(target, "length");
  }, 60000);
  it.each(cases)("%s", async (_, body) => check(join + "export function run(){" + body + "}", true), 60000);
  it(
    "keeps a single version in compact mode",
    async () => check(join + 'export function run(){return joinWords("a","b").length}', false, "compact"),
    60000,
  );
  it(
    "keeps text when the call result is observed twice",
    async () =>
      check(
        join +
          `
   export function run(){const s=joinWords("a","b");return s.length+s.charCodeAt(1)}
 `,
        false,
      ),
    60000,
  );
  it(
    "declines observable intermediate prefixes",
    async () =>
      check(
        "let observed='';" +
          join.replace("text += value;", "text += value; observed = text;") +
          `
   export function run(){return joinWords("a","b").length+(observed==="a / b"?100:0)}
 `,
        false,
      ),
    60000,
  );
  it(
    "declines early string returns in the loop",
    async () =>
      check(
        join.replace("text += value;", "if (value === 'b') return 'early'; text += value;") +
          'export function run(){return joinWords("a","b").length}',
        false,
      ),
    60000,
  );
  it(
    "declines an accumulator read for its first character",
    async () =>
      check(
        join.replace("text += value;", "if (text.charAt(0) === 'a') text += '!'; text += value;") +
          `
   export function run(){return joinWords("a","b").length}
 `,
        false,
      ),
    60000,
  );
});
