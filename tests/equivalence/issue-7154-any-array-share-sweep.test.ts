// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7154: every name of one array sees every element added to it, whatever expression, call or property the array went
// through. The rows are generated, all of them are one module, and Node gives the right answers.
import { type Row, rowsAgreeWithNode } from "../helpers/rows-in-one-module.js";

interface Partner {
  /** Module-level declarations. */
  readonly top?: string;
  /** Declares the partner (absent for a fresh literal). */
  readonly setup: string;
  /** Declared type of the nested-assignment target `ys`. */
  readonly ysType: string;
  /** The partner expression wrapped below. */
  readonly leaf: string;
  /** The leaf where the wrapper itself does not strip `undefined`. */
  readonly nonNullLeaf: string;
  /** The partner's run-time array type, for the `as T` wrapper. */
  readonly under: string;
  /** Pushes through the source array after the share, and its read. */
  readonly after: string;
  readonly pushed: string;
  /** The share runs inside `function run(o: any)` called with the source. */
  readonly asParam?: boolean;
}

const NUM_SRC = "const n: number[] = []; n.push(1); ";
const NUM_AFTER = 'n.push(3); r += "|" + n.join(); ';
const viaAny = (setup: string, leaf: string, nonNullLeaf = leaf): Partner => ({
  setup: NUM_SRC + setup,
  ysType: "any[]",
  leaf,
  nonNullLeaf,
  under: "number[]",
  after: NUM_AFTER,
  pushed: "2",
});

const PARTNERS: Record<string, Partner> = {
  "number[]": {
    setup: NUM_SRC,
    ysType: "number[]",
    leaf: "n",
    nonNullLeaf: "n",
    under: "number[]",
    after: NUM_AFTER,
    pushed: "2",
  },
  "string[]": {
    setup: 'const n: string[] = []; n.push("a"); ',
    ysType: "string[]",
    leaf: "n",
    nonNullLeaf: "n",
    under: "string[]",
    after: 'n.push("c"); r += "|" + n.join(); ',
    pushed: '"b"',
  },
  "any[]": {
    setup: "const n: any[] = []; n.push(1); ",
    ysType: "any[]",
    leaf: "n",
    nonNullLeaf: "n",
    under: "any[]",
    after: 'n.push([3]); r += "|" + n.join(); ',
    pushed: '"s"',
  },
  "any[] | undefined": {
    setup: "function maybe(): any[] | undefined { const m: any[] = []; m.push(1); return m; } const n = maybe(); ",
    ysType: "any[]",
    leaf: "n",
    nonNullLeaf: "n!",
    under: "any[]",
    after: 'n!.push([3]); r += "|" + n!.join(); ',
    pushed: '"s"',
  },
  "fresh literal": {
    setup: "",
    ysType: "any[]",
    leaf: "[1]",
    nonNullLeaf: "[1]",
    under: "any[]",
    after: "",
    pushed: '"s"',
  },
  // (round 7) An all-number any[] that a typed `number[]` escape may receive.
  "fresh numeric literal": {
    setup: "",
    ysType: "any[]",
    leaf: "[1]",
    nonNullLeaf: "[1]",
    under: "number[]",
    after: "",
    pushed: "2",
  },
  "any local": viaAny("const o: any = n; ", "o"),
  "unknown local": viaAny("const o: unknown = n; ", "(o as any[])"),
  "any property": viaAny("const box: any = { arr: n }; ", "box.arr"),
  "any optional chain": viaAny("const box: any = { arr: n }; ", "box?.arr"),
  "any parameter": { ...viaAny("", "o"), asParam: true },
  "call returning number[]": {
    top: "const N: number[] = [1]; function get(): number[] { return N; }",
    setup: "",
    ysType: "number[]",
    leaf: "get()",
    nonNullLeaf: "get()",
    under: "number[]",
    after: 'N.push(3); r += "|" + N.join(); ',
    pushed: "2",
  },
  "call returning any[]": {
    top: 'const A: any[] = [1, "a"]; function getA(): any[] { return A; }',
    setup: "",
    ysType: "any[]",
    leaf: "getA()",
    nonNullLeaf: "getA()",
    under: "any[]",
    after: 'A.push([3]); r += "|" + A.join(); ',
    pushed: '"s"',
  },
};

const WRAPPERS: Record<string, (p: Partner) => string> = {
  parens: (p) => `(${p.nonNullLeaf})`,
  as: (p) => `${p.nonNullLeaf} as any[]`,
  "<T>": (p) => `<any[]>${p.nonNullLeaf}`,
  "as runtime type": (p) => `${p.nonNullLeaf} as ${p.under}`,
  "!": (p) => `${p.leaf}!`,
  satisfies: (p) => `${p.nonNullLeaf} satisfies any[]`,
  comma: (p) => `(f(), ${p.nonNullLeaf})`,
  "nested =": (p) => `(ys = ${p.nonNullLeaf})`,
  "?:": (p) => `c ? ${p.nonNullLeaf} : []`,
  "||": (p) => `${p.leaf} || []`,
  "??": (p) => `${p.leaf} ?? []`,
  "&&": (p) => `${p.nonNullLeaf} && ${p.nonNullLeaf}`,
};

const PRELUDE =
  "function f(): number { return 0; } function cond(k: number): boolean { return k > 0; } const c = cond(1); ";

