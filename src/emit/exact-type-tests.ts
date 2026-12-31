// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9938) Asks for the exact type of an object first. Wasmtime compares two numbers in place where the type asked for is
 * final. For an object of a subtype it calls its runtime, which looks the pair up in a table: a third of Acorn's time.
 *
 * Every object of a type that can have subtypes is made of an added final subtype with the same fields. A closed module
 * then knows the final types below each type, and to test for that type is to test for each of them in turn.
 *
 * Binaryen must run before. It writes equal types once, while two of them here would get two final types that no longer
 * are the same. And it copies fewer functions into others when their code has grown by these tests.
 */
import { codeImmediates, Reader, visitGlobalValues } from "../wasm/code-immediates.js";
import { canRewriteCode } from "./cold-arm-types.js";
import { WasmEncoder } from "./encoder.js";
import { GC, OP, SECTION, TYPE } from "./opcodes.js";
import { type EncodedType, readTypes } from "./type-section.js";

/** So many types are asked for one by one. A wider family, such as all closures of a program, keeps the general test. */
const MOST_ASKED = 16;

/** The heap type that every asked reference has: comparing two references needs `eq`, and `any` is above it. */
type Operand = typeof TYPE.eq | typeof TYPE.any;
type Asked = typeof GC.ref_test | typeof GC.ref_cast;
/** The final types with objects below a type, and whether these are all. */
type Family = { readonly finals: readonly number[]; readonly isWhole: boolean };
/** An instruction with one type index, in the payload of its section. */
type Site = { readonly sub: number; readonly type: number; readonly start: number; readonly end: number };
type Section = { readonly id: number; readonly payload: Uint8Array };

const code = (write: (out: WasmEncoder) => void): Uint8Array => {
  const out = new WasmEncoder();
  write(out);
  return out.finish();
};

function readSections(binary: Uint8Array): Section[] {
  const r = new Reader(binary);
  r.skip(8);
  const sections: Section[] = [];
  while (r.pos < binary.length) sections.push({ id: r.byte(), payload: r.blob() });
  return sections;
}

/** The type indices of the imported functions; nothing where something else is imported. */
function importedFunctions(payload: Uint8Array | undefined): number[] | undefined {
  if (!payload) return [];
  const r = new Reader(payload);
  const types: number[] = [];
  for (let count = r.u32(); count--; ) {
    r.blob();
    r.blob();
    if (r.byte() !== 0) return;
    types.push(r.u32());
  }
  return types;
}

/** The indices of the exported functions; nothing where a table, a global or a tag could hand an object over. */
function exportedFunctions(payload: Uint8Array | undefined): number[] | undefined {
  if (!payload) return [];
  const r = new Reader(payload);
  const functions: number[] = [];
  for (let count = r.u32(); count--; ) {
    r.blob();
    const kind = r.byte();
    const index = r.u32();
    if (kind === 0) functions.push(index);
    else if (kind !== 2) return;
  }
  return functions;
}

/** Whether the segments for tables only list functions: a segment of expressions could make objects as well. */
function onlyListsFunctions(payload: Uint8Array | undefined): boolean {
  if (!payload) return true;
  const r = new Reader(payload);
  for (let count = r.u32(); count--; ) {
    const flags = r.u32();
    if (flags & 4) return false;
    if (!(flags & 1)) {
      if (flags & 2) r.u32();
      if (r.byte() !== OP.i32_const) return false;
      r.sleb();
      if (r.byte() !== OP.end) return false;
    }
    if (flags & 3) r.byte();
    for (let functions = r.u32(); functions--; ) r.u32();
  }
  return true;
}

const isNumeric = ([type]: Uint8Array): boolean => type! >= TYPE.v128 && type! <= TYPE.i32;

/** Where the code or the globals make an object, or ask for a type and give the answer for null as for any other. */
function sitesOf(payload: Uint8Array, visit: typeof visitGlobalValues): Site[] {
  const sites: Site[] = [];
  const r = new Reader(payload);
  visit(payload, (start, opcode, sub) => {
    if (opcode !== GC.prefix) return;
    if (sub !== GC.struct_new && sub !== GC.struct_new_default && sub !== GC.ref_test && sub !== GC.ref_cast) return;
    r.pos = start + 1;
    r.u32();
    // An abstract heap type is negative.
    const type = sub === GC.ref_test || sub === GC.ref_cast ? r.sleb() : r.u32();
    if (type >= 0) sites.push({ sub, type, start, end: r.pos });
  });
  return sites;
}

