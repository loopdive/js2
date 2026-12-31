// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9407: an `if` with a rare arm branches on a null, and does what it does without the mark. */
import { describe, expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { emitBinary } from "../src/emit/binary.js";
import { inspectWasmCode } from "../src/emit/branch-hints.js";
import { OP } from "../src/emit/opcodes.js";
import { i32Const as n, localGet as get, localSet as set } from "../src/runtime/wasmgc/values/emit-idioms.js";
import type { BlockType, RareArm } from "../src/wasm/model/instructions.js";
import { rewriteChildren, walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralToGc } from "../src/wasm/physical/neutral-to-gc.js";
import { checkArrays } from "./helpers/array-claims.js";
import { binaryOf, check } from "./helpers/sealed-programs.js";
import { type Backend, emitGc, instantiate, neutralModule } from "./helpers/neutral-programs.js";

const I32: BlockType = { kind: "val", type: { kind: "i32" } };
const EMPTY: BlockType = { kind: "empty" };
const [INPUT, LOG, FUEL] = [0, 1, 2];

/** A small generator, so that a failure names its seed. */
const randomOf = (seed: number) => (below: number) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >> 8) % below;
};

/** A random body whose branches go to every open label, out of conditions and of both arms. `labels` tells which are loops. */
function randomBody(random: (below: number) => number) {
  let step = 0;
  const note = (): NeutralInstr[] => [get(LOG), n(31), { op: "i32.mul" }, n(++step), { op: "i32.add" }, set(LOG)];
  const bit = (): NeutralInstr[] => [get(INPUT), n(random(6)), { op: "i32.shr_u" }, n(1), { op: "i32.and" }];
  /** Each branch spends fuel, so a loop ends. */
  const hasFuel: readonly NeutralInstr[] = [
    get(FUEL),
    n(1),
    { op: "i32.sub" },
    { op: "local.tee", index: FUEL },
    n(0),
    { op: "i32.gt_s" },
  ];
  const leave = (labels: readonly BlockType[]): NeutralInstr[] => {
    const depth = random(labels.length);
    if (labels[depth]!.kind === "empty" && random(2)) return [...hasFuel, { op: "br_if", depth }];
    const value = labels[depth]!.kind === "val" ? [n(random(9))] : [];
    const away: NeutralInstr = { op: "br", depth: depth + 1 };
    return [...hasFuel, { op: "if", blockType: EMPTY, then: [...value, away] }];
  };
  const table = (labels: readonly BlockType[]): NeutralInstr[] => {
    const open = labels.flatMap((label, depth) => (label.kind === "empty" ? [depth + 1] : []));
    if (open.length < 2) return note();
    const jump: NeutralInstr = { op: "br_table", targets: open.slice(1), defaultDepth: open[0]! };
    return [...hasFuel, { op: "if", blockType: EMPTY, then: [get(FUEL), jump] }];
  };
  const statements = (labels: readonly BlockType[], size: number): NeutralInstr[] =>
    Array.from({ length: 1 + random(3) }, () => statement(labels, size - 1)).flat();
  const value = (labels: readonly BlockType[], size: number): NeutralInstr[] =>
    size > 0 && random(3) ? choice(I32, labels, size) : bit();
  const choice = (blockType: BlockType, labels: readonly BlockType[], size: number): NeutralInstr[] => {
    const arm = (): NeutralInstr[] => {
      const inside = [blockType, blockType, ...labels];
      const body = statements(inside, size);
      return blockType.kind === "val" ? [...body, n(random(2))] : body;
    };
    const rare = (["then", "else"] as const)[random(2)]!;
    const condition = random(2)
      ? [
          {
            op: "block",
            blockType: I32,
            body: [...statements([I32, blockType, ...labels], size - 1), ...bit()],
          } as const,
        ]
      : value([blockType, ...labels], size - 1);
    const isOneArmed = blockType.kind === "empty" && random(2) === 1;
    const [then, otherwise] = [arm(), isOneArmed ? undefined : arm()];
    return [{ op: "block", blockType, body: [...condition, { op: "if", blockType, then, else: otherwise, rare }] }];
  };
  const statement = (labels: readonly BlockType[], size: number): NeutralInstr[] => {
    if (size <= 0) return note();
    switch (random(7)) {
      case 0:
        return leave(labels);
      case 1:
        return table(labels);
      case 2:
        return [{ op: "loop", blockType: EMPTY, body: statements([EMPTY, ...labels], size) }];
      case 3:
        return [...value(labels, size), get(LOG), { op: "i32.add" }, set(LOG)];
      default:
        return [...note(), ...choice(EMPTY, labels, size)];
    }
  };
  return (): NeutralInstr[] => [...statements([I32], 5), get(LOG)];
}

