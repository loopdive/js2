// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441, #9466, ADR-0017) The collector for what a program keeps. A region gives back all that a call or the passes of a
// loop allocated, or nothing, so one object that stays keeps the rest of the memory too. The collector runs at two places
// where it can find every reference without help from the code that made it:
// - before a call of the host begins. No function of the module is active then, and it can move the whole heap;
// - before a pass of a loop. It moves only what lies behind the place where the heap ended when the loop began to run. The
//   functions that called this one, and the operands below the loop, got their values before, so they refer to nothing
//   there. That leaves the variables of the function itself, globals and older objects.
//
// (#9665) Before a call it moves only what was made since the last collection there: what survived one mostly stays. The
// references from older objects to newer ones come from a table (`remembered-objects.ts`), since looking at all older objects
// would take as long as they are many. When the heap has doubled everything moves.
//
// It copies what can be reached behind the top of the heap, in the order in which it finds it, and moves the copies down
// to where the first object that may move was. Every reference is written once, with the address the object has in the end.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, I64, i32, i64, loop, op, readGlobal, set, tee, when, writeGlobal } from "./emit.js";
import type { LoweredGlobal } from "./function-lowering.js";
import type { ModuleSink } from "./module-sink.js";
import { ELEMENT, RememberedObjects } from "./remembered-objects.js";
import { type FieldLayout, HEADER_COUNT, HEADER_TYPE, type Layouts, load, store } from "./record-layout.js";
import { REGION_SIZE, type StaticImage } from "./static-image.js";
import { TypeSwitch } from "./type-switch.js";
import { isAddress, unboxAddress } from "./value-code.js";
import type { WeakRecords } from "./weak-records.js";

type ModuleVariable = Pick<LoweredGlobal, "type" | "index">;

/**
 * The heap doubles before the collector looks at it again, and it grows by this many bytes at least. A collection before a
 * call reads everything the program keeps, one in a loop only what lies in front of the loop and what its passes made.
 */
const LEAST_GROWTH = { call: 1 << 22, loop: 1 << 20 } as const;
/** A loop's limit may stay as high as this, however small the heap is: up to there is always room for the copies. */
const SAFE_LIMIT = 1 << 30;
/**
 * The next collection before a call comes before this address where it can: it copies all that is in use, for which the
 * 4 GB have no room from 2 GB on, and the calls until then need some, too.
 */
const LAST_LIMIT = 0x78000000;
/** In place of a type's number: the block has moved, and the other word of its header is the new address. */
const MOVED = 0;

const firstLimit = (staticEnd: number, least: number): number => staticEnd + Math.max(least, staticEnd);

/** `[address behind the last byte] -> [address of the next block]`. */
const blockEnd = (): Instr[] => [i32(7), op("i32.add"), i32(-8), op("i32.and")];
/** Up to so many bytes a loop over words is faster than the instruction for any number of them. */
const FEW_BYTES = 128;
/** `[] -> []`: copies `bytes`, a multiple of eight that is not zero, and may change the variable. */
function copyBlock(to: number, from: number, bytes: number): Instr[] {
  const word = { storage: "i64", offset: 0 } as const;
  const at = (block: number): Instr[] => [get(block), get(bytes), op("i32.add")];
  const words = loop([
    ...[get(bytes), op("i32.eqz"), { op: "br_if", depth: 1 } as Instr],
    ...[get(bytes), i32(8), op("i32.sub"), set(bytes)],
    ...[...at(to), ...at(from), ...load(word), ...store(word)],
  ]);
  const all = [get(to), get(from), get(bytes), op("memory.copy")];
  return [get(bytes), i32(FEW_BYTES), op("i32.gt_u"), when(all, [words])];
}

/** A variable the collector may have to change, because it can refer to an object that moves. */
export interface Variable {
  readonly type: ValType;
  readonly read: Instr;
  readonly write: Instr;
}

/** The collector's own globals, and what each starts with when the static objects end at `staticEnd`. */
const START = {
  /** Where the static objects end. */
  base: (staticEnd: number): number => staticEnd,
  /** Behind this address the heap is collected before a call of the host. */
  callLimit: (staticEnd: number): number => firstLimit(staticEnd, LEAST_GROWTH.call),
  /** Behind this address such a collection moves the older objects, too. */
  fullLimit: (staticEnd: number): number => firstLimit(staticEnd, LEAST_GROWTH.call),
  /** Where the objects end that were there at the last collection before a call. */
  oldEnd: (staticEnd: number): number => staticEnd,
  /** Where those begin that were made since. */
  youngStart: (staticEnd: number): number => staticEnd,
  /** Behind this address it is collected before a pass of a loop. */
  loopLimit: (staticEnd: number): number => firstLimit(staticEnd, LEAST_GROWTH.loop),
  /** Objects from this address on move. */
  from: (): number => 0,
  /** While objects move, a copy lies so many bytes behind its place. */
  shift: (): number => 0,
} as const;
type HeapVariable = keyof typeof START;