const makesObject = ({ sub }: Site): boolean => sub === GC.struct_new || sub === GC.struct_new_default;

class ExactTypes {
  /** What stands behind the types of the module: one recursion group, then the signatures of blocks and functions. */
  readonly #added = new WasmEncoder();
  #groups = 0;
  #typeCount: number;
  /** The added final type of each open type that has objects. */
  readonly #exact = new Map<number, number>();
  readonly #families = new Map<number, Family>();
  readonly #signatures = new Map<number | undefined, number>();
  /** The place among the added functions of the one that asks for the types behind the first. */
  readonly #others = new Map<string, number>();
  readonly functions: { readonly signature: number; readonly body: Uint8Array }[] = [];

  constructor(
    private readonly types: readonly EncodedType[],
    objects: readonly Site[],
    private readonly functionCount: number,
    private readonly operand: Operand,
  ) {
    this.#typeCount = types.length;
    const made = new Map<number, number>();
    for (const { type } of objects) made.set(type, (made.get(type) ?? 0) + 1);
    this.#addExactTypes([...made.keys()]);
    this.#collectFamilies(made);
  }

  get isEmpty(): boolean {
    return !this.#exact.size;
  }

  typeSection(payload: Uint8Array): Uint8Array {
    return withMore(payload, this.#groups, this.#added.finish());
  }

  /**
   * They share a recursion group with a type of its own: alone, one could be the same type as a final subtype with the
   * same fields that the program tells apart.
   */
  #addExactTypes(made: readonly number[]): void {
    const open = made.filter((type) => !this.types[type]!.final);
    if (!open.length) return;
    this.#groups++;
    this.#added.byte(TYPE.rec);
    this.#added.u32(open.length + 1);
    for (const type of open) {
      this.#exact.set(type, this.#typeCount++);
      this.#added.bytes([TYPE.sub_final, 1]);
      this.#added.u32(type);
      this.#added.bytes(this.types[type]!.body);
    }
    this.#added.bytes([TYPE.struct, 0]);
    this.#typeCount++;
  }

  /** The types that the most places make objects of come first. */
  #collectFamilies(made: ReadonlyMap<number, number>): void {
    const below = new Map<number, number[]>();
    for (const [type] of [...made].sort(([, left], [, right]) => right - left)) {
      const final = this.#exact.get(type) ?? type;
      for (let at: number | undefined = type; at !== undefined; at = this.types[at]!.parent) {
        const finals = below.get(at);
        if (finals) finals.push(final);
        else below.set(at, [final]);
      }
    }
    for (const [type, finals] of below)
      if (!this.types[type]!.final)
        this.#families.set(type, { finals: finals.slice(0, MOST_ASKED), isWhole: finals.length <= MOST_ASKED });
  }

  /** What stands in the place of an instruction; nothing where it stays. */
  replacement(site: Site): Uint8Array | undefined {
    const { sub, type } = site;
    if (makesObject(site)) return this.#exact.has(type) ? typed(sub, this.#exact.get(type)!) : undefined;
    const family = this.#families.get(type);
    if (!family) return;
    const [first, ...others] = family.finals as [number, ...number[]];
    if (!others.length) return typed(sub, first);
    return code((out) => {
      const askInTurn = (): void => {
        out.bytes(leaveWith(this.operand, true, first));
        out.byte(OP.call);
        out.u32(this.#other(sub as Asked, type, others, family.isWhole));
      };
      if (sub === GC.ref_cast) {
        this.#block(out, type);
        askInTurn();
      } else {
        this.#block(out, undefined);
        this.#block(out, first);
        askInTurn();
        out.bytes([OP.br, 1, OP.end, OP.drop, OP.i32_const, 1]);
      }
      out.byte(OP.end);
    });
  }

  #block(out: WasmEncoder, result: number | undefined): void {
    out.byte(OP.block);
    out.i32(this.#signature(result));
  }

  /** The type of a block or function that takes a reference and gives an object of type `result`, or a truth value. */
  #signature(result: number | undefined): number {
    const known = this.#signatures.get(result);
    if (known !== undefined) return known;
    const index = this.#typeCount++;
    this.#signatures.set(result, index);
    this.#groups++;
    this.#added.bytes([TYPE.func, 1, TYPE.ref_null, this.operand, 1]);
    if (result === undefined) this.#added.byte(TYPE.i32);
    else {
      this.#added.byte(TYPE.ref);
      this.#added.i32(result);
    }
    return index;
  }

  #other(sub: Asked, type: number, finals: readonly number[], isWhole: boolean): number {
    const key = `${sub} ${type}`;
    const known = this.#others.get(key);
    if (known !== undefined) return known;
    const index = this.functionCount + this.functions.length;
    this.#others.set(key, index);
    const isTest = sub === GC.ref_test;
    const body = isTest ? isOneOf(finals, isWhole ? undefined : type, this.operand) : asOneOf(finals, type);
    this.functions.push({ signature: this.#signature(isTest ? undefined : type), body });
    return index;
  }
}

