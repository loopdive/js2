// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #680 expression continuations — bounded native-generator state-machine slice.
 *
 * No work before a suspension is done again after it.
 *
 * `Generator<TYield, TReturn, TNext>` describes a bare `yield` as producing
 * `undefined`; fixtures with one therefore include `undefined` in `TYield`.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports, wrapCompiledExports } from "../src/runtime.js";

type WatInlineToken = {
  value: string;
  index: number;
};

type WatInlineInstruction =
  | {
      kind: "flat";
      opcode: string;
      immediate?: string;
      index: number;
    }
  | {
      kind: "if";
      result: string;
      thenBranch: readonly WatInlineInstruction[];
      elseBranch: readonly WatInlineInstruction[];
      index: number;
    }
  | {
      kind: "block";
      result: string;
      body: readonly WatInlineInstruction[];
      index: number;
    };

type WatNumberBoxValue =
  | "sent-f64"
  | "sent-i32"
  | "sent-f64-roundtrip"
  | "sent-sign-bits"
  | "i32-zero"
  | "i32-one"
  | "i64-zero"
  | "integral"
  | "sent-i32-shifted"
  | "sent-i32-31bit-roundtrip"
  | "fits-i31"
  | "integral-fits-i31"
  | "nonzero-i31"
  | "negative-sign-bit"
  | "not-negative-zero"
  | "i31-condition"
  | "i31-reference"
  | "number-wrapper-reference"
  | "externref";

const watNumberBoxImmediateOpcodes = new Set([
  "local.get",
  "local.set",
  "local.tee",
  "i32.const",
  "i64.const",
  "f64.const",
  "struct.new",
]);
const watNumberBoxPlainOpcodes = new Set([
  "i32.trunc_sat_f64_s",
  "f64.convert_i32_s",
  "i64.reinterpret_f64",
  "i32.eqz",
  "f64.eq",
  "i32.shl",
  "i32.shr_s",
  "i32.eq",
  "i32.and",
  "i32.ne",
  "i32.or",
  "i64.lt_s",
  "ref.i31",
  "extern.convert_any",
]);

function watNumberBoxFailure(token: WatInlineToken | undefined, message: string): never {
  const location = token === undefined ? "end of expression" : "offset " + token.index;
  throw new Error(message + " at " + location);
}

function watInlineResult(tokens: readonly WatInlineToken[], index: number): [string, number] {
  if (tokens[index]?.value !== "(" || tokens[index + 1]?.value !== "result") {
    return watNumberBoxFailure(tokens[index], "missing number-box externref result annotation");
  }
  const result = tokens[index + 2];
  if (result?.value !== "externref" || tokens[index + 3]?.value !== ")") {
    return watNumberBoxFailure(result, "number-box result must be externref");
  }
  return [result.value, index + 4];
}

function watInlineSequence(
  tokens: readonly WatInlineToken[],
  index: number,
): [readonly WatInlineInstruction[], number] {
  const instructions: WatInlineInstruction[] = [];
  while (index < tokens.length && tokens[index]!.value !== ")") {
    const token = tokens[index]!;
    if (token.value === "(") {
      const [instruction, next] = watInlineFoldedInstruction(tokens, index);
      instructions.push(instruction);
      index = next;
      continue;
    }
    const [instruction, next] = watInlineFlatInstruction(tokens, index);
    instructions.push(instruction);
    index = next;
  }
  if (tokens[index]?.value !== ")") {
    return watNumberBoxFailure(tokens[index], "unterminated number-box WAT expression");
  }
  return [instructions, index + 1];
}

function watInlineArm(
  tokens: readonly WatInlineToken[],
  index: number,
  name: "then" | "else",
): [readonly WatInlineInstruction[], number] {
  if (tokens[index]?.value !== "(" || tokens[index + 1]?.value !== name) {
    return watNumberBoxFailure(tokens[index], "missing direct number-box " + name + " arm");
  }
  return watInlineSequence(tokens, index + 2);
}

