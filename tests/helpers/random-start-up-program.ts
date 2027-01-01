// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9658) Random programs of functions that are called where they stand, whose names functions inside use early and late. */

/** `withBlocks`: statements also stand in blocks, and names get their value behind their declaration more often. */
export function randomStartUpProgram(seed: number, withBlocks = false): string {
  let state = seed * 2654435761 + 1;
  const random = (count: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917) | 0;
    return (((state >>> 8) ^ (state >>> 20)) & 0xfffff) % count;
  };
  const pick = <T>(from: readonly T[]): T => from[random(from.length)]!;
  const NAMES = ["a", "b", "c", "K"];
  let count = 0;

  const value = (): string =>
    pick(["1", "2.5", "'t'", "undefined", "null", "new P(1)", "new P(new Q('q'))", "new Q(3)", "P", "Q", ...NAMES]);
  const use = (): string => {
    const name = pick(NAMES);
    return pick([
      `see(${name});`,
      `see(${name});`,
      `if (typeof ${name} === "function") try { see(${name}()); } catch (e) { see("no call"); }`,
      `if (${name} && ${name}.who) see(${name}.who());`,
      `see(new P(${name}).who());`,
      "if (later.length) see(later.pop()());",
    ]);
  };
  const store = (): string => {
    const name = pick(NAMES);
    return pick([
      `var ${name} = ${value()};`,
      `var ${name} = ${value()}, ${pick(NAMES)} = ${value()};`,
      `var ${name};`,
      `${name} = ${value()};`,
      `if (chance()) var ${name} = ${value()};`,
      `if (typeof ${name} === "undefined") ${name} = ${value()};`,
      `later.push(function () { return ${name}; });`,
      `later.push(function () { ${name} = ${value()}; return ${pick(NAMES)}; });`,
      `${pick(["P", "Q"])}.prototype.who = function () { return shown(this.x) + shown(${name}); };`,
      `${pick(["P", "Q"])}.prototype.who = function () { ${name} = this.x; return shown(${pick(NAMES)}); };`,
    ]);
  };
  const isolated = (depth: number): string => {
    const parameter = pick(["", "", pick(NAMES)]);
    const code = `function (${parameter}) { ${body(depth - 1)} ${pick(["", `return ${pick(NAMES)};`])} }`;
    return pick([
      `(${code})(${pick(["", value()])});`,
      `(${code})(${pick(["", value()])});`,
      `(${code}(${value()}));`,
      `!${code}();`,
      `(${code}).call(${pick(["this", "null"])}, ${value()});`,
      `var ${pick(NAMES)} = (${code})();`,
      `see((${code})());`,
    ]);
  };
  const statement = (depth: number): string => {
    const [turn, inner] = [`i${++count}`, (): string => (depth > 0 ? statement(depth - 1) : use())];
    const inBlock = (): string => `{ ${store()} ${inner()} ${store()} ${use()} }`;
    const late = (): string => {
      const name = `v${++count}`;
      const read = `later.push(function () { return ${name}; });`;
      return `var ${name}; ${pick([read, use(), `{ ${read} }`])} ${pick(["", `${pick(NAMES)} = `])}${name} = ${value()}; see(${name}); ${read}`;
    };
    return pick([
      use,
      use,
      store,
      store,
      store,
      () => (depth > 0 ? isolated(depth) : use()),
      () => (depth > 0 ? isolated(depth) : store()),
      () => `for (var ${turn} = 0; ${turn} < 2; ${turn}++) { ${store()} ${inner()} }`,
      () => `for (var ${pick(NAMES)} in { x: 1 }) { ${use()} }`,
      () => `try { ${inner()} if (chance()) throw ${value()}; } catch (${pick(["e", pick(NAMES)])}) { ${use()} }`,
      () => `{ let ${pick(NAMES)} = 7; ${use()} }`,
      ...(withBlocks ? [inBlock, inBlock, late, late] : []),
    ])();
  };
  function body(depth: number): string {
    const lines: string[] = [];
    for (let left = 3 + random(4); left > 0; left--) lines.push(statement(depth));
    if (random(3) === 0) lines.splice(random(lines.length), 0, "if (chance()) return;");
    if (random(2))
      lines.splice(random(lines.length), 0, `function ${pick(NAMES)}() { ${use()} return ${pick(NAMES)}; }`);
    return lines.join("\n  ");
  }
  const functions = Array.from({ length: 3 }, () => {
    const call = `(function () {\n  ${body(2)}\n})();`;
    return random(4) ? call : `try { ${call} } catch (e) { see(e); }`;
  });
  return `var out = "", rest = ${seed + 7}, depth = 0, later = [], a = "top", b, c = 5, K;
function P(x) { this.x = x; } function Q(s) { this.x = s; }
P.prototype.who = function () { return "p"; };
function chance() { rest = (rest * 75 + 74) % 65537; return rest % 3 === 0; }
function shown(v) { return typeof v === "object" && v ? (v instanceof P ? "P" : "Q") : typeof v === "function" ? "f" : String(v); }
function see(v) { if (++depth > 400) throw "deep"; out += shown(v) + ","; return v; }
${functions.join("\n")}
`;
}
