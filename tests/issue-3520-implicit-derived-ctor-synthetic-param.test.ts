// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3520 W1-G cluster C row 15 — an implicit derived constructor is lowered from
// a factory-synthesised `ConstructorDeclaration` whose parameters have no
// `parent`. `effectiveIrParamTypeNode` (`src/legacy/ir-bridge/selection/select.ts`) used to fall
// straight through to `ts.getJSDocType`, which walks `param.parent` and threw
// `Cannot read properties of undefined (reading 'kind')` — an
// `unexpected-internal-throw` invariant (a hard compile error, not a demote).
//
// The trigger is a conjunction, which is why it hid: the class must be derived,
// have NO explicit constructor, have at least one OWN instance field
// initializer, and its parent constructor must take at least one parameter.
// Drop the own field and `IrUnitInventoryBuilder` registers the implicit
// constructor as a SUPPORT unit rather than a terminal (`src/ir/identity.ts`,
// the `!hasExecutableConstructor && firstInstanceInitializer` gate), so the
// synthesiser is never reached at all.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

// Register the codegen expression/statement delegates used by generateModule.

const ENV_STUB = {
  console_log_number: () => {},
  console_log_string: () => {},
  console_log_bool: () => {},
};

/** Run `main()` from the compiled module on the JS-host lane. */
async function runtimeMain(source: string): Promise<unknown> {
  const compiled = await compile(source, {});
  expect(compiled.success, compiled.errors.map((error) => error.message).join("\n")).toBe(true);
  const imports = buildImports(compiled.imports, ENV_STUB, compiled.stringPool);
  const { instance } = await WebAssembly.instantiate(compiled.binary, {
    env: imports.env,
    "wasm:js-string": imports["wasm:js-string"],
    string_constants: imports.string_constants,
    string_constants16: imports.string_constants16,
  });
  imports.setExports?.(instance.exports as Record<string, Function>);
  return (instance.exports.main as () => unknown)();
}

// Row a — the minimal trigger.
const MINIMAL = `
class Base {
  value: number;
  constructor(value: number) { this.value = value; }
}
class Child extends Base {
  extra: number = 2;
  sum(): number { return this.value + this.extra; }
}
export function main(): number { return new Child(7).sum(); }
`;

// Row b — the fixture from tests/issue-3520-type-class-abi.test.ts (string field,
// `super.read()`), which this defect was originally observed through.
const TYPE_CLASS_ABI = `
class Base {
  value: number;
  constructor(value: number) { this.value = value; }
  read(): number { return this.value; }
}
class Child extends Base {
  label: string = "child";
  read(): number { return super.read() + this.label.length; }
}
export function main(): number { return new Child(7).read(); }
`;

// Row c — two parent constructor params of different types. Both synthetic
// params must take their type from `paramTypeOverrides`, including the `string`.
const TWO_PARAMS = `
class Base {
  n: number;
  s: string;
  constructor(n: number, s: string) { this.n = n; this.s = s; }
}
class Child extends Base {
  extra: number = 3;
  sum(): number { return this.n + this.s.length + this.extra; }
}
export function main(): number { return new Child(7, "ab").sum(); }
`;

// Row d — parent constructor with ZERO params. The implicit ctor is still a
// terminal (the own field promotes it), but `parameters` is empty, so the
// synthetic-param path is never entered. Pins that the fix is not needed here.
const ZERO_PARAMS = `
class Base {
  value: number;
  constructor() { this.value = 5; }
}
class Child extends Base {
  extra: number = 2;
  sum(): number { return this.value + this.extra; }
}
export function main(): number { return new Child().sum(); }
`;

// Row e — explicit derived constructor with an own field. Its parameters are
// real AST nodes with parents; unchanged by the fix.
const EXPLICIT_CTOR = `
class Base {
  value: number;
  constructor(value: number) { this.value = value; }
}
class Child extends Base {
  extra: number;
  constructor(v: number) { super(v); this.extra = 2; }
  sum(): number { return this.value + this.extra; }
}
export function main(): number { return new Child(7).sum(); }
`;

describe("#3520 implicit derived constructor over a synthetic parameter", () => {
  it("row a — runtime result matches the JavaScript semantics", async () => {
    expect(await runtimeMain(MINIMAL)).toBe(9);
  });

  it("row b — runtime result matches the JavaScript semantics", async () => {
    expect(await runtimeMain(TYPE_CLASS_ABI)).toBe(12);
  });

  it("row c — runtime result matches the JavaScript semantics", async () => {
    expect(await runtimeMain(TWO_PARAMS)).toBe(12);
  });

  it("row d — runtime result matches the JavaScript semantics", async () => {
    expect(await runtimeMain(ZERO_PARAMS)).toBe(7);
  });

  it("row e — runtime result matches the JavaScript semantics", async () => {
    expect(await runtimeMain(EXPLICIT_CTOR)).toBe(9);
  });
});