/** What the module gives for every input. */
function answers(body: NeutralInstr[], backend: Backend = "wasmgc"): readonly number[] {
  const mod = neutralModule();
  const i32 = { kind: "i32" } as const;
  mod.types.push({ kind: "func", params: [i32], results: [i32] });
  const locals = [
    { name: "log", type: i32 },
    { name: "fuel", type: i32 },
  ];
  mod.functions.push({ name: "run", typeIdx: 0, exported: true, locals, body: [n(9), set(FUEL), ...body] });
  mod.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  const binary = backend === "linear" ? emitBinary(lowerToLinearMemory(mod)) : emitGc(mod);
  const exports = instantiate(binary);
  return Array.from({ length: 64 }, (_, input) => (exports.run as (input: number) => number)(input));
}

const unmarked = (body: NeutralInstr[]): NeutralInstr[] =>
  body.map((instr) => {
    const inner = rewriteChildren(instr, unmarked);
    return inner.op === "if" ? { ...inner, rare: undefined } : inner;
  });
const nullBranches = (body: NeutralInstr[]): number => {
  let count = 0;
  walkInstructions(neutralToGc(body), ({ op }) => void (count += op === "br_on_non_null" ? 1 : 0));
  return count;
};

describe("#9407 the form of a rare arm", () => {
  it.each(["then", "else"] as RareArm[])("branches on a null where %s is rare", (rare) => {
    const choose: NeutralInstr = { op: "if", blockType: I32, then: [n(7)], else: [n(8)], rare };
    const body: NeutralInstr[] = [{ op: "block", blockType: I32, body: [get(INPUT), choose] }];
    expect(nullBranches(body)).toBe(1);
    expect(nullBranches(unmarked(body))).toBe(0);
    expect(answers(body).slice(0, 3)).toEqual([8, 7, 7]);
  });

  it("keeps the target of a handler that a rare arm stands inside or holds", () => {
    const caught = (body: NeutralInstr[], depth: number): NeutralInstr => ({
      op: "try_table",
      blockType: EMPTY,
      body,
      catches: [{ kind: "catch_all", depth }],
    });
    const condition: NeutralInstr[] = [caught([], 0), get(INPUT)];
    const arm = (value: number): NeutralInstr[] => [caught([], 1), n(value), set(LOG)];
    const choose: NeutralInstr = { op: "if", blockType: EMPTY, then: arm(5), else: arm(6), rare: "else" };
    const body: NeutralInstr[] = [
      { op: "block", blockType: EMPTY, body: [{ op: "block", blockType: EMPTY, body: [...condition, choose] }] },
      get(LOG),
    ];
    expect(answers(body).slice(0, 2)).toEqual([6, 5]);
  });

  it("does what the unmarked program does", () => {
    let marked = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const body = randomBody(randomOf(seed))();
      marked += nullBranches(body);
      const expected = answers(unmarked(body));
      expect(answers(body), `seed ${seed}`).toEqual(expected);
      expect(answers(body, "linear"), `seed ${seed} in linear memory`).toEqual(expected);
    }
    expect(marked).toBeGreaterThan(1000);
  });
});

