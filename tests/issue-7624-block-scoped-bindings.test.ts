// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7624 — a block-scoped `let`/`const`/`class`/`function` must be invisible outside its block. Each row is the
// measured table of plan/issues/7624-block-class-hides-module-let-global.md, run on standalone and gc with
// `experimentalIR` on and off, and compared with node running the same source.
//
// `KNOWN_RED` lists the lanes of each row that still give a wrong answer. They run as `it.fails`, so a lane that
// starts passing fails the suite until it is taken off the list: each fix commit shrinks the list.
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compile, compileMulti, type CompileOptions, type CompileResult } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

type Files = string | Record<string, string>;
interface Row {
  readonly files: Files;
  /** Script goal: sloppy function code, so Annex B.3.3 applies. */
  readonly sloppy?: true;
}

const dep = `export let g = 2;`;
const imported = (entry: string): Files => ({ entry, dep });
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
  bf_sloppy_annexb: {
    files: `var g = 2; export function main(): number { var r = 0; { function g(): number { return 5; } r = g(); } return typeof g === "function" ? 10 + r : r; }`,
    sloppy: true,
  },
  bf_sloppy_annexb_no_outer: {
    files: `export function main(): number { var r = 0; { function h(): number { return 5; } r = h(); } return typeof h === "function" ? 10 + r : r; }`,
    sloppy: true,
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

const LANES = [
  ["standalone", { target: "standalone", experimentalIR: true }],
  ["standalone, IR off", { target: "standalone", experimentalIR: false }],
  ["gc", { target: "standalone", experimentalIR: true }],
  ["gc, IR off", { target: "standalone", experimentalIR: false }],
] as const satisfies readonly (readonly [string, CompileOptions])[];

type Lane = (typeof LANES)[number][0];

const ALL_LANES: readonly Lane[] = LANES.map(([lane]) => lane);

/**
 * The lanes of each row still measured wrong (2026-11-28): the per-iteration block-function value rows and
 * `bf_fn_after` / `bf_fn_early` wait for B-2, the block `class` rows for B-3. `bf_sloppy_annexb` is sloppy-mode
 * Annex B.3.3 over an outer `var`, which B-2 leaves unchanged: it is out of #7624's scope.
 */
const KNOWN_RED: Readonly<Record<string, readonly Lane[]>> = {
  iter_fn_decl: ALL_LANES,
  fnv_no_outer: ALL_LANES,
  fnv_outer_after: ALL_LANES,
  fnv_call_and_value: ALL_LANES,
  fnv_identity: ALL_LANES,
  sib_mutual_values: ALL_LANES,
  bf_fn_after: ALL_LANES,
  bf_fn_early: ALL_LANES,
  bf_sloppy_annexb: ALL_LANES,
  bc_class_after: ALL_LANES,
  bc_class_early: ALL_LANES,
  bc_class_used: ALL_LANES,
};

type Outcome = string;

/** Node's answer: each file transpiled to CommonJS (a strict module) or, for a sloppy row, run as one script. */
function nodeOutcome(row: Row): Outcome {
  const files = typeof row.files === "string" ? { entry: row.files } : row.files;
  const transpile = (source: string, module: ts.ModuleKind) =>
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ESNext, module } }).outputText;
  try {
    if (row.sloppy) {
      const script = transpile(files.entry!, ts.ModuleKind.ESNext).replace(/\bexport\s+/g, "");
      return String(runInNewContext(`${script}\nmain();`));
    }
    const cache = new Map<string, Record<string, unknown>>();
    const load = (name: string): Record<string, unknown> => {
      const known = cache.get(name);
      if (known) return known;
      const exports: Record<string, unknown> = {};
      cache.set(name, exports);
      const require = (specifier: string) => load(specifier.replace(/^\.\//, ""));
      runInNewContext(transpile(files[name]!, ts.ModuleKind.CommonJS), { exports, require });
      return exports;
    };
    return String((load("entry").main as () => unknown)());
  } catch {
    return "throws";
  }
}

async function wasmOutcome(row: Row, options: CompileOptions): Promise<Outcome> {
  const opts: CompileOptions = row.sloppy ? { ...options, inferModuleStrictArguments: false } : options;
  let result: CompileResult;
  if (typeof row.files === "string") {
    result = await compile(row.files, opts);
  } else {
    const sources = Object.fromEntries(Object.entries(row.files).map(([name, source]) => [`${name}.ts`, source]));
    result = await compileMulti(sources, "entry.ts", opts);
  }
  if (!result.success) return `CE: ${result.errors[0]?.message}`;
  const host = buildImports(result.imports, {}, result.stringPool);
  const imports = options.target === "standalone" ? {} : { env: host.env, string_constants: host.string_constants };
  const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
  try {
    return String((instance.exports.main as () => unknown)());
  } catch {
    return "throws";
  }
}

describe("#7624 block-scoped bindings stay inside their block", () => {
  for (const [name, row] of Object.entries(ROWS)) {
    describe(name, () => {
      const expected = nodeOutcome(row);
      for (const [lane, options] of LANES) {
        const test = KNOWN_RED[name]?.includes(lane) ? it.fails : it;
        test(`${lane} answers like node (${expected})`, async () => {
          expect(await wasmOutcome(row, options)).toBe(expected);
        }, 60_000);
      }
    });
  }
});