function program(partner: Partner, wrapper: (p: Partner) => string, form: "init" | "assign"): string {
  const share =
    form === "init"
      ? `const xs: any[] = ${wrapper(partner)}; `
      : `let xs: any[] = []; xs.push(${partner.pushed}); xs = ${wrapper(partner)}; `;
  const core =
    `let ys: ${partner.ysType} = []; ${share}xs.push(${partner.pushed}); const zs: any[] = xs; zs.push(${partner.pushed}); ` +
    `let r = xs.join() + "|" + xs.length + "|" + zs.join(); `;
  if (partner.asParam) {
    return (
      PRELUDE +
      partner.setup +
      `function run(o: any): string { ${core}r += "|" + ys.join(); return r; } let r = run(n); ${partner.after}return r;`
    );
  }
  return PRELUDE + partner.setup + core + `${partner.after}r += "|" + ys.join(); return r;`;
}

/** Ways for the array to leave the function that made it. */
const ESCAPES: Record<string, (p: Partner) => string> = {
  none: () => "",
  "typed call argument": (p) => `function add(a: ${p.under}) { a.push(${p.pushed}); } add(xs); `,
  "any[] call argument": (p) => `function addAny(a: any[]) { a.push(${p.pushed}); } addAny(xs); `,
  "method argument": (p) => `const h = { add(a: ${p.under}) { a.push(${p.pushed}); } }; h.add(xs); `,
  "arrow parameter": (p) => `const addF = (a: ${p.under}) => { a.push(${p.pushed}); }; addF(xs); `,
  "object field": (p) => `const held: { a: ${p.under} } = { a: xs }; held.a.push(${p.pushed}); `,
  "array element": (p) => `const outer: ${p.under}[] = [xs]; outer[0].push(${p.pushed}); `,
  return: (p) => `const share = (): ${p.under} => xs; share().push(${p.pushed}); `,
  shorthand: (p) => `const held: { xs: ${p.under} } = { xs }; held.xs.push(${p.pushed}); `,
  "closure capture": (p) => `const pushIt = () => { xs.push(${p.pushed}); }; pushIt(); `,
};

function escapeProgram(partner: Partner, emitEscape: (p: Partner) => string, alias: boolean): string {
  const core =
    `const xs: any[] = ${partner.nonNullLeaf}; ` +
    (alias ? `const zs: any[] = xs; zs.push(${partner.pushed}); ` : "") +
    emitEscape(partner) +
    `xs.push(${partner.pushed}); let r = xs.join() + "|" + xs.length` +
    (alias ? ` + "|" + zs.join(); ` : "; ");
  if (partner.asParam) {
    return (
      PRELUDE +
      partner.setup +
      `function run(o: any): string { ${core}return r; } let r = run(n); ${partner.after}return r;`
    );
  }
  return PRELUDE + partner.setup + core + `${partner.after}return r;`;
}

/** Ways to hand the array to a function that adds to it. */
const CALLEES: Record<string, (p: Partner) => { top: string; call: string }> = {
  "concrete fn, any[] parameter": (p) => ({
    top: `function takeAny(a: any[]): void { a.push(${p.pushed}); }`,
    call: "takeAny(xs); ",
  }),
  "concrete fn, typed parameter": (p) => ({
    top: `function takeT(a: ${p.under}): void { a.push(${p.pushed}); }`,
    call: "takeT(xs); ",
  }),
  "fn-typed variable": (p) => ({
    top: "",
    call: `const fv: (a: any[]) => void = (a: ${p.under}) => { a.push(${p.pushed}); }; fv(xs); `,
  }),
  "interface member": (p) => ({
    top: `interface Taker { take(v: any[]): void } class Impl implements Taker { take(v: ${p.under}): void { v.push(${p.pushed}); } }`,
    call: "const tk: Taker = new Impl(); tk.take(xs); ",
  }),
  overload: (p) => ({
    top: `function over(a: any[]): void; function over(a: ${p.under}): void { a.push(${p.pushed}); }`,
    call: "over(xs); ",
  }),
  ".call": (p) => ({
    top: `function viaCall(a: ${p.under}): void { a.push(${p.pushed}); }`,
    call: "viaCall.call(null, xs); ",
  }),
  "tagged template": (p) => ({
    top: `function tagT(s: TemplateStringsArray, a: ${p.under}): string { a.push(${p.pushed}); return s.join(""); }`,
    call: "tagT`a${xs}b`; ",
  }),
};

const rows: Row[] = [];
const add = (name: string, partner: Partner, body: string) => rows.push([name, `${partner.top ?? ""} ${body}`]);
for (const [partnerName, partner] of Object.entries(PARTNERS)) {
  for (const [name, wrapper] of Object.entries(WRAPPERS))
    for (const form of ["init", "assign"] as const)
      add(`${form} via ${name}, ${partnerName}`, partner, program(partner, wrapper, form));
  for (const isAliased of [false, true]) {
    const suffix = `${partnerName}${isAliased ? ", aliased" : ""}`;
    for (const [name, emitEscape] of Object.entries(ESCAPES))
      add(`${name} escape, ${suffix}`, partner, escapeProgram(partner, emitEscape, isAliased));
    for (const [name, callee] of Object.entries(CALLEES)) {
      const { top, call } = callee(partner);
      add(`${name}, ${suffix}`, partner, `${top} ${escapeProgram(partner, () => call, isAliased)}`);
    }
  }
}

// `JS2WASM_FULL_SWEEP=1` takes every row; every seventh one meets each partner, each wrapper and each callee.
const ROWS = process.env.JS2WASM_FULL_SWEEP === "1" ? rows : rows.filter((_, i) => i % 7 === 0);

rowsAgreeWithNode(ROWS);
