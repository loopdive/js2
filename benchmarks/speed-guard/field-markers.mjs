// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10515) Standalone diagnostic, deliberately outside the merge gate.
// Run with each Node version, optionally with --no-liftoff and --no-wasm-loop-unrolling.
// Exit on a marker, like the original cost probe. This does not implement a JS slow path.
import assert from "node:assert/strict";
import binaryen from "binaryen";

const LENGTH = 1000;
const PASSES = 5000;
const GROUPS = 15;
const MARK = "(i64.const 0x7ff00000deadc03e)";
const CURRENT = "(local.get $cur)";
const NEXT = "(local.get $next)";
const A = "(local.get $a)";
const B = "(local.get $b)";
const SUM = "(local.get $s)";

const layout = (gc) => {
  const pointer = gc ? "(ref null $node)" : "i32";
  const get = (index) =>
    gc
      ? `(struct.get $node ${index} ${CURRENT})`
      : `(${index === 2 ? "i32" : "f64"}.load offset=${8 * index} ${CURRENT})`;
  const set = (index, value) =>
    gc
      ? `(struct.set $node ${index} ${CURRENT} ${value})`
      : `(${index === 2 ? "i32" : "f64"}.store offset=${8 * index} ${CURRENT} ${value})`;
  return {
    pointer,
    get,
    set,
    header: gc
      ? `(type $node (struct (field (mut f64)) (field (mut f64)) (field (mut ${pointer}))))
         (global $head (mut ${pointer}) (ref.null $node))`
      : "(memory 1) (global $head (mut i32) (i32.const 0))",
    prepend: gc
      ? `(local.set $cur (struct.new $node (f64.const 1) (f64.const 2) ${CURRENT}))`
      : `(local.set $next ${CURRENT})
         (local.set $cur (i32.add ${CURRENT} (i32.const 24)))
         ${set(0, "(f64.const 1)")} ${set(1, "(f64.const 2)")} ${set(2, NEXT)}`,
    again: gc ? `(i32.eqz (ref.is_null ${CURRENT}))` : CURRENT,
  };
};

const matches = (x) => `(i64.eq (i64.reinterpret_f64 ${x}) ${MARK})`;
const exitIf = (cond) => `(br_if $miss ${cond})`;
const tests = {
  base: "",
  one: exitIf(matches(A)),
  two: `${exitIf(matches(A))} ${exitIf(matches(B))}`,
  combined: exitIf(`(i32.or ${matches(A)} ${matches(B)})`),
};

function build(gc, update) {
  const { pointer, get, set, header, prepend, again } = layout(gc);
  const locals = `(local $cur ${pointer}) (local $next ${pointer})`;
  const kernel = ([name, guards]) => `(func (export "${name}") (param $iters i32) (result f64) ${locals}
      (local $a f64) (local $b f64) (local $s f64)
      (block $miss
        (loop $outer
          (local.set $cur (global.get $head))
          (loop $scan
            (local.set $a ${get(0)})
            (local.set $b ${get(1)})
            ${guards}
            (local.set $next ${get(2)})
            ${update ? set(0, `(f64.add ${A} ${B})`) : ""}
            (local.set $s (f64.add ${SUM} (f64.add ${A} ${B})))
            (local.set $cur ${NEXT})
            (br_if $scan ${again}))
          (br_if $outer (local.tee $iters (i32.sub (local.get $iters) (i32.const 1)))))
        (return ${SUM}))
      (f64.const -1))`;
  const wat = `(module ${header}
    (func (export "init") (param $count i32) ${locals}
      (loop $fill ${prepend}
        (br_if $fill (local.tee $count (i32.sub (local.get $count) (i32.const 1)))))
      (global.set $head ${CURRENT}))
    ${Object.entries(tests).map(kernel).join("\n")}
    (func (export "mark") (param $second i32) ${locals}
      (local.set $cur (global.get $head))
      (if (local.get $second)
        (then ${set(1, `(f64.reinterpret_i64 ${MARK})`)})
        (else ${set(0, `(f64.reinterpret_i64 ${MARK})`)}))))`;
  const mod = binaryen.parseText(wat);
  try {
    mod.setFeatures(binaryen.Features.All);
    return new WebAssembly.Module(mod.emitBinary());
  } finally {
    mod.dispose();
  }
}

// Each kernel in a comparison walks the very same objects. GC can change the locality of one list
// much more than its neighbor, even when both were created and visited by identical code.
function list(module, update) {
  const exports = new WebAssembly.Instance(module).exports;
  let turn = 0;
  function reset() {
    exports.init(LENGTH);
    turn = 0;
  }
  function sample(name) {
    const run = exports[name];
    const start = performance.now();
    const got = run(PASSES);
    const elapsed = performance.now() - start;
    const mean = update ? 2 * turn * PASSES + PASSES + 2 : 3;
    assert.equal(got, LENGTH * PASSES * mean);
    turn++;
    return (elapsed * 1e6) / (LENGTH * PASSES);
  }
  function checkMisses() {
    for (const second of [0, 1]) {
      for (const name of ["one", "two", "combined"]) {
        reset();
        exports.mark(second);
        const result = exports[name](1);
        if (second && name === "one") assert.ok(Number.isNaN(result));
        else assert.equal(result, -1);
      }
    }
  }
  reset();
  return { reset, sample, checkMisses };
}

function median(values) {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
}

function measure(gc, update) {
  const { sample, checkMisses } = list(build(gc, update), update);
  const runs = Object.keys(tests).map((name) => ({ name, times: [] }));
  for (const { name } of runs) {
    sample(name);
    sample(name);
  }
  for (let i = 0; i < GROUPS; i++) {
    for (let j = 0; j < runs.length; j++) {
      const cursor = Math.floor(i / 2) + (i % 2 ? runs.length - 1 - j : j);
      const run = runs[cursor % runs.length];
      run.times.push(sample(run.name));
    }
  }
  checkMisses();
  const rows = runs.map(({ name, times }) => ({
    name,
    nsPerObject: median(times),
    pairedRatio: median(times.map((time, i) => time / runs[0].times[i])),
    samples: times,
  }));
  return { backend: gc ? "wasmgc" : "linear", operation: update ? "update" : "sum", rows };
}

// Optional negative control. Use identical, unguarded code on four of 32 live lists.
// Explicit collections run between samples. These timings depend on how the collector places the nodes.
function locality() {
  if (!globalThis.gc) return;
  const module = build(true, true);
  const lists = Array.from({ length: 32 }, () => list(module, true));
  const measured = lists.slice(0, 4);
  globalThis.gc();
  for (const entry of lists) entry.reset();
  function sample() {
    return measured.map(({ sample }) => median(Array.from({ length: 9 }, () => sample("base"))));
  }
  const before = sample();
  const collect = () => globalThis.gc({ type: "minor", execution: "sync" });
  collect();
  const afterOne = sample();
  collect();
  const afterTwo = sample();
  for (const entry of lists) entry.reset();
  return { before, afterOne, afterTwo, fresh: sample() };
}

const results = [true, false].flatMap((gc) => [false, true].map((update) => measure(gc, update)));
console.log(
  JSON.stringify(
    { node: process.version, v8: process.versions.v8, flags: process.execArgv, results, locality: locality() },
    null,
    2,
  ),
);