function watInlineFoldedInstruction(tokens: readonly WatInlineToken[], index: number): [WatInlineInstruction, number] {
  const opening = tokens[index];
  const head = tokens[index + 1];
  if (opening?.value !== "(" || head === undefined) {
    return watNumberBoxFailure(opening, "malformed folded number-box WAT instruction");
  }
  if (head.value === "if") {
    let next = index + 2;
    const [result, afterResult] = watInlineResult(tokens, next);
    next = afterResult;
    const [thenBranch, afterThen] = watInlineArm(tokens, next, "then");
    next = afterThen;
    const [elseBranch, afterElse] = watInlineArm(tokens, next, "else");
    next = afterElse;
    if (tokens[next]?.value !== ")") {
      return watNumberBoxFailure(tokens[next], "number-box if has trailing or missing arm content");
    }
    return [{ kind: "if", result, thenBranch, elseBranch, index: opening.index }, next + 1];
  }
  if (head.value === "block") {
    const [result, next] = watInlineResult(tokens, index + 2);
    const [body, afterBody] = watInlineSequence(tokens, next);
    return [{ kind: "block", result, body, index: opening.index }, afterBody];
  }
  return watNumberBoxFailure(head, "unmodelled number-box WAT opcode: " + head.value);
}

function watInlineFlatInstruction(tokens: readonly WatInlineToken[], index: number): [WatInlineInstruction, number] {
  const token = tokens[index];
  if (token === undefined || token.value === "(" || token.value === ")") {
    return watNumberBoxFailure(token, "malformed flat number-box WAT instruction");
  }
  if (watNumberBoxPlainOpcodes.has(token.value)) {
    return [{ kind: "flat", opcode: token.value, index: token.index }, index + 1];
  }
  if (watNumberBoxImmediateOpcodes.has(token.value)) {
    const immediate = tokens[index + 1];
    if (immediate === undefined || immediate.value === "(" || immediate.value === ")") {
      return watNumberBoxFailure(immediate, "missing number-box WAT immediate for " + token.value);
    }
    return [{ kind: "flat", opcode: token.value, immediate: immediate.value, index: token.index }, index + 2];
  }
  return watNumberBoxFailure(token, "unmodelled number-box WAT opcode: " + token.value);
}

function watNumberBoxPop(stack: WatNumberBoxValue[], label: string): WatNumberBoxValue {
  const value = stack.pop();
  if (value === undefined) throw new Error(label + " has no number-box WAT stack input");
  return value;
}

function watNumberBoxRequire(value: WatNumberBoxValue, expected: WatNumberBoxValue, label: string): void {
  if (value !== expected) throw new Error(`${label} consumed ${value}, expected ${expected}`);
}

function watNumberBoxBranchValue(
  branch: readonly WatInlineInstruction[],
  locals: ReadonlyMap<string, WatNumberBoxValue>,
  numericWrapperType: string,
): WatNumberBoxValue {
  const stack = watNumberBoxEvaluateSequence(branch, new Map(locals), numericWrapperType);
  if (stack.length !== 1 || stack[0] !== "externref") {
    throw new Error("number-box branch must return exactly one payload-preserving externref");
  }
  return stack[0]!;
}

/**
 * Symbolically execute only the native `__box_number` decision tree.
 *
 * The symbols deliberately distinguish the original f64 from its saturated
 * i32 conversion and from every eligibility predicate. A data dependency is
 * insufficient: `ref.i31` receives only that exact conversion and the struct
 * fallback receives only the untouched f64, so value-collapsing masks fail.
 */