const V = `
var out = [];
function show(x) { return x === 0 && 1 / x < 0 ? "-0" : String(x); }
function V(n) { this.a = new Array(n); for (var i = 0; i < n; i++) if (i % 4 !== 3) this.a[i] = i - 1.5; }
V.prototype.sum = function (from, n, w) { var a = this.a, s = 0; while (--n >= 0) { s += a[from++] * w; } return s; };
V.prototype.smooth = function (at, n, c) { var a = this.a, last = a[at - 1]; for (var k = 0; k < n; k++) { last = a[at] = (a[at] + last + a[++at]) * c; } return last; };
V.prototype.digits = function (i, x, w, j, c, n) { var a = this.a, b = w.a, l = x & 0x3fff, h = x >> 14; while (--n >= 0) { var p = a[i] & 0x3fff, q = a[i++] >> 14, m = h * p + q * l; p = l * p + ((m & 0x3fff) << 14) + b[j] + c; c = (p >> 28) + (m >> 14) + h * q; b[j++] = p & 0xfffffff; } return c; };
V.prototype.all = function () { var s = this.a.length + ":"; for (var i = -1; i <= this.a.length; i++) s += show(this.a[i]) + ","; return s; };
`;
const same = async (body: string): Promise<void> => {
  const source = `${V} function test() { var v, w; ${body} return out.join("\\n"); }`;
  expect(checkArrays(`${source}\ntest();`).ofNumbers).not.toEqual([]);
  await check(source, ["V"]);
};

/** More of them for a longer comparison by hand. */
const SEEDS = Number(process.env.RARE_ARM_SEEDS ?? 5);