const typed = (sub: number, type: number): Uint8Array =>
  code((out) => {
    out.bytes([GC.prefix, sub]);
    out.i32(type);
  });

/** Leaves the innermost block with the reference on the stack where it is an object of the type. */
const leaveWith = (from: number, isNullable: boolean, type: number): Uint8Array =>
  code((out) => {
    out.bytes([GC.prefix, GC.br_on_cast, Number(isNullable), 0, from]);
    out.i32(type);
  });

const EMPTY_BLOCK = 0x40;
/** An engine compares a reference known to be a struct without asking first whether it is null or a small integer. */
const STRUCT_LOCAL = [1, 1, TYPE.ref, TYPE.struct_ht];
const REFERENCE = [OP.local_get, 0];
const STRUCT = [OP.local_get, 1];

/** `general` is the type to ask for behind the final ones, where these are not all. */
const isOneOf = (finals: readonly number[], general: number | undefined, operand: Operand): Uint8Array =>
  code((out) => {
    out.bytes([...STRUCT_LOCAL, OP.block, TYPE.ref, TYPE.struct_ht, ...REFERENCE]);
    out.bytes([GC.prefix, GC.br_on_cast, 1, 0, operand, TYPE.struct_ht]);
    out.bytes([OP.drop, OP.i32_const, 0, OP.return, OP.end, OP.local_set, 1]);
    for (const type of finals) {
      out.bytes(STRUCT);
      out.bytes(typed(GC.ref_test, type));
      out.bytes([OP.if, EMPTY_BLOCK, OP.i32_const, 1, OP.return, OP.end]);
    }
    if (general === undefined) out.bytes([OP.i32_const, 0]);
    else {
      out.bytes(STRUCT);
      out.bytes(typed(GC.ref_test, general));
    }
    out.byte(OP.end);
  });

/** The general cast at the end traps for a struct that is none, as before. */
const asOneOf = (finals: readonly number[], general: number): Uint8Array =>
  code((out) => {
    out.bytes([...STRUCT_LOCAL, ...REFERENCE, GC.prefix, GC.ref_cast, TYPE.struct_ht, OP.local_set, 1]);
    out.bytes([OP.block, TYPE.ref]);
    out.i32(general);
    for (const type of finals) {
      out.bytes(STRUCT);
      out.bytes(leaveWith(TYPE.struct_ht, false, type));
      out.byte(OP.drop);
    }
    out.bytes(STRUCT);
    out.bytes(typed(GC.ref_cast, general));
    out.bytes([OP.end, OP.end]);
  });

/** A vector with `count` more entries, which `added` holds. */
const withMore = (vector: Uint8Array, count: number, added: Uint8Array): Uint8Array =>
  code((out) => {
    const r = new Reader(vector);
    out.u32(r.u32() + count);
    out.bytes(vector.subarray(r.pos));
    out.bytes(added);
  });