function watNumberBoxEvaluateSequence(
  instructions: readonly WatInlineInstruction[],
  locals: Map<string, WatNumberBoxValue>,
  numericWrapperType: string,
): WatNumberBoxValue[] {
  const stack: WatNumberBoxValue[] = [];
  for (const [index, instruction] of instructions.entries()) {
    if (instruction.kind === "if") {
      if (instruction.result !== "externref") {
        throw new Error("nested number-box if must return externref");
      }
      watNumberBoxRequire(
        watNumberBoxPop(stack, "nested number-box if condition"),
        "i31-condition",
        "nested number-box if condition",
      );
      watNumberBoxBranchValue(instruction.thenBranch, locals, numericWrapperType);
      watNumberBoxBranchValue(instruction.elseBranch, locals, numericWrapperType);
      stack.push("externref");
      continue;
    }
    if (instruction.kind === "block") {
      if (instruction.result !== "externref" || stack.length !== 0) {
        throw new Error("number-box block must begin empty and return externref");
      }
      stack.push(watNumberBoxBranchValue(instruction.body, locals, numericWrapperType));
      continue;
    }

    const { opcode, immediate } = instruction;
    if (opcode === "local.get") {
      const value = locals.get(immediate!);
      if (value === undefined) throw new Error("number-box local.get " + immediate + " has no symbolic source");
      stack.push(value);
      continue;
    }
    if (opcode === "local.set") {
      const value = watNumberBoxPop(stack, "number-box local.set");
      watNumberBoxRequire(value, "sent-f64", "number-box local.set");
      locals.set(immediate!, value);
      continue;
    }
    if (opcode === "local.tee") {
      const value = stack[stack.length - 1];
      if (value === undefined) throw new Error("number-box local.tee has no stack input");
      if (value !== "sent-f64" && value !== "sent-i32") {
        throw new Error("number-box local.tee may preserve only the exact sent carrier or truncation");
      }
      locals.set(immediate!, value);
      continue;
    }
    if (opcode === "i32.const") {
      if (immediate === "0") stack.push("i32-zero");
      else if (immediate === "1") stack.push("i32-one");
      else throw new Error("number-box permits only i32.const 0 or 1");
      continue;
    }
    if (opcode === "i64.const") {
      if (immediate !== "0") throw new Error("number-box permits only i64.const 0");
      stack.push("i64-zero");
      continue;
    }
    if (opcode === "f64.const") {
      throw new Error("number-box does not admit f64 constants");
    }
    if (opcode === "i32.trunc_sat_f64_s") {
      watNumberBoxRequire(watNumberBoxPop(stack, opcode), "sent-f64", opcode);
      stack.push("sent-i32");
      continue;
    }
    if (opcode === "f64.convert_i32_s") {
      watNumberBoxRequire(watNumberBoxPop(stack, opcode), "sent-i32", opcode);
      stack.push("sent-f64-roundtrip");
      continue;
    }
    if (opcode === "i64.reinterpret_f64") {
      watNumberBoxRequire(watNumberBoxPop(stack, opcode), "sent-f64", opcode);
      stack.push("sent-sign-bits");
      continue;
    }
    if (opcode === "i32.eqz") {
      watNumberBoxRequire(watNumberBoxPop(stack, opcode), "negative-sign-bit", opcode);
      stack.push("not-negative-zero");
      continue;
    }
    if (opcode === "f64.eq") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left !== "sent-f64-roundtrip" || right !== "sent-f64") {
        throw new Error("f64.eq must be the exact sent integer round-trip check");
      }
      stack.push("integral");
      continue;
    }
    if (opcode === "i32.shl") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left !== "sent-i32" || right !== "i32-one") {
        throw new Error("i32.shl must be the native signed-31 range check");
      }
      stack.push("sent-i32-shifted");
      continue;
    }
    if (opcode === "i32.shr_s") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left !== "sent-i32-shifted" || right !== "i32-one") {
        throw new Error("i32.shr_s must complete the native signed-31 range check");
      }
      stack.push("sent-i32-31bit-roundtrip");
      continue;
    }
    if (opcode === "i32.eq") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left !== "sent-i32-31bit-roundtrip" || right !== "sent-i32") {
        throw new Error("i32.eq must compare the signed-31 round-trip to the exact truncation");
      }
      stack.push("fits-i31");
      continue;
    }
    if (opcode === "i32.ne") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left !== "sent-i32" || right !== "i32-zero") {
        throw new Error("i32.ne must be the native nonzero check for the exact truncation");
      }
      stack.push("nonzero-i31");
      continue;
    }
    if (opcode === "i64.lt_s") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left !== "sent-sign-bits" || right !== "i64-zero") {
        throw new Error("i64.lt_s must be the native negative-zero sign-bit check");
      }
      stack.push("negative-sign-bit");
      continue;
    }
    if (opcode === "i32.or") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left !== "nonzero-i31" || right !== "not-negative-zero") {
        throw new Error("i32.or must be the native nonzero-or-not-negative-zero check");
      }
      stack.push("not-negative-zero");
      continue;
    }
    if (opcode === "i32.and") {
      const right = watNumberBoxPop(stack, opcode);
      const left = watNumberBoxPop(stack, opcode);
      if (left === "integral" && right === "fits-i31") {
        stack.push("integral-fits-i31");
        continue;
      }
      if (left === "integral-fits-i31" && right === "not-negative-zero") {
        stack.push("i31-condition");
        continue;
      }
      throw new Error("i32.and must combine only native number-box predicates, never a payload");
    }
    if (opcode === "ref.i31") {
      watNumberBoxRequire(watNumberBoxPop(stack, "ref.i31"), "sent-i32", "ref.i31");
      stack.push("i31-reference");
      continue;
    }
    if (opcode === "struct.new") {
      const next = instructions[index + 1];
      const immediatelyConverts = next !== undefined && next.kind === "flat" && next.opcode === "extern.convert_any";
      if (immediate !== numericWrapperType || !immediatelyConverts) {
        throw new Error(
          `number-box struct carrier must use native wrapper type ${numericWrapperType} and convert directly`,
        );
      }
      watNumberBoxRequire(watNumberBoxPop(stack, "number-box struct carrier"), "sent-f64", "number-box struct carrier");
      stack.push("number-wrapper-reference");
      continue;
    }
    if (opcode === "extern.convert_any") {
      const value = watNumberBoxPop(stack, "extern.convert_any");
      if (value !== "i31-reference" && value !== "number-wrapper-reference") {
        throw new Error("extern.convert_any consumed a non-number-box reference");
      }
      stack.push("externref");
      continue;
    }
    throw new Error("unmodelled number-box WAT opcode: " + opcode);
  }
  return stack;
}

