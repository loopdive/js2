// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7624 — a block-scoped `let`/`const`/`class`/`function` must be invisible outside its block. Each row is compared
// with Node running the same source.
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { scriptLines } from "./helpers/script-lines.js";

interface Row {
  readonly files: string | Record<string, string>;
}

const dep = `export let g = 2;`;
const imported = (entry: string) => ({ entry, dep });
const loop2 = "for (let i = 0; i < 2; i++)";

const ROWS: Record<string, Row> = {
  // B1: `let`/`const`.
  s_let_before: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; { let g = 5; r = g; } return o * 10 + r; }`,
  },
  s_var_before: {
    files: `var g = 2; export function main(): number { const o = g; let r = 0; { let g = 5; r = g; } return o * 10 + r; }`,
  },
  s_write_before: {
    files: `let g = 2; export function main(): number { g = 3; let r = 0; { let g = 5; r = g; } return g * 10 + r; }`,
  },
  sw_case_let_early: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; switch (r) { case 0: let g = 5; r = g; } return o * 10 + r; }`,
  },
  sw_case_block_early: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; switch (r) { case 0: { let g = 5; r = g; } } return o * 10 + r; }`,
  },
  sw_case_let_after: {
    files: `let g = 2; export function main(): number { let r = 0; switch (r) { case 0: let g = 5; r = g; } return g * 10 + r; }`,
  },
  pd_default: {
    files: `let g = 2; function m(a: number = g): number { let r = 0; { let g = 5; r = g; } return a * 10 + r; } export function main(): number { return m(); }`,
  },
  tdz_inner: {
    files: `let g = 2; export function main(): number { let r = 0; { try { r = g; } catch (e) { r = 7; } let g = 5; r += g * 0; } return r; }`,
  },
  tdz_inner_noouter: {
    files: `export function main(): number { let r = 0; { try { r = g; } catch (e) { r = 7; } let g = 5; r += g * 0; } return r; }`,
  },
  cl_fn_in_block: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; { let g = 5; function k(): number { return g; } r = k(); } return o * 10 + r; }`,
  },
  cl_arrow_in_block: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; { let g = 5; const f = (): number => g; r = f(); } return o * 10 + r; }`,
  },
  cm_class_method: {
    files: `let g = 2; class K { m(): number { const o = g; let r = 0; { let g = 5; r = g; } return o * 10 + r; } } export function main(): number { return new K().m(); }`,
  },
  iter_outer_read: {
    files: `let g = 2; export function main(): number { const fs: (() => number)[] = []; const o = g; ${loop2} { let g = i + 4; fs.push((): number => g); } return o * 100 + fs[0]() * 10 + fs[1](); }`,
  },
  iter_fn_decl: {
    files: `let g = 2; export function main(): number { const fs: (() => number)[] = []; const o = g; ${loop2} { let g = i + 4; function k(): number { return g; } fs.push(k); } return o * 100 + fs[0]() * 10 + fs[1](); }`,
  },
  iter_no_outer_read: {
    files: `let g = 2; export function main(): number { const fs: (() => number)[] = []; ${loop2} { let g = i + 4; fs.push((): number => g); } return g * 100 + fs[0]() * 10 + fs[1](); }`,
  },
  iter_no_outer: {
    files: `export function main(): number { const fs: (() => number)[] = []; ${loop2} { let h = i + 4; fs.push((): number => h); } return 200 + fs[0]() * 10 + fs[1](); }`,
  },
  fnv_no_outer: {
    files: `export function main(): number { const fs: (() => number)[] = []; ${loop2} { let h = i + 4; function k(): number { return h; } fs.push(k); } return fs[0]() * 10 + fs[1](); }`,
  },
  fnv_outer_after: {
    files: `let g = 2; export function main(): number { const fs: (() => number)[] = []; ${loop2} { let g = i + 4; function k(): number { return g; } fs.push(k); } return g * 100 + fs[0]() * 10 + fs[1](); }`,
  },
  fnv_call_and_value: {
    files: `export function main(): number { const fs: (() => number)[] = []; let c = 0; ${loop2} { let h = i + 4; function k(): number { return h; } c = c * 10 + k(); fs.push(k); } return c * 100 + fs[0]() * 10 + fs[1](); }`,
  },
  fnv_call_mut_value: {
    files: `export function main(): number { const fs: (() => number)[] = []; let c = 0; ${loop2} { let h = i + 4; function k(): number { return h++; } c = c * 10 + k(); fs.push(k); } return c * 100 + fs[0]() * 10 + fs[1](); }`,
  },
  fnv_identity: {
    files: `export function main(): number { const fs: (() => number)[] = []; ${loop2} { function k(): number { return i; } fs.push(k); } return fs[0] === fs[1] ? 1 : 2; }`,
  },
  tdz_iter: {
    files: `export function main(): number { let c = 0; ${loop2} { try { k(); } catch (e) { c++; } let h = i; function k(): number { return h; } } return c; }`,
  },
  tdz_iter_after_ok: {
    files: `export function main(): number { let c = 0; let s = 0; ${loop2} { try { k(); } catch (e) { c++; } let h = i + 1; s = s * 10 + k(); function k(): number { return h; } } return c * 100 + s; }`,
  },
  sib_value: {
    files: `export function main(): number { let r = 0; { function a(): () => number { return b; } function b(): number { return 1; } r = a()(); } return r; }`,
  },
  sib_mutual_loop: {
    files: `export function main(): number { let s = 0; ${loop2} { const n = i + 2; function ev(x: number): boolean { return x === 0 ? true : od(x - 1); } function od(x: number): boolean { return x === 0 ? false : ev(x - 1); } s = s * 10 + (ev(n) ? 1 : 0) + (od(n) ? 2 : 0); } return s; }`,
  },
  sib_mutual_values: {
    files: `export function main(): number { const fs: (() => number)[] = []; ${loop2} { const n = i + 2; function a(): number { return b() + n; } function b(): number { return n * 10; } fs.push(a); } return fs[0]() * 100 + fs[1](); }`,
  },
  m_import_before: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { const o = g; let r = 0; { let g = 5; r = g; } return o * 10 + r; }`,
    ),
  },
  m_import_switch: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { const o = g; let r = 0; switch (r) { case 0: let g = 5; r = g; } return o * 10 + r; }`,
    ),
  },
  // The gap-2 rows of #7620.
  gap2_block_after: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { let r = 0; { let g = 5; r = g; } return g * 10 + r; }`,
    ),
  },
  gap2_if_const_after: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { let r = 0; if (r === 0) { const g = 5; r = g; } return g * 10 + r; }`,
    ),
  },
  gap2_sibling_blocks: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { let r = 0; { let g = 5; r = g; } { let g = 6; r = r + g - 6; } return g * 10 + r; }`,
    ),
  },
  gap2_loop_body: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { let r = 0; for (let i = 0; i < 1; i++) { let g = 5; r = g; } return g * 10 + r; }`,
    ),
  },
  gap2_read_before_block: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { let r = g; { let g = 5; r = r * 10 + g; } return r; }`,
    ),
  },

  // Controls, green on the base too: every kind of block binds its names at entry and drops them at exit.
  try_block_after: {
    files: `let g = 2; export function main(): number { let r = 0; try { let g = 5; r = g; } catch (e) {} return g * 10 + r; }`,
  },
  catch_block_after: {
    files: `let g = 2; export function main(): number { let r = 0; try { throw 1; } catch (e) { let g = 5; r = g; } return g * 10 + r; }`,
  },
  finally_block_after: {
    files: `let g = 2; export function main(): number { let r = 0; try { r = 1; } finally { let g = 5; r = g; } return g * 10 + r; }`,
  },
  while_body_before: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; let i = 0; while (i++ < 1) { const g = 5; r = g; } return o * 10 + r; }`,
  },
  module_init_loop: {
    files: `let g = 2; let r = 0; for (let i = 0; i < 1; i++) { let g = 5; r = g; } export function main(): number { return g * 10 + r; }`,
  },

  // Review of PR #7607 (72c77bd251): a capture resolves through the declaration its function sees, and an inner
  // binding never shares the outer one's slot, cell or TDZ flag. m1–m3b were wrong on 72c77bd251; m4–m8 on the base.
  m1_param_vs_later_block: {
    files: `function m(g: number): number { function f(): number { return g; } let r = 0; { let g = 5; r = g; } return f() * 10 + r; } export function main(): number { return m(2); }`,
  },
  m2_block_before_body_let: {
    files: `function m(): number { let r = 0; { let g = 5; r = g; } let g = 2; function f(): number { return g; } return f() * 10 + r; } export function main(): number { return m(); }`,
  },
  m3_outer_and_inner_cell: {
    files: `export function main(): number { let g = 2; function f(): number { return g; } let r = 0; { let g = 5; function h(): number { return g; } r = f(); } g = 3; return r; }`,
  },
  m3b_outer_and_inner_cell: {
    files: `export function main(): number { let g = 2; function f(): number { return g; } let r = 0; { let g = 5; function h(): number { return g; } r = f(); } g = 3; return r * 10 + f(); }`,
  },
  m4_outer_immutable_inner_mutable: {
    files: `export function main(): number { let g = 2; function f(): number { return g; } let r = 0; { let g = 5; function h(): number { return g++; } r = f() * 10 + h() + h(); } return r; }`,
  },
  m5_shadowed_call_before_inner: {
    files: `export function main(): number { let g = 2; function f(): number { return g; } let r = 0; { r = f(); let g = 5; function h(): number { return g; } r = r * 10 + h(); } g = 3; return r * 10 + f(); }`,
  },
  m6_shadowed_call_outer_tdz: {
    files: `export function main(): number { let r = 0; { try { r = f(); } catch (e) { r = 7; } let g = 5; function h(): number { return g; } r = r * 10 + h(); } let g = 2; function f(): number { return g; } return r * 10 + f(); }`,
  },
  m7_block_in_block: {
    files: `export function main(): number { let r = 0; { let g = 1; function f(): number { return g; } { let g = 5; function h(): number { return g; } r = f() * 10 + h(); } g = 3; r = r * 10 + f(); } return r; }`,
  },
  m8_sibling_and_param: {
    files: `function m(g: number): number { let r = 0; { let g = 5; r = g; } { let g = 6; function k(): number { return g; } r = r * 10 + k(); } function f(): number { return g; } return r * 10 + f(); } export function main(): number { return m(2); }`,
  },
  // Loop and labelled bodies: their declarations are block-scoped too (wrong on the base).
  wh_fn_outer: {
    files: `let g = 2; export function main(): number { let r = 0; let i = 0; while (i++ < 1) { let g = 5; function k(): number { return g; } r = k(); } return g * 10 + r; }`,
  },
  dw_fn_outer: {
    files: `let g = 2; export function main(): number { let r = 0; do { let g = 5; function k(): number { return g; } r = k(); } while (false); return g * 10 + r; }`,
  },
  fin_fn_outer: {
    files: `let g = 2; export function main(): number { let r = 0; for (const p in { a: 1 }) { let g = 5; function k(): number { return g; } r = k(); } return g * 10 + r; }`,
  },
  fof_fn_outer: {
    files: `let g = 2; export function main(): number { let r = 0; for (const v of [6]) { let g = v; function k(): number { return g; } r = k(); } return g * 10 + r; }`,
  },
  lbl_fn_outer: {
    files: `let g = 2; export function main(): number { let r = 0; lbl: { let g = 5; function k(): number { return g; } r = k(); break lbl; } return g * 10 + r; }`,
  },
  wh_fn_no_outer: {
    files: `export function main(): number { let r = 0; let i = 0; while (i++ < 1) { let h = 5; function k(): number { return h; } r = k(); } return r; }`,
  },
  fof_fn_no_outer: {
    files: `export function main(): number { let r = 0; for (const v of [5]) { let h = v; function k(): number { return h; } r = k(); } return r; }`,
  },
  wh_tdz_iter: {
    files: `export function main(): number { let c = 0; let i = 0; while (i++ < 2) { try { k(); } catch (e) { c++; } let h = i; function k(): number { return h; } } return c; }`,
  },

  // Delta review of PR #7607 (640e66ea86): a loop body's binding exists from the body's entry when a closure created
  // before it, or a read before it, observes it (wrong on 640e66ea86; the while / for-of / read rows on the base too).
  arrow_before_let_loop: {
    files: `export function main(): number { let s = 0; for (let i = 0; i < 2; i++) { const f = (): number => h; let h = i + 3; s = s * 10 + f(); } return s; }`,
  },
  arrow_before_let_loop_outer: {
    files: `let h = 9; export function main(): number { let s = 0; for (let i = 0; i < 2; i++) { const f = (): number => h; let h = i + 3; s = s * 10 + f(); } return s * 10 + h; }`,
  },
  arrow_tdz_iter: {
    files: `export function main(): number { let c = 0; for (let i = 0; i < 2; i++) { const f = (): number => h; try { f(); } catch (e) { c++; } let h = i; } return c; }`,
  },
  arrow_tdz_once: {
    files: `export function main(): number { let c = 0; for (let i = 0; i < 1; i++) { const f = (): number => h; try { f(); } catch (e) { c++; } let h = i; } return c; }`,
  },
  wh_arrow_tdz_iter: {
    files: `export function main(): number { let c = 0; let i = 0; while (i++ < 2) { const f = (): number => h; try { f(); } catch (e) { c++; } let h = i; } return c; }`,
  },
  fof_arrow_tdz_iter: {
    files: `export function main(): number { let c = 0; for (const v of [1, 2]) { const f = (): number => h; try { f(); } catch (e) { c++; } let h = v; } return c; }`,
  },
  loop_read_before_let: {
    files: `let h = 9; export function main(): number { let c = 0; for (let i = 0; i < 2; i++) { try { c += h; } catch (e) { c += 100; } let h = i; } return c; }`,
  },

  // B2: block `function`.
  bf_fn_after: {
    files: `let g = 2; export function main(): number { let r = 0; { function g(): number { return 5; } r = g(); } return g * 10 + r; }`,
  },
  bf_fn_early: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; { function g(): number { return 5; } r = g(); } return o * 10 + r; }`,
  },
  bf_ctl_other_name: {
    files: `let g = 2; export function main(): number { let r = 0; { function h(): number { return 5; } r = h(); } return g * 10 + r; }`,
  },

  // B3: block `class`.
  bc_class_after: {
    files: `let g = 2; export function main(): number { let r = 0; { class g {} r = 5; } return g * 10 + r; }`,
  },
  bc_class_early: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; { class g {} r = 5; } return o * 10 + r; }`,
  },
  bc_class_used: {
    files: `let g = 2; export function main(): number { const o = g; let r = 0; { class g { v(): number { return 5; } } r = new g().v(); } return o * 10 + r; }`,
  },
  bc_imported_let: {
    files: imported(
      `import { g } from "./dep"; export function main(): number { let r = 0; { class g { v(): number { return 5; } } r = new g().v(); } return g * 10 + r; }`,
    ),
  },
  bc_local_let: {
    files: `export function main(): number { let g = 2; let r = 0; { class g { v(): number { return 5; } } r = new g().v(); } return g * 10 + r; }`,
  },
  bc_top_level_and_block: {
    files: `class g { v(): number { return 7; } } function f(): number { { class g { v(): number { return 5; } } return new g().v(); } } export function main(): number { return new g().v() * 10 + f(); }`,
  },
};

/** Node's answer: each file transpiled to CommonJS, a strict module. */
function nodeOutcome(files: Record<string, string>): string {
  const cache = new Map<string, Record<string, unknown>>();
  const load = (name: string): Record<string, unknown> => {
    const known = cache.get(name);
    if (known) return known;
    const exports: Record<string, unknown> = {};
    cache.set(name, exports);
    const require = (specifier: string) => load(specifier.replace(/^\.\//, ""));
    const { outputText } = ts.transpileModule(files[name]!, {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS },
    });
    runInNewContext(outputText, { exports, require });
    return exports;
  };
  return outcomeOf(load("entry").main);
}

async function js2Outcome(files: Record<string, string>): Promise<string> {
  const sources = Object.fromEntries(Object.entries(files).map(([name, source]) => [`${name}.ts`, source]));
  const result = await compileMulti(sources, "entry.ts");
  expect(result.success, result.errors[0]?.message).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return outcomeOf(instance.exports.main);
}

function outcomeOf(main: unknown): string {
  try {
    return String((main as () => unknown)());
  } catch {
    return "throws";
  }
}

describe("#7624 block-scoped bindings stay inside their block", () => {
  it.each(Object.entries(ROWS))("%s", async (_name, { files }) => {
    const program = typeof files === "string" ? { entry: files } : files;
    expect(await js2Outcome(program)).toBe(nodeOutcome(program));
  });

  // Annex B.3.3: a block's function also becomes a `var` of a sloppy function.
  it.each([
    ["over an outer variable", "var g = 2;"],
    ["without an outer variable", ""],
  ])("a script's block function %s", async (_name, outer) => {
    const lines = await scriptLines(
      `${outer} function main() { var r = 0; { function g() { return 5; } r = g(); } return typeof g + r; }\nLOG(main());`,
    );
    expect(lines).toEqual(["function5"]);
  });
});