/** `bytes` from `from` to `to` with the replacements of the sites in between, which `sites` gives in order. */
function rewritten(out: WasmEncoder, bytes: Uint8Array, from: number, to: number, sites: Site[], exact: ExactTypes) {
  let at = from;
  while (sites.length && sites.at(-1)!.start < to) {
    const site = sites.pop()!;
    const next = exact.replacement(site);
    if (!next) continue;
    out.bytes(bytes.subarray(at, site.start));
    out.bytes(next);
    at = site.end;
  }
  out.bytes(bytes.subarray(at, to));
}

function rewrittenBodies(payload: Uint8Array, sites: Site[], exact: ExactTypes): Uint8Array {
  const inReverse = sites.slice().reverse();
  const bodies = code((out) => {
    const r = new Reader(payload);
    for (let count = r.u32(); count--; ) {
      const { length } = r.blob();
      const body = code((inner) => rewritten(inner, payload, r.pos - length, r.pos, inReverse, exact));
      out.u32(body.length);
      out.bytes(body);
    }
  });
  const count = new Reader(payload).u32();
  // Rewriting the program's bodies has asked for all of them.
  const added = code((out) => {
    for (const { body } of exact.functions) {
      out.u32(body.length);
      out.bytes(body);
    }
  });
  return code((out) => {
    out.u32(count + exact.functions.length);
    out.bytes(bodies);
    out.bytes(added);
  });
}

/** `binary` itself where it is not closed, or holds a section whose content would no longer be right. */
export function askExactTypes(binary: Uint8Array): Uint8Array {
  // For an `anyref` an engine also asks whether it is a Wasm object at all. Few programs have one.
  for (const operand of [TYPE.eq, TYPE.any] as const) {
    const next = withExactTypes(binary, operand);
    if (next === binary || WebAssembly.validate(next as BufferSource)) return next;
  }
  return binary;
}

function withExactTypes(binary: Uint8Array, operand: Operand): Uint8Array {
  const sections = readSections(binary);
  const payloadOf = (id: number) => sections.find((section) => section.id === id)?.payload;
  if (!canRewriteCode(sections) || !onlyListsFunctions(payloadOf(SECTION.element))) return binary;
  const [typeSection, functionSection, codeSection] = [SECTION.type, SECTION.function, SECTION.code].map(payloadOf);
  const imported = importedFunctions(payloadOf(SECTION.import));
  const exported = exportedFunctions(payloadOf(SECTION.export));
  const types = typeSection && readTypes(typeSection);
  if (!types || !functionSection || !codeSection || !imported || !exported) return binary;
  const declared = new Reader(functionSection);
  const signatures = [...imported, ...Array.from({ length: declared.u32() }, () => declared.u32())];
  // No object of its types comes from elsewhere.
  const outside = [...imported, ...exported.map((index) => signatures[index]!)].map((index) => types[index]!);
  if (!outside.every(({ params, results }) => [...params, ...results].every(isNumeric))) return binary;

  const globalSection = payloadOf(SECTION.global);
  const globalSites = globalSection ? sitesOf(globalSection, visitGlobalValues) : [];
  const codeSites = sitesOf(codeSection, (payload, visit) => void codeImmediates(payload, visit, false));
  const exact = new ExactTypes(types, [...globalSites, ...codeSites].filter(makesObject), signatures.length, operand);
  if (exact.isEmpty) return binary;

  const bodies = rewrittenBodies(codeSection, codeSites, exact);
  const next = new Map<number, Uint8Array>([
    [SECTION.code, bodies],
    [SECTION.type, exact.typeSection(typeSection)],
    [
      SECTION.function,
      withMore(
        functionSection,
        exact.functions.length,
        code((out) => exact.functions.forEach(({ signature }) => out.u32(signature))),
      ),
    ],
  ]);
  if (globalSection) {
    const inReverse = globalSites.reverse();
    next.set(
      SECTION.global,
      code((out) => rewritten(out, globalSection, 0, globalSection.length, inReverse, exact)),
    );
  }
  return code((out) => {
    out.bytes(binary.subarray(0, 8));
    for (const { id, payload } of sections) out.section(id, (section) => section.bytes(next.get(id) ?? payload));
  });
}