async function compileStandalone(source: string) {
  const result = await compile(source, {
    fileName: "issue-680-generator-expression-continuations.ts",
    target: "standalone",
  });
  expect(result.success, result.success ? "" : result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(result.binary), "standalone output must validate").toBe(true);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  return result;
}

async function compileDefault(source: string) {
  const result = await compile(source, {
    fileName: "issue-680-generator-expression-continuations-host.ts",
  });
  expect(result.success, result.success ? "" : result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(result.binary), "default-target output must validate").toBe(true);
  return result;
}

async function runStandalone(source: string): Promise<number> {
  const result = await compileStandalone(source);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return (wrapCompiledExports(result, instance) as { test(): number }).test();
}

describe("#680 native generator expression continuations", () => {
  it("admits a parenthesized bare yield in an object-literal generator method", async () => {
    expect(
      await runStandalone(`
        export function test(): number {
          const holder = {
            *run(): Generator<number | undefined, number, unknown> {
              ((yield));
              return 19;
            },
          };
          const iterator = holder.run();
          const first = iterator.next();
          const done = iterator.next(7);
          return (first.done ? 100 : 0) + (done.done ? 10 : 0) + (done.value as number);
        }
      `),
    ).toBe(29);
  });

  it("evaluates the state prelude before an array-continuation capture", async () => {
    expect(
      await runStandalone(`
        function* g(): Generator<number | undefined, number, unknown> {
          let i = 10;
          [i++, yield];
          return i;
        }
        export function test(): number {
          const iterator = g();
          const first = iterator.next();
          const done = iterator.next(0);
          return (first.done ? 100 : 0) + (done.done ? 0 : 1_000) + (done.value as number);
        }
      `),
    ).toBe(11);
  });

  it("keeps consecutive array-continuation states resumable", async () => {
    expect(
      await runStandalone(`
        function* g(): Generator<number | undefined, number, unknown> {
          let i = 0;
          [i++, yield];
          [i++, yield];
          return i;
        }
        export function test(): number {
          const iterator = g();
          const first = iterator.next();
          const second = iterator.next(0);
          const done = iterator.next(0);
          return (first.done ? 100 : 0) + (second.done ? 10 : 0) + (done.done ? 1 : 0) + (done.value as number);
        }
      `),
    ).toBe(3);
  });

  it("captures object-data-property operands once before yielding", async () => {
    expect(
      await runStandalone(`
        function* g(): Generator<number | undefined, number, unknown> {
          let i = 0;
          ({ before: i++, sent: yield });
          return i;
        }
        export function test(): number {
          const iterator = g();
          const first = iterator.next();
          const done = iterator.next(0);
          return (first.done ? 100 : 0) + (done.done ? 10 : 0) + (done.value as number);
        }
      `),
    ).toBe(11);
  });

  it("does not replay the exact comma-prefix effect after resume", async () => {
    expect(
      await runStandalone(`
        function* g(): Generator<number | undefined, number, unknown> {
          let i = 0;
          ((i++), yield);
          return i;
        }
        export function test(): number {
          const iterator = g();
          const first = iterator.next();
          const done = iterator.next(0);
          return (first.done ? 100 : 0) + (done.done ? 10 : 0) + (done.value as number);
        }
      `),
    ).toBe(11);
  });

  it("compiles and resumes a raw-reference capture without a representation claim", async () => {
    // The bounded statement-position grammar has no faithful representation
    // observation for this raw reference. This remains compile/validate/run
    // coverage, not evidence for a specific ref coercion or boxing route.
    expect(
      await runStandalone(`
        function* g(): Generator<number | undefined, number, unknown> {
          const reference: unknown = "captured";
          [reference, yield];
          return 7;
        }
        export function test(): number {
          const iterator = g();
          const first = iterator.next();
          const done = iterator.next(0);
          return (first.done ? 100 : 0) + (done.done ? 10 : 0) + (done.value as number);
        }
      `),
    ).toBe(17);
  });

  it("keeps adjacent sequential yield controls intact", async () => {
    expect(
      await runStandalone(`
        function* g(): Generator<number | undefined, number, unknown> {
          yield 3;
          ((yield));
          yield 5;
          return 7;
        }
        export function test(): number {
          const iterator = g();
          const first = iterator.next();
          const continuation = iterator.next(1);
          const third = iterator.next(2);
          const done = iterator.next(3);
          return (
            (first.value as number) * 1000 +
            (continuation.done ? 100 : 0) +
            (third.value as number) * 10 +
            (done.done ? 1 : 0)
          );
        }
      `),
    ).toBe(3051);
  });

  it("runs the prelude-sensitive continuation on the default gc/host target", async () => {
    const result = await compileDefault(`
      function* g(): Generator<number | undefined, number, unknown> {
        let i = 10;
        [i++, yield];
        return i;
      }
      export function test(): number {
        const iterator = g();
        const first = iterator.next();
        const done = iterator.next(0);
        return (first.done ? 100 : 0) + (done.done ? 0 : 1_000) + (done.value as number);
      }
    `);
    expect(result.imports.filter(({ module }) => module === "env").map(({ name }) => name)).not.toContain(
      "__create_generator",
    );
    const imports = buildImports(result.imports, undefined, result.stringPool);
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    imports.setExports?.(instance.exports as Record<string, Function>);
    expect((wrapCompiledExports(result, instance) as { test(): number }).test()).toBe(11);

    const canonicalPrefix = await compileDefault(`
      function* g(): Generator<number | undefined, number, unknown> {
        [undefined, yield, null];
        return 7;
      }
      export function test(): number {
        const iterator = g();
        iterator.next();
        return iterator.next().done ? 1 : 0;
      }
    `);
    // (#6979 S7-f, #7010) The canonical prefix used to keep the eager
    // `__create_generator` host buffer; that buffer is retired, so the shape
    // lowers natively on the default target too and must answer the same.
    expect(canonicalPrefix.imports.filter(({ module }) => module === "env").map(({ name }) => name)).not.toContain(
      "__create_generator",
    );
    const prefixImports = buildImports(canonicalPrefix.imports, undefined, canonicalPrefix.stringPool);
    const prefixInstance = (await WebAssembly.instantiate(canonicalPrefix.binary, canonicalPrefix.importObject))
      .instance;
    prefixImports.setExports?.(prefixInstance.exports as Record<string, Function>);
    expect((prefixInstance.exports as { test(): number }).test()).toBe(1);
  });
});
