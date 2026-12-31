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
import { opNumber } from "../../../wasm/physical/operation-numbers.js";
import { type Packed, type PackedFunction, packFunction } from "../../../wasm/physical/packed-code.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { GlobalDef, ProgramTextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import { nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { calleeIn, importCount, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { ModuleAdditions } from "../module-additions.js";
import { SOURCE_TEXT_SLOT } from "../resources/native-slot-carriers.js";
import { getGlobal } from "../startup/code.js";
import { isExternal } from "../startup/object-types.js";
import { type LiteralText, literalTexts, type UseOfText } from "./literal-texts.js";
import { decodeText, readText, storedTextType, type StringForm, TEXT_BYTES, unreadText } from "./text-reader.js";
import { storeTexts, type TextStore } from "./text-store.js";

type ProgramModule = Packed<PhysicalModuleStorage<LoweredInstr> & { readonly programTexts?: ProgramTextSlots }>;

const CALL = opNumber("call");
const GLOBAL_GET = opNumber("global.get");
const I32_CONST = opNumber("i32.const");
const STRUCT_GET = opNumber("struct.get");
const TO_EXTERNAL = opNumber("extern.convert_any");

/** Globals reserved by the startup loader for function sources. */
export interface SourceGlobals {
  readonly first: number;
  readonly texts: readonly LiteralText[];
}

/** `started`: whether the program's top-level code ran already, and put together the strings it needed. */
export function withStoredTexts<M extends ProgramModule>(module: M, started: boolean, sources?: SourceGlobals): M {
  const useOf = usesOfTexts(module);
  const kept = sources?.texts ?? [];
  const literals = literalTexts(module, useOf, kept[0]?.form);
  const form = kept[0]?.form ?? literals.values().next().value?.form;
  if (!form) return module;
  const oversized = started ? [] : (module.programTexts?.oversized ?? []);
  const store = storeTexts([...oversized, ...kept, ...literals.values()].map(({ text }) => text));
  return new StoredTexts(module, form, store).rewrite(literals, oversized, useOf, sources);
}

/**
 * A text is kept if it is the last argument of the function that keeps source texts, and a message if it is the argument
 * of one that makes an error, before the number of the error's kind if that takes one.
 */
function usesOfTexts(module: ProgramModule): UseOfText {
  const { code, programTexts } = module;
  const callee = calleeIn(module);
  const functionAt = (handle: number): number => physicalFunctionIndex(module, handle);
  const keeper = programTexts?.keepSourceText === undefined ? undefined : functionAt(programTexts.keepSourceText);
  const errorMakers = new Set(programTexts?.makeError.map(functionAt));
  return (row, end) => {
    let next = row + 1;
    if (next < end && code.op[next] === TO_EXTERNAL) next++;
    const takesKind = next < end && code.op[next] === I32_CONST;
    if (takesKind) next++;
    const target = next < end ? callee(next) : undefined;
    if (target === undefined) return "read";
    if (errorMakers.has(target)) return "message";
    return target === keeper && !takesKind ? "kept" : "read";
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
    useOf: UseOfText,
    sources?: SourceGlobals,
  ): M {
    const module = this.#module;
    const first = importCount(module, "global");
    const globals = module.globals.map((global, index) => {
      const literal = literals.get(first + index);
      return literal ? this.#global(global.name, literal.text) : global;
    });
    if (sources)
      globals.splice(sources.first, 0, ...sources.texts.map(({ text }, i) => this.#global(`__source_${i}`, text)));
    const makers = new Map(
      oversized.map(({ make, text }, index) => {
        const global = globals.push(this.#global(`__strtext_${index}`, text)) - 1;
        return [physicalFunctionIndex(module, make), first + global];
      }),
    );
    this.#rewriteCode(literals, makers, useOf);
    const { code } = module;
    const pack = (fn: WasmFunction): PackedFunction => packFunction(code, fn);
    const imported = importCount(module, "func");
    const functions = module.functions.map((fn, index) => {
      const text = makers.get(imported + index);
      return text === undefined ? fn : { ...fn, locals: [], list: code.pack([getGlobal(text), call(this.#read)]) };
    });
    const { types, functions: added } = this.#added;
    return {
      ...module,
      types: [...module.types, ...types],
      globals,
      functions: [...functions, ...added.map(pack)],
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

  /** `makers`: the functions that give a text, each with the new global of its text. */
  #rewriteCode(
    literals: ReadonlyMap<number, LiteralText>,
    makers: ReadonlyMap<number, number>,
    useOf: UseOfText,
  ): void {
    const { code } = this.#module;
    const kept = this.#keptSourceText();
    const textOf = (op: number, operand: number): number | undefined => {
      if (op === GLOBAL_GET) return literals.has(operand) ? operand : undefined;
      return op === CALL && makers.size ? makers.get(physicalFunctionIndex(this.#module, operand)) : undefined;
    };
    for (let list = 0; list < code.lists; list++) {
      const end = code.end(list);
      code.replaceRows(list, (row) => {
        const op = code.op[row]!;
        if (op !== GLOBAL_GET && op !== CALL && op !== STRUCT_GET) return;
        const [first, second] = [code.word(row, 0), code.word(row, 1)];
        const text = textOf(op, first);
        if (text !== undefined) return [getGlobal(text), ...(useOf(row, end) === "kept" ? [] : [call(this.#read)])];
        const type = op === STRUCT_GET ? kept(first, second) : undefined;
        return type && [{ op: "struct.get", typeIdx: first, fieldIdx: second }, call(this.#sourceText(type))];
      });
    }
  }

  /** The type of a field, if a function keeps its source text there. */
  #keptSourceText(): (typeIdx: number, fieldIdx: number) => ValType | undefined {
    const { entries } = indexPhysicalTypes(this.#module.types);
    return (typeIdx, fieldIdx) => {
      const definition = entries[typeIdx]?.definition;
      const type = definition?.kind === "sub" ? definition.type : definition;
      const field = type?.kind === "struct" ? type.fields[fieldIdx] : undefined;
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
