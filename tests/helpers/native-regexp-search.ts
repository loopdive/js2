// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { reserveNativeStaticRegExpVm } from "../../src/backend/wasmgc/resources/native-regexp-vm.js";
import { emitBinary } from "../../src/emit/binary.js";
import { createEmptyModule } from "../../src/ir/types.js";
import { compileRegExpLiteralTable } from "../../src/regexp-compiler/literal-table.js";
import { REGEX_DIRECT_MARKER } from "../../src/runtime/contracts/regexp-bytecode.js";
import { directPatternSteps } from "../../src/runtime/wasmgc/values/regexp-direct/program-flow.js";
import type { Instr, ValType } from "../../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../../src/wasm/model/neutral-instructions.js";
import { PhysicalModuleReservations } from "../../src/wasm/physical/module-reservations.js";

const I32: ValType = { kind: "i32" };
const get = (index: number): Instr & NeutralInstr => ({ op: "local.get", index });
const int = (value: number): Instr & NeutralInstr => ({ op: "i32.const", value });

export interface RegExpSearch {
  readonly text: string;
  /** Where the searched string starts in `text`; it ends `behind` units before the end. */
  readonly offset?: number;
  readonly behind?: number;
  readonly start?: number;
  readonly sticky?: boolean;
}

export interface SearchedPattern {
  readonly pattern: string;
  readonly flags: string;
  readonly direct: boolean;
  /** The captures of the first match, "no match", or the trap; from the interpreter or, where there is one, the function. */
  search(engine: "interpreter" | "direct", search: RegExpSearch): readonly number[] | string;
}

/** A module that holds the native RegExp search over the literals, each both as a program and as its own function. */
export function nativeRegExpSearches(
  literals: readonly { readonly pattern: string; readonly flags: string }[],
): SearchedPattern[] {
  const plan = compileRegExpLiteralTable(literals);
  if (plan.kind !== "compiled") throw new Error(plan.detail);
  const programs = plan.rows.map((row) => row.program);
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  const units = tx.reserveType("utf16", { kind: "array", name: "utf16", element: { kind: "i16" }, mutable: true });
  const vm = reserveNativeStaticRegExpVm(tx, "regexp", units, undefined, programs);
  const words = vm.words.typeIndex;
  const text = tx.reserveGlobal("text", "text", { kind: "ref", typeIdx: units.typeIndex }, true);
  const captures = tx.reserveGlobal("captures", "captures", { kind: "ref", typeIdx: words }, true);
  const reserve = (name: string, params: number, results: number) =>
    tx.reserveFunction(name, name, { params: Array(params).fill(I32), results: Array(results).fill(I32) });
  const make = reserve("make", 1, 0);
  const put = reserve("put", 2, 0);
  const capture = reserve("capture", 1, 1);
  const searches = programs.map((_, index) => reserve(`search${index}`, 5, 1));
  tx.freezeReservations();

  vm.fill([{ op: "unreachable" }]);
  const [textGlobal, captureGlobal] = [tx.physicalIndex(text), tx.physicalIndex(captures)];
  tx.fillGlobal(text, [int(0), { op: "array.new_default", typeIdx: units.typeIndex }]);
  tx.fillGlobal(captures, [int(0), { op: "array.new_default", typeIdx: words }]);
  tx.fillFunction(make, {
    locals: [],
    body: [get(0), { op: "array.new_default", typeIdx: units.typeIndex }, { op: "global.set", index: textGlobal }],
  });
  tx.fillFunction(put, {
    locals: [],
    body: [{ op: "global.get", index: textGlobal }, get(0), get(1), { op: "array.set", typeIdx: units.typeIndex }],
  });
  tx.fillFunction(capture, {
    locals: [],
    body: [{ op: "global.get", index: captureGlobal }, get(0), { op: "array.get", typeIdx: words }],
  });
  const constants = (values: readonly number[]): Instr[] => [
    ...values.map(int),
    { op: "array.new_fixed", typeIdx: words, length: values.length },
  ];
  const slots = programs.map(({ nGroups, nScratch }) => 2 * nGroups + nScratch);
  const direct = programs.map((program) => directPatternSteps(program) !== undefined);
  programs.forEach((program, index) => {
    tx.fillFunction(searches[index]!, {
      locals: [],
      body: [
        int(-1),
        int(slots[index]!),
        { op: "array.new", typeIdx: words },
        { op: "global.set", index: captureGlobal },
        get(0),
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "ref", typeIdx: words } },
          then: constants(direct[index] ? [REGEX_DIRECT_MARKER, index] : program.prog),
          else: constants(program.prog),
        },
        ...constants(program.classTable),
        int(slots[index]!),
        { op: "global.get", index: textGlobal },
        ...[1, 2, 3, 4].map(get),
        { op: "global.get", index: captureGlobal },
        { op: "call", funcIdx: vm.search.handle },
      ],
    });
  });
  [make, put, capture, ...searches].forEach((fn, index) =>
    tx.defineExport(`export:${index}`, ["make", "put", "capture"][index] ?? `search${index - 3}`, fn),
  );
  tx.seal();

  const wasm = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(emitBinary(module))));
  const exports = wasm.exports as Record<string, (...args: number[]) => number>;
  return plan.rows.map(({ pattern, flags }, index) => ({
    pattern,
    flags,
    direct: direct[index]!,
    search(engine, { text: subject, offset = 0, behind = 0, start = 0, sticky = false }) {
      exports.make!(subject.length);
      for (let i = 0; i < subject.length; i++) exports.put!(i, subject.charCodeAt(i));
      const length = subject.length - offset - behind;
      try {
        if (!exports[`search${index}`]!(engine === "direct" ? 1 : 0, offset, length, start, sticky ? 1 : 0))
          return "no match";
      } catch (error) {
        return String((error as Error).message);
      }
      return Array.from({ length: 2 * programs[index]!.nGroups }, (_, slot) => exports.capture!(slot));
    },
  }));
}