describe("#9407 arrays of numbers whose rare paths stand apart", { timeout: 1_200_000 }, () => {
  it("branches on a null in front of them", async () => {
    const binary = await binaryOf(`${V} var v = new V(4); function test() { return v.sum(0, 4, 2); }`, "real");
    const methods = inspectWasmCode(binary, true).functions.filter(({ name }) => /closure_\d+$/.test(name));
    expect(methods.filter(({ opcodes }) => opcodes.includes(OP.br_on_non_null)).length).toBeGreaterThan(0);
  });

  const starts = ["0", "1", "-2", "-0", "1.5", "NaN", "6", "40", "8388606", "4294967295", "1e300"];
  it("reads and writes from every start, across holes and the end", () =>
    same(
      starts
        .map(
          (at) =>
            `v = new V(9); out.push(show(v.sum(${at}, 12, 0.5)), show(v.smooth(${at}, 5, 0.25)), ${at} > 1e6 ? "" : v.all());`,
        )
        .join("\n"),
    ));
  it("takes digits past int32, fractions, holes and other values", () =>
    same(
      ["0", "268435455", "-1", "4294967301.5", "1e15", "NaN", "Infinity", "undefined", "null", "'12'", "true"]
        .map(
          (x) =>
            `v = new V(7); w = new V(3); v.a[2] = 2147483648; v.a[4] = -4294967297.5; v.a[5] = -0; out.push(show(v.digits(0, ${x}, w, 1, 0, 8)), w.all());`,
        )
        .join("\n"),
    ));
  it.each([
    "function* give(v, i) { for (;;) { var x = v.a[i]; v.a[i++] = 7; yield x; if (i > 11) return x; } } v = new V(5); for (var x of give(v, -1)) out.push(show(x));",
    "function many() { var s = 0; for (var i = 0; i < arguments.length; i++) { v.a[arguments[i]] = i; s += v.a[arguments[i]]; } return s; } v = new V(5); out.push(show(many(0, 4, 5, 90, -1, 0.5)), v.all());",
    "v = new V(5); var f = v.sum; out.push(show(f.call(v, 0, 3, 1)), show(f.apply(v, [1, 2])));",
    "v = new V(5); var f = v.sum, bad = [{}, 5]; for (var i = 0; i < 2; i++) try { out.push(show(f.call(bad[i], 0, 2, 1))); } catch (e) { out.push(e instanceof TypeError); }",
    "v = new V(5); try { v.a[1] = (function () { throw 5; })(); } catch (e) { out.push(e + v.all()); } finally { v.a[7] = 1; }",
    "v = new V(5); v.a = null; try { out.push(v.sum(0, 1, 1)); } catch (e) { out.push(e instanceof TypeError); }",
    "v = new V(5); var f = function (g, n) { return g(n); }; out.push(f(function (n) { v.a[n] = n; return v.a[n + 1] + v.a[n]; }, 2));",
  ])("keeps %s", (body) => same(body));

  it("leaves arms by every kind of jump, and through a generator", () =>
    same(`
      function find(a, from) { outer: for (var i = from; i < 12; i++) { for (var j = 0; j < 3; j++) { if (a[i + j] === undefined) continue outer; if (a[i * j] > 4) break outer; if (a[j] + a[i] > 9) return i * 100 + j; } } return i; }
      function thrower(a, i) { for (;;) { try { if (a[i] === undefined) throw a[i - 1]; a[i] = a[i] * 2; i++; } catch (e) { a[i] = 5; return e; } finally { a[0] += 1; if (i > 8) break; } } return "end"; }
      function nested(a, i) { return a[a[a[i] | 0] | 0] = a[a[i + 1] = a[i + 20] | 0]; }
      function* give(a) { var s = 0; try { for (var i = -1; i < 9; i++) { s += yield a[i]; a[i] = s; if (a[i + 2] === undefined) a[i + 2] = yield "hole"; } } catch (e) { a[12] = 3; yield a[12]; } finally { a[1] = yield a[0]; } return a[1]; }
      for (var i = -2; i < 12; i++) { v = new V(10); out.push(find(v.a, i), show(thrower(v.a, i)), show(nested(v.a, i)), v.all()); }
      for (var how = 0; how < 3; how++) {
        v = new V(6); w = give(v.a);
        for (var k = 0, r = {}; k < 30 && !r.done; k++) { r = k === 7 && how === 1 ? w.throw(1) : k === 7 && how === 2 ? w.return(4) : w.next(k); out.push(show(r.value) + r.done); }
        out.push(v.all());
      }`));

  it("answers random programs as the engine does", async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = randomOf(seed * 7919);
      const pick = (values: readonly string[]) => values[random(values.length)]!;
      const key = () =>
        pick(["i", "i + 1", "i - 1", "j", "i * 0.5", "2 * i", "v.a.length", "n - i", "-i", "i++", "--j", "v.a[i]"]);
      const value = (): string =>
        pick([
          `v.a[${key()}]`,
          `w.a[${key()}]`,
          "i",
          "s",
          "0.1",
          "-0",
          "j * 3e9",
          `(v.a[${key()}] | 0)`,
          `(s >> ${random(9)})`,
        ]);
      const sum = () => `${value()} ${pick(["+", "-", "*"])} ${value()}`;
      const step = (): string =>
        pick([
          `v.a[${key()}] = ${sum()};`,
          `w.a[${key()}] = ${sum()};`,
          `s = ${sum()};`,
          `if (${value()} < ${value()}) { s = ${sum()}; } else v.a[${key()}] = ${value()};`,
          `if (i === ${random(9)}) continue;`,
          `try { if (i === 3) throw ${value()}; s -= 1; } catch (e) { s = e * 0.5; }`,
          "if (v.a.length > 60) v = new V(5);",
        ]);
      const loops = Array.from({ length: 5 }, (_, at) => {
        const steps = Array.from({ length: 4 }, step).join(" ");
        return `v = new V(${3 + random(9)}); w = new V(4); s = 0; j = ${random(6)}; for (var i = ${pick(["0", "-1", "0.5"])}, n = 14, k = 0; k < n; k++, i++) { ${steps} } out.push(${at} + ":" + show(s) + "|" + v.a.length + "|" + show(v.a[1]) + "|" + show(w.a[2]));`;
      });
      await same(`var s, j; ${loops.join("\n")}`);
    }
  });
});
