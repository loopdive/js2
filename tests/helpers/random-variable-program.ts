// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9686) Random functions whose few variables hold numbers, objects and other values in turn, on many ways. */
const VARIABLES = ["a", "b", "c"];

export function randomVariableProgram(seed: number): string {
  let state = seed * 2654435761 + 1;
  const random = (count: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) | 0;
    return (((state >>> 8) ^ (state >>> 20)) & 0xfffff) % count;
  };
  const pick = <T>(from: readonly T[]): T => from[random(from.length)]!;
  const name = (): string => pick(VARIABLES);
  let count = 0;
  const value = (): string =>
    pick([
      () => String(random(5) - 1),
      () => "-0",
      () => `num(${name()}) + 1`,
      () => `num(${name()}) * 0.5`,
      () => `new P(num(${name()}))`,
      () => `at(${random(6)})`,
      () => `at(${random(6)}).x`,
      () => pick(["undefined", "null", `"s"`, "true", "f", "[1, 2]"]),
      name,
    ])();
  const statement = (depth: number, inLoop: boolean): string => {
    const block = (loops = inLoop): string =>
      `{ ${Array.from({ length: 1 + random(3) }, () => statement(depth - 1, loops)).join(" ")} }`;
    const leaf = [
      () => `${name()} = ${value()};`,
      () => `${name()} = ${value()};`,
      () => `show(${name()});`,
      () => `${name()} = ${name()}.x;`,
      () => `show(${name()} = ${value()});`,
      () => (inLoop ? `if (${name()}) ${pick(["break", "continue"])};` : `if (${name()} === 7) return;`),
    ];
    const compound = [
      () => `if (${name()}) ${block()} else ${block()}`,
      () => {
        const turn = `i${count++}`;
        return `for (var ${turn} = 0; ${turn} < 3; ${turn}++) ${block(true)}`;
      },
      () => `try ${block()} catch (e) ${block()}`,
      () => `try ${block()} finally ${block()}`,
      () =>
        `switch (${name()}) { case 1: ${statement(depth - 1, false)} case null: ${statement(depth - 1, false)} break; default: ${statement(depth - 1, false)} }`,
    ];
    return pick(depth > 0 && random(2) === 0 ? compound : leaf)();
  };
  const body = Array.from({ length: 6 }, () => statement(2, false)).join("\n  ");
  return `var out = [], held = [];
function P(x) { this.x = x; }
function at(i) { return held[i]; }
function num(v) { return typeof v === "number" ? v : 2; }
function show(v) { out.push(v === null ? "null" : v instanceof P ? "P" + num(v.x) : typeof v === "number" && v === 0 ? String(1 / v) : typeof v + (typeof v === "function" ? "" : v)); }
function f(a) {
  var b, c = 1;
  ${body}
  show(a); show(b); show(c);
}
function test() {
  held = [new P(1), null, new P(2.5), undefined, new P(0)];
  [0, 1, new P(3), "t", undefined, null].forEach(function (v) { try { f(v); } catch (e) { out.push(e instanceof TypeError ? "TypeError" : "other"); } });
  return out.join();
}`;
}
