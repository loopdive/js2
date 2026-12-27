// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) Long texts in a data segment instead of in the initial values of globals, where a character takes two or
// three bytes. Such a value cannot be read from a segment, so the global gets an object that says where the text is, and
// its string is made on the first use. A function keeps that object as its source text, and the string is made when
// something asks for it.
//
// The pass comes after those that know a string by its global, and after a start that ran while compiling: what that
// start read is among its objects, and what only it needed is gone.

import { call, get, I32, op, when } from "../../../wasm/model/instruction-builders.js";
import { rewriteInstructions, withBody } from "../../../wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import type { GlobalDef, ProgramTextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { gcInstruction } from "../../../wasm/physical/neutral-to-gc.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { importCount, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { ModuleAdditions } from "../module-additions.js";
import { SOURCE_TEXT_SLOT } from "../resources/native-slot-carriers.js";
import { getGlobal } from "../startup/code.js";
import { isExternal } from "../startup/object-types.js";
import { type KeepsText, type LiteralText, literalTexts } from "./literal-texts.js";
import { decodeText, readText, storedTextType, type StringForm, TEXT_BYTES, unreadText } from "./text-reader.js";
import { storeTexts, type TextStore } from "./text-store.js";

type ProgramModule = PhysicalModuleStorage<LoweredInstr> & { readonly programTexts?: ProgramTextSlots };

/** `started`: whether the program's top-level code ran already, and put together the strings it needed. */
export function withStoredTexts<M extends ProgramModule>(module: M, started: boolean): M {
  const keepsText = sourceTextKeepers(module);
  const literals = literalTexts(module, keepsText);
  const form = [...literals.values()][0]?.form;
  if (!form) return module;
  const oversized = started ? [] : (module.programTexts?.oversized ?? []);
  const store = storeTexts([...oversized, ...literals.values()].map(({ text }) => text));
  return new StoredTexts(module, form, store).rewrite(literals, oversized, keepsText);
}

/**
 * Whether the text that `body[at]` pushes goes to the function that keeps its last argument as the source text of a
 * function object.
 */
function sourceTextKeepers(module: ProgramModule): KeepsText {
  const keeper = module.programTexts?.keepSourceText;
  if (keeper === undefined) return () => false;
  const target = physicalFunctionIndex(module, keeper);
  return (body, at) => {
    const op = body[at + 1]?.op;
    const next = body[op === "value.from_object" || op === "extern.convert_any" ? at + 2 : at + 1];
    return next?.op === "call" && physicalFunctionIndex(module, next.funcIdx) === target;
  };
}

class StoredTexts<M extends ProgramModule> {
  readonly #module: M;
  readonly #form: StringForm;
  readonly #store: TextStore;
  readonly #added: ModuleAdditions;
  readonly #stored: number;
  readonly #read: number;
  /** The functions that make the string of what a function keeps as its source text, by the kind of that value. */
  readonly #sourceTexts = new Map<ValType["kind"], number>();

  constructor(module: M, form: StringForm, store: TextStore) {
    this.#module = module;
    this.#form = form;
    this.#store = store;
    const functions = importCount(module, "func") + module.functions.length;
    this.#added = new ModuleAdditions({
      type: indexPhysicalTypes(module.types).entries.length,
      function: functions,
      global: importCount(module, "global") + module.globals.length,
      data: module.dataSegments.length,
    });
    this.#stored = this.#added.type(storedTextType(form.string));
    const { data } = this.#added.free;
    const decode = decodeText(this.#added.type(TEXT_BYTES), form.characters, data);
    const characters: ValType = { kind: "ref", typeIdx: form.characters };
    const decoder = this.#added.function("__decode_text", characters, decode.body, decode.locals, [I32, I32, I32]);
    const read = readText(this.#stored, form, decoder);
    this.#read = this.#added.function("__stored_text", { kind: "ref", typeIdx: form.string }, read, [], [this.#object]);
  }

  get #object(): ValType {
    return { kind: "ref", typeIdx: this.#stored };
  }

  rewrite(
    literals: ReadonlyMap<number, LiteralText>,
    oversized: ProgramTextSlots["oversized"],
    keepsText: KeepsText,
  ): M {
    const module = this.#module;
    const first = importCount(module, "global");
    const globals = module.globals.map((global, index) => {
      const literal = literals.get(first + index);
      return literal ? this.#global(global.name, literal.text) : global;
    });
    const makers = new Map(
      oversized.map(({ make, text }, index) => {
        globals.push(this.#global(`__strtext_${index}`, text));
        return [physicalFunctionIndex(module, make), this.#added.free.global + index];
      }),
    );
    const textOf = (instr: LoweredInstr): number | undefined => {
      if (instr.op === "global.get" && literals.has(instr.index)) return instr.index;
      return instr.op === "call" ? makers.get(physicalFunctionIndex(module, instr.funcIdx)) : undefined;
    };
    const rewritten = this.#code(textOf, keepsText);
    const imported = importCount(module, "func");
    const functions = module.functions.map((fn, index): WasmFunction<LoweredInstr> => {
      const text = makers.get(imported + index);
      return text === undefined
        ? withBody(fn, rewritten(fn.body))
        : { ...fn, locals: [], body: [getGlobal(text), call(this.#read)] };
    });
    const { types, functions: added } = this.#added;
    return {
      ...module,
      types: [...module.types, ...types],
      globals,
      functions: [...functions, ...added],
      dataSegments: [...module.dataSegments, { offset: 0, bytes: this.#store.bytes, passive: true }],
    };
  }

  #global(name: string, text: string): GlobalDef {
    const init = unreadText(
      this.#stored,
      this.#form.string,
      this.#store.places.get(text)!,
      nativeStringLiteralHash(text),
    );
    return { name, type: this.#object, mutable: false, init };
  }

  /** Rewrites code: `textOf` answers the global of the text that an instruction pushes. */
  #code(
    textOf: (instr: LoweredInstr) => number | undefined,
    keepsText: KeepsText,
  ): (body: LoweredInstr[]) => LoweredInstr[] {
    const kept = this.#keptSourceText();
    return rewriteInstructions((body, at) => {
      const instr = body[at]!;
      const text = textOf(instr);
      if (text !== undefined) return [getGlobal(text), ...(keepsText(body, at) ? [] : [call(this.#read)])];
      const type = kept(instr);
      return type && [instr, call(this.#sourceText(type))];
    });
  }

  /** The type of the value, where an instruction reads what a function keeps as its source text. */
  #keptSourceText(): (instr: LoweredInstr) => ValType | undefined {
    const { entries } = indexPhysicalTypes(this.#module.types);
    return (instr) => {
      if (instr.op !== "record.get" && instr.op !== "struct.get") return undefined;
      const read = gcInstruction(instr) as Extract<Instr, { op: "struct.get" }>;
      const definition = entries[read.typeIdx]?.definition;
      const type = definition?.kind === "sub" ? definition.type : definition;
      const field = type?.kind === "struct" ? type.fields[read.fieldIdx] : undefined;
      return field?.name === SOURCE_TEXT_SLOT.name ? field.type : undefined;
    };
  }

  #sourceText(type: ValType): number {
    const known = this.#sourceTexts.get(type.kind);
    if (known !== undefined) return known;
    const external = isExternal(type);
    const value = [get(0), ...(external ? [op("any.convert_extern")] : [])];
    const string: Instr[] = [
      ...value,
      { op: "ref.cast", typeIdx: this.#stored },
      call(this.#read),
      ...(external ? [op("extern.convert_any")] : []),
    ];
    const body = [...value, { op: "ref.test", typeIdx: this.#stored } as const, when(string, [get(0)], type)];
    const made = this.#added.function("__source_text", type, body, [], [type]);
    this.#sourceTexts.set(type.kind, made);
    return made;
  }
}