export class Collector {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #layouts: Layouts;
  readonly #allocator: BumpAllocator;
  readonly #roots: readonly Variable[];
  readonly #blocks: TypeSwitch;
  readonly #static: Pick<StaticImage, "start" | "end">;
  readonly #caches: WeakRecords;
  /** Undefined in a program that is not collected between two calls. */
  readonly #remembered: RememberedObjects | undefined;
  /** Those that the program needs: none where nothing collects. */
  readonly #variables = new Map<HeapVariable, number>();

  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    layouts: Layouts,
    allocator: BumpAllocator,
    globals: readonly ModuleVariable[],
    image: Pick<StaticImage, "start" | "end">,
    caches: WeakRecords,
    collectsBetweenCalls: boolean,
  ) {
    if (collectsBetweenCalls) this.#remembered = new RememberedObjects(sink, allocator);
    this.#sink = sink;
    this.#types = types;
    this.#layouts = layouts;
    this.#allocator = allocator;
    this.#roots = globals
      .filter(({ type }) => types.isReference(type))
      .map(({ type, index }) => ({ type, read: readGlobal(index), write: writeGlobal(index) }));
    this.#blocks = new TypeSwitch(types);
    this.#static = image;
    this.#caches = caches;
  }

  #variable(name: HeapVariable): number {
    let index = this.#variables.get(name);
    if (index === undefined) {
      const init = [i32(START[name](this.#static.end))];
      index = this.#sink.addGlobal({ name: `__heap_${name}`, type: I32, mutable: name !== "base", init });
      this.#variables.set(name, index);
    }
    return index;
  }
  #read(name: HeapVariable): Instr {
    return readGlobal(this.#variable(name));
  }
  #write(name: HeapVariable): Instr {
    return writeGlobal(this.#variable(name));
  }

  /** The globals that change when the static data ends at `staticEnd` instead, and what they start with then. */
  startingAt(staticEnd: number): (readonly [global: number, value: number])[] {
    return [...this.#variables].map(([name, index]) => [index, START[name](staticEnd)]);
  }

  /** `[] -> [address]`: behind it a loop has the heap collected. */
  get loopLimit(): Instr {
    return this.#read("loopLimit");
  }

  /** `[] -> [address]`: nothing before it was made since the last collection between two calls. */
  get oldEnd(): Instr {
    return this.#remembered ? this.#read("oldEnd") : i32(0);
  }
  /** `[] -> []`: the object whose address is in the local `target` may refer to a newer one now. */
  remember(target: number): Instr[] {
    if (!this.#remembered) return [];
    return [get(target), this.oldEnd, op("i32.lt_u"), when([get(target), this.#remembered.add()])];
  }
  /** What `remember` adds to the address of a sequence for the element there, or nothing where no table names it. */
  elementEntry({ storage, offset }: FieldLayout): number {
    return this.#remembered ? offset + (storage === "i64" ? ELEMENT.value : ELEMENT.address) : 0;
  }

  /**
   * `[] -> []`, where a call of the host begins. The heap is collected while each of the globals `busy` is zero, and never
   * where they are undefined.
   */
  beforeCall(busy: readonly number[] | undefined): Instr[] {
    const collect = (globals: readonly number[]): Instr[] => [
      ...[this.#allocator.top, this.#read("callLimit"), op("i32.gt_u")],
      when(
        globals.reduce(
          (then, index) => [readGlobal(index), op("i32.eqz"), when(then)],
          [call(this.#collectBetweenCalls())],
        ),
      ),
    ];
    return [...(busy ? collect(busy) : []), ...(this.#variables.has("loopLimit") ? [this.lowerLoopLimit()] : [])];
  }
  /**
   * `[] -> []`, after memory was given back: a limit from a time when the heap was large may be so high that there is no
   * room for the copies any more. A lower one stays, so that a program that often needs as much is not collected each time.
   */
  lowerLoopLimit(): Instr {
    const next = 0;
    const limit = this.loopLimit;
    const body = (): Instr[] => [
      ...[limit, i32(SAFE_LIMIT), op("i32.le_u"), when([op("return")])],
      ...[
        ...this.#nextLimit("loop"),
        tee(next),
        i32(SAFE_LIMIT),
        get(next),
        i32(SAFE_LIMIT),
        op("i32.gt_u"),
        op("select"),
      ],
      ...[tee(next), limit, op("i32.lt_u"), when([get(next), this.#write("loopLimit")])],
    ];
    return call(this.#sink.helper("__lower_loop_limit", [], [], [I32], body));
  }

  /**
   * `[] -> [i32]`: whether the pass of a loop that began to run when the heap ended at `start` should collect. A loop
   * that has allocated less than half of the heap leaves it to one around it, which can free more, unless there would
   * soon be no room for the copies.
   */
  isDue(start: number): Instr[] {
    const { top } = this.#allocator;
    const allocated = 1;
    const isAtLeast = (bytes: Instr[]): Instr[] => [get(allocated), ...bytes, op("i32.ge_u")];
    const body = (): Instr[] => [
      ...[top, get(0), op("i32.sub"), set(allocated)],
      ...isAtLeast([get(0), this.#read("base"), op("i32.sub")]),
      ...[...isAtLeast(this.#rest(2)), op("i32.or")],
      ...[top, this.loopLimit, op("i32.gt_u"), op("i32.and")],
    ];
    return [get(start), call(this.#sink.helper("__collect_is_due", [I32], [I32], [I32], body))];
  }
  /** `[] -> [bytes]`: the addresses behind the heap, divided by `parts`. */
  #rest(parts: number): Instr[] {
    return [i32(0), this.#allocator.top, op("i32.sub"), i32(parts), op("i32.div_u")];
  }
  /**
   * `[] -> []`: collects what a loop has allocated since the heap ended at `start`. `live` are the variables that are read
   * again. Those of the functions that called this one were filled before, so they refer to nothing that moves.
   */
  inLoop(start: number, live: readonly Variable[]): Instr[] {
    const move = when([...this.#moveVariables(live), call(this.#end())]);
    return [get(start), call(this.#begin()), move, ...this.#nextLimit("loop"), this.#write("loopLimit")];
  }
  /** `[] -> []`. What moves older objects needs room for all of them; without it they stay. */
  #collectBetweenCalls(): number {
    const { top } = this.#allocator;
    const base = this.#read("base");
    const size = [top, base, op("i32.sub")];
    const olderToo = [base, this.#write("oldEnd"), base, this.#write("youngStart"), ...this.#remembered!.forget()];
    // A small heap moves as a whole each time.
    const isSmall = [...size, i32(LEAST_GROWTH.call), op("i32.lt_u")];
    const begin = [
      ...[top, this.#write("oldEnd")],
      ...[...isSmall, when(this.#remembered!.forget(), this.#remembered!.begin())],
      ...[top, this.#write("youngStart")],
    ];
    // To look at all older objects costs as much as to move them, so that waits until the heap has doubled.
    const wait = [this.#read("fullLimit"), this.#write("callLimit"), op("return")];
    return this.#sink.helper("__collect_between_calls", [], [], [I32], () => {
      const isFull = 0;
      return [
        ...[top, this.#read("fullLimit"), op("i32.gt_u"), tee(isFull)],
        ...[this.#remembered!.areKnown, op("i32.or"), op("i32.eqz"), when(wait), get(isFull)],
        when([...this.#allocator.reserve(size), tee(isFull), when(olderToo)]),
        ...[this.#read("oldEnd"), call(this.#begin()), when([call(this.#end()), ...begin])],
        ...[get(isFull), when([this.#nextCallLimit(), this.#write("fullLimit")])],
        ...[top, i32(LEAST_GROWTH.call), op("i32.add"), this.#write("callLimit")],
      ];
    });
  }
  #moveVariables(variables: readonly Variable[]): Instr[] {
    return variables.flatMap(({ type, read, write }) => [read, ...this.#moved(type), write]);
  }
  /** `[from] -> [i32]`: the globals move. Answers zero without room for the copies; then everything stays where it is. */
  #begin(): number {
    const { top } = this.#allocator;
    return this.#sink.helper("__collect", [I32], [I32], [], () => [
      ...[get(0), this.#write("from"), top, get(0), op("i32.sub"), this.#write("shift")],
      // The copies take no more than what they are copied from.
      ...[...this.#allocator.reserve([this.#read("shift")]), op("i32.eqz"), when([i32(0), op("return")])],
      ...[...this.#moveVariables(this.#roots), i32(1)],
    ]);
  }
  /** `[from, to] -> []`: what the blocks between two addresses refer to moves. Zero stands for the top, also as it rises. */
  #followAll(): Instr {
    const [block, end] = [0, 1];
    const isEnd = [get(block), get(end), this.#allocator.top, get(end), op("select"), op("i32.ge_u")];
    const body = (): Instr[] => [
      loop([...isEnd, { op: "br_if", depth: 1 }, ...[get(block), call(this.#follow()), set(block)]]),
    ];
    return call(this.#sink.helper("__follow_all", [I32, I32], [], [], body));
  }
  /** `[] -> []`: what the objects before `from` refer to moves. */
  #followOlder(): Instr[] {
    const from = this.#read("from");
    const start = i32(this.#static.start);
    if (!this.#remembered) return [start, from, this.#followAll()];
    const [entry, slot] = [0, 1];
    const remembered = this.#remembered;
    const element = (kind: keyof typeof ELEMENT): Instr[] => {
      const field = { storage: kind === "value" ? "i64" : "i32", offset: 0 } as const;
      const moved = call(kind === "value" ? this.#moveValue() : this.#move());
      const place = [get(entry), i32(ELEMENT[kind]), op("i32.sub")];
      return [...place, ...place, ...load(field), moved, ...store(field)];
    };
    const is = (kind: keyof typeof ELEMENT): Instr[] => [get(entry), i32(ELEMENT[kind]), op("i32.and")];
    const object = [get(entry), i32(BLOCK_HEADER.size), op("i32.sub"), call(this.#follow()), op("drop")];
    const body = (): Instr[] => [
      remembered.areKnown,
      when(
        remembered.each(entry, slot, [
          ...is("value"),
          when(element("value"), [...is("address"), when(element("address"), object)]),
        ]),
        [start, this.oldEnd, this.#followAll()],
      ),
      ...[this.#read("youngStart"), from, op("i32.lt_u")],
      when([this.#read("youngStart"), from, this.#followAll()]),
    ];
    return [call(this.#sink.helper("__follow_older", [], [], [I32, I32], body))];
  }
  /** `[] -> []`: what the older objects and the copies refer to moves, and the copies move to their place. */
  #end(): number {
    const { top } = this.#allocator;
    const [from, shift] = [this.#read("from"), this.#read("shift")];
    const copies = 0;
    return this.#sink.helper("__collect_rest", [], [], [I32], () => [
      ...[from, shift, op("i32.add"), set(copies)],
      ...this.#followOlder(),
      ...[get(copies), i32(0), this.#followAll()],
      ...[from, get(copies), top, get(copies), op("i32.sub"), op("memory.copy")],
      ...this.#allocator.release([top, shift, op("i32.sub")]),
    ]);
  }
  /** `[] -> [address]`: where the heap has doubled, but as much room as it grows by, and more, is left. */
  #nextLimit(before: keyof typeof LEAST_GROWTH): Instr[] {
    const { top } = this.#allocator;
    const [growth, room] = [0, 1];
    const body = (): Instr[] => [
      ...[top, get(growth), top, get(growth), op("i32.gt_u"), op("select"), set(growth)],
      ...[...this.#rest(3), set(room)],
      ...[get(growth), get(room), get(growth), get(room), op("i32.lt_u"), op("select"), top, op("i32.add")],
    ];
    return [i32(LEAST_GROWTH[before]), call(this.#sink.helper("__next_limit", [I32], [I32], [I32], body))];
  }

  /** `[] -> [address]`: the same before {@link LAST_LIMIT}, but a little room is left in any case. */
  #nextCallLimit(): Instr {
    const [next, last] = [0, 1];
    const body = (): Instr[] => [
      ...[this.#allocator.top, i32(LEAST_GROWTH.call), op("i32.add"), tee(last)],
      ...[i32(LAST_LIMIT), get(last), i32(LAST_LIMIT), op("i32.gt_u"), op("select"), set(last)],
      ...[...this.#nextLimit("call"), tee(next), get(last), get(next), get(last), op("i32.lt_u"), op("select")],
    ];
    return call(this.#sink.helper("__next_call_limit", [], [I32], [I32, I32], body));
  }

  /** `[reference] -> [reference]`: where the object is in the end. It is copied when it has not been. */
  #moved(type: ValType): Instr[] {
    return [call(this.#types.isValue(type) ? this.#moveValue() : this.#move())];
  }
  /** `[address] -> [address]`: a copy lies `shift` bytes behind its place. Null and older objects stay. */
  #move(): number {
    const [from, shift] = [this.#read("from"), this.#read("shift")];
    const [address, bytes, copy] = [0, 1, 2];
    return this.#sink.helper("__move", [I32], [I32], [I32, I32], () => [
      ...[get(address), from, op("i32.lt_u"), when([get(address), op("return")])],
      ...[get(address), ...load(HEADER_TYPE), i32(MOVED), op("i32.eq")],
      when([get(address), ...load(HEADER_COUNT), op("return")]),
      ...[get(address), get(address), call(this.#size()), op("i32.add"), ...blockEnd(), get(address), op("i32.sub")],
      ...[i32(BLOCK_HEADER.size), op("i32.add"), set(bytes)],
      ...[get(address), i32(BLOCK_HEADER.size), op("i32.sub"), set(address)],
      ...this.#allocator.claim(get(bytes)),
      set(copy),
      ...copyBlock(copy, address, bytes),
      // The header of the old block names the new one.
      ...[get(address), i32(MOVED), ...store({ storage: "i32", offset: BLOCK_HEADER.blockIndex })],
      ...[get(address), get(copy), i32(BLOCK_HEADER.size), op("i32.add"), shift, op("i32.sub"), tee(copy)],
      ...store({ storage: "i32", offset: BLOCK_HEADER.refCount }),
      get(copy),
    ]);
  }
  /** `[jsvalue] -> [jsvalue]`. */
  #moveValue(): number {
    const value = 0;
    return this.#sink.helper("__move_value", [I64], [I64], [], () => [
      ...isAddress(this.#types.encoding, value),
      when(
        [
          ...[get(value), i64(-1n << 32n), op("i64.and")],
          ...[get(value), ...unboxAddress(), call(this.#move()), op("i64.extend_i32_u"), op("i64.or")],
        ],
        [get(value)],
        I64,
      ),
    ]);
  }

  /** `[block] -> [next block]`: what the block refers to moves. */
  #follow(): number {
    const address = 0;
    return this.#sink.helper("__follow", [I32], [I32], [], () => [
      ...[get(address), i32(BLOCK_HEADER.size), op("i32.add"), set(address)],
      ...this.#ofType(address, (type) => this.#references(type, address)),
      ...[get(address), get(address), call(this.#size()), op("i32.add")],
      ...blockEnd(),
    ]);
  }
  /** `[] -> []`: `codeOf` the type of the block in `address`, and nothing for the block of a region, which has none. */
  #ofType(address: number, codeOf: (type: number) => Instr[]): Instr[] {
    const type = [get(address), ...load(HEADER_TYPE)];
    return [...type, when(this.#blocks.on(type, codeOf))];
  }
  /** `[] -> []`: the references of the block of `type` in `address` move. A cache loses them. */
  #references(type: number, address: number): Instr[] {
    if (this.#types.definition(type).kind === "array") return this.#elements(type, address);
    if (this.#types.role(type) === "cache") return this.#caches.empty(type, address);
    return this.#layouts
      .references(type)
      .flatMap(({ type: field, at }) => [
        ...[get(address), get(address), ...load(at)],
        ...[...this.#moved(field), ...store(at)],
      ]);
  }
  #elements(type: number, address: number): Instr[] {
    const { element } = this.#types.sequence(type);
    if (!this.#types.isReference(element)) return [];
    const { elements, elementSize, length } = this.#layouts.sequence(type);
    const [at, end] = [0, 1];
    const each = this.#sink.helper(`__follow_${elements.storage}`, [I32], [], [I32], () => [
      ...[get(at), get(at), ...load(length), i32(elementSize), op("i32.mul"), op("i32.add"), set(end)],
      loop([
        ...[get(at), get(end), op("i32.eq"), { op: "br_if", depth: 1 } as Instr],
        ...[get(at), get(at), ...load(elements), ...this.#moved(element), ...store(elements)],
        ...[get(at), i32(elementSize), op("i32.add"), set(at)],
      ]),
    ]);
    return [get(address), call(each)];
  }

  /** `[address] -> [bytes behind the header]`. */
  #size(): number {
    const address = 0;
    return this.#sink.helper("__size_of", [I32], [I32], [I32], () => {
      const size = 1;
      const sizeOf = (type: number): Instr[] => {
        if (this.#types.definition(type).kind !== "array") return [i32(this.#layouts.record(type).size), set(size)];
        const { elements, elementSize, length } = this.#layouts.sequence(type);
        const bytes = [get(address), ...load(length), i32(elementSize), op("i32.mul")];
        return [...bytes, i32(elements.offset), op("i32.add"), set(size)];
      };
      return [...[i32(REGION_SIZE), set(size)], ...[...this.#ofType(address, sizeOf), get(size)]];
    });
  }
}
