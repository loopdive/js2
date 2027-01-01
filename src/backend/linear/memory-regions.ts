// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8513, #8531, ADR-0017) What a call from the host or a pass of a loop allocates is given back when it ends, unless
// something that stays may refer to it. Blocks lie in the order of their allocation, so everything allocated since a
// region began lies behind its start, and only these ways lead there from outside:
// - an older object: each write of a reference compares the addresses, and the region remembers the oldest target. A
//   cache does not count (`weak-records.ts`);
// - a global: they are looked at when the region ends, because some hold a value for a moment only, such as the arguments
//   of a callback;
// - a variable of the function that is read again, or the result of a call.
// Variables of the functions that called this one were filled before the region began, and so were the operands below a
// loop: a loop takes none, so none is pushed between two of its passes.
//
// Whatever a write needs noted is noted before it: the stack may end in between, and what the write reached must stay.
//
// (#9205) The block of a record that is no longer in use can hold a new one. The lists of these blocks are emptied when a
// start moves up and when memory is given back, so such a block lies behind the innermost start like any other new one. A
// record that is older does not get into a list: when the page calls the program while it is called itself, the start
// moves up for the rest of the first call, and a function that began before has records in front of it.
//
// Regions lie inside each other, and each has a small block of memory that names the one around it. A branch, a return
// or an exception may leave one without a word. That only delays giving back: whoever ends a region first ends the ones
// that are still open inside it, and until then writes are compared with a start that is too high, which finds more of
// them, not fewer.
//
// (#9183) While a loop has a region, the writes of its passes into anything older take the long way. A loop that builds
// something would pay that for nothing, so it closes a region that had to stay, and tries again only after twice as many
// bytes. They count from one run of the loop to the next: otherwise short runs would never get that far.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import { BLOCK_HEADER } from "../../shared/contracts/quickjs-layout.js";
import type { BumpAllocator } from "./bump-allocator.js";
import type { Collector, CollectsAtEnd, Variable as CollectedVariable } from "./collector.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, LEAVE, loop, op, readGlobal, set, tee, when, writeGlobal } from "./emit.js";
import type { FreeRecords } from "./free-records.js";
import type { ModuleSink } from "./module-sink.js";
import { OwnGlobals } from "./own-globals.js";
import type { Roots } from "./program-globals.js";
import { load, store } from "./record-layout.js";
import { REGION_SIZE } from "./static-image.js";
import { addressOf, type WeakRecords } from "./weak-records.js";

/** A global or a local variable that can refer to an object. */
export interface Root {
  readonly type: ValType;
  readonly read: Instr;
}

/** The variables of a loop whose passes give back what they allocate. */
export interface PassVariables {
  /** The local with the region of the passes, or 0 while they have none. */
  readonly region: number;
  /** The local with the end of the heap when the loop began to run. */
  readonly start: number;
  /** The local with the address behind which the loop looks at its memory. */
  readonly limit: number;
  /** The global with the bytes the loop lets the heap grow before it tries a region again. */
  readonly patience: number;
  /** The global with the address behind which it does, also in its next run. */
  readonly due: number;
}

/** The words of a region's block. */
const WORDS = {
  /** The region around it, or 0. */
  parent: 0,
  /** Everything allocated since it began lies from here on. */
  start: 4,
  /** The oldest object that got a reference to something at or behind `start`; `NOTHING` when none did. */
  oldest: 8,
} as const;
const NOTHING = -1;
/** A loop with a region looks at it each time it has allocated this many bytes: after each pass would cost more than it brings. */
const BATCH = 1 << 14;
/** The most bytes a loop lets the heap grow without trying a region. */
const MAX_PATIENCE = 1 << 28;
/** So many regions are searched for the one a write matters to, then one that is too far inside counts. */
const SEARCHED = 8;

type Variable = "innermost" | "start" | "newestInGlobal";

export class MemoryRegions {
  readonly #sink: ModuleSink;
  readonly #types: DeclaredTypes;
  readonly #allocator: BumpAllocator;
  readonly #globals: Roots;
  readonly #collector: Collector;
  readonly #free: FreeRecords;
  readonly #caches: WeakRecords;
  readonly #own: OwnGlobals<Variable>;
  /** What a loop remembers from one run to the next. Its function may be lowered more than once. */
  readonly #remembered = new Map<object, Pick<PassVariables, "patience" | "due">>();

  constructor(
    sink: ModuleSink,
    types: DeclaredTypes,
    allocator: BumpAllocator,
    globals: Roots,
    free: FreeRecords,
    caches: WeakRecords,
    collector: Collector,
  ) {
    this.#collector = collector;
    this.#sink = sink;
    this.#types = types;
    this.#allocator = allocator;
    this.#globals = globals;
    this.#free = free;
    this.#caches = caches;
    this.#own = new OwnGlobals(sink, "region");
  }

  /** Whether an element of the sequence can be the address of an object. */
  holdsReferences(sequence: number): boolean {
    return this.#types.isReference(this.#types.sequence(sequence).element);
  }
  /** `[] -> [i32]`: the address `read` pushes as a reference of `type`, or zero for a value that is none. */
  #address({ type, read }: Root): Instr[] {
    return [read, ...addressOf(type, this.#sink, this.#types)];
  }

  /** `[] -> []`: the value of `type` in the local `value` goes into the object whose address is in the local `target`. */
  written(target: number, value: number, type: ValType, record?: number): Instr[] {
    if (!this.#types.isReference(type)) return [];
    const text = record === undefined ? [] : this.#collector.textWritten(record, target);
    const note = when([...this.#address({ type, read: get(value) }), get(target), this.#noteWrite()]);
    return [...text, ...this.isOlder(target), note];
  }
  /** `[] -> [i32]`: whether the object whose address is in the local lies before the innermost region. */
  isOlder(address: number): Instr[] {
    return [get(address), this.#own.read("start"), op("i32.lt_u")];
  }
  /** `[] -> []`: a reference goes into the cache of `type` whose address is in the local `target`. */
  cached(target: number, type: number): Instr[] {
    return [this.#own.read("innermost"), when([get(target), this.#caches.written(type)])];
  }
  /** `[] -> []`: the reference `value` goes into a global. */
  writtenToGlobal(value: Root): Instr[] {
    const newest = this.#own.read("newestInGlobal");
    const body = (): Instr[] => [get(0), newest, op("i32.gt_u"), when([get(0), this.#own.write("newestInGlobal")])];
    return [...this.#address(value), call(this.#sink.helper("__note_global", [I32], [], [], body))];
  }

  /** `[] -> []`: no region is open any more, and what they hold stays. */
  abandon(): Instr[] {
    return [i32(0), this.#own.write("innermost")];
  }
  /** `[] -> []`: the same where what they hold goes: no write matters to one any more, and no block is free. */
  forget(): Instr[] {
    const noRegion = this.#own.indices.has("innermost") ? [...this.abandon(), i32(0), this.#own.write("start")] : [];
    return [...noRegion, ...this.#free.clear()];
  }
  /** `[] -> []`: a region begins, in the block the local `region` names. */
  begin(region: number): Instr[] {
    const emptied = this.#caches.release();
    return [
      ...(emptied.length ? [this.#own.read("innermost"), op("i32.eqz"), when(emptied)] : []),
      ...put(region, "parent", [this.#own.read("innermost")]),
      ...put(region, "oldest", [i32(NOTHING)]),
      get(region),
      this.#own.write("innermost"),
      ...put(region, "start", [this.#allocator.top]),
      this.#allocator.top,
      this.#own.write("start"),
      ...this.#free.clear(),
    ];
  }

  /** `[] -> [i32]`: the newest address among the variables. */
  newest(variables: readonly Root[]): Instr[] {
    return [i32(0), ...variables.flatMap((variable) => [...this.#address(variable), this.#newer()])];
  }
  /** `[address, address] -> [address]`: the higher one. */
  #newer(): Instr {
    const body = (): Instr[] => [get(0), get(1), get(0), get(1), op("i32.gt_u"), op("select")];
    return call(this.#sink.helper("__newer", [I32, I32], [I32], [], body));
  }
  /**
   * `[region, newest address that is still in use] -> [i32]`: give back what was allocated since the region began, unless
   * something refers to it. Answers whether it is gone.
   */
  giveBack(): Instr {
    const [region, newest] = [0, 1];
    const start = word(region, "start");
    const local = [get(newest), ...start, op("i32.ge_u")];
    const older = [...word(region, "oldest"), ...start, op("i32.lt_u")];
    const keep = () => when([i32(0), op("return")]);
    const body = (): Instr[] => [
      ...this.closeInner(region),
      // A caller or an older object already keeps this region alive. No global can change the decision.
      ...[...local, ...older, op("i32.or"), keep()],
      ...[...this.#isInGlobal(start), keep()],
      ...this.#caches.forget(start),
      ...this.#allocator.release(start),
      ...this.#free.clear(),
      // No global refers to what is gone. An object at `start` or behind it has a higher address: its header comes first.
      ...this.#mayHaveGlobal(start),
      when([...start, this.#own.write("newestInGlobal")]),
      i32(1),
    ];
    return call(this.#sink.helper("__region_give_back", [I32, I32], [I32], [], body));
  }
  #mayHaveGlobal(start: Instr[]): Instr[] {
    return [this.#own.read("newestInGlobal"), ...start, op("i32.gt_u")];
  }
  /** `[] -> [i32]`: whether a global refers to something at or behind the address `start` pushes. */
  #isInGlobal(start: Instr[]): Instr[] {
    const isNew = (root: Root): Instr[] => [...this.#address(root), get(0), op("i32.ge_u")];
    const body = (): Instr[] => [
      ...this.#mayHaveGlobal([get(0)]),
      when(this.#globals.roots.flatMap((root) => [...isNew(root), when([i32(1), op("return")])])),
      i32(0),
    ];
    return [...start, call(this.#sink.rootVisitor("__is_in_global", [I32], [I32], [], body))];
  }

  passVariables(loop: object, fresh: () => number): PassVariables {
    const global = (name: string, init: number): number =>
      this.#sink.addGlobal({ name, type: I32, mutable: true, init: [i32(init)] });
    let remembered = this.#remembered.get(loop);
    if (!remembered) {
      remembered = { patience: global("__region_patience", BATCH), due: global("__region_due", 0) };
      this.#remembered.set(loop, remembered);
    }
    return { region: fresh(), limit: fresh(), start: fresh(), ...remembered };
  }
  /** `[] -> []`: a loop begins. */
  beforePasses({ region, start, limit, patience, due }: PassVariables): Instr[] {
    return [
      ...[i32(0), set(region), this.#allocator.top, set(start)],
      ...[readGlobal(due), readGlobal(patience), this.#firstLimit(), set(limit)],
    ];
  }
  /**
   * `[due, patience] -> [i32]`: the limit of a run. It is `due`, but a run that allocates less than a batch never looks,
   * and `due` is too far away when the heap has shrunk since.
   */
  #firstLimit(): Instr {
    const { top } = this.#allocator;
    const [due, farthest] = [0, 1];
    const body = (): Instr[] => [
      ...[top, get(farthest), op("i32.add"), set(farthest)],
      ...[get(due), get(farthest), get(due), get(farthest), op("i32.lt_u"), op("select")],
      ...this.#batchLimit(),
    ];
    return call(this.#sink.helper("__region_first_limit", [I32, I32], [I32], [], body));
  }
  /** `[address] -> [address]`: no later than when the heap has to be collected. */
  #beforeCollection(): Instr {
    const { loopLimit: limit } = this.#collector;
    const body = (): Instr[] => [
      ...[limit, get(0), limit, get(0), op("i32.lt_u"), limit, this.#allocator.top, op("i32.gt_u")],
      ...[op("i32.and"), op("select")],
    ];
    return call(this.#sink.helper("__before_collection", [I32], [I32], [], body));
  }
  /** Cap the next check at the collection limit after allowing at least one batch. */
  #batchLimit(): Instr[] {
    return [this.#allocator.top, i32(BATCH), op("i32.add"), this.#newer(), this.#beforeCollection()];
  }
  /**
   * At a loop boundary, first give back an open region if no live reference reaches it.
   * Only the remaining heap counts towards a collection. The caller moves the live variables.
   */
  pass({ region, limit, start, patience, due }: PassVariables, live: readonly CollectedVariable[]): Instr[] {
    // Both branches install a new limit. Until then its local holds the release flag.
    const probe = [get(region), ...this.newest(live), get(start), this.#probe(), set(limit)];
    const look = [
      ...[get(region), get(limit), readGlobal(patience), this.#look()],
      ...[writeGlobal(patience), writeGlobal(due), set(limit), set(region)],
    ];
    const collect = [
      ...[...this.#endingAll(start, this.#collector.inLoop(start, live)), i32(0), set(region)],
      ...[readGlobal(patience), this.#afterCollection(), writeGlobal(patience), set(limit)],
    ];
    const check = [...probe, when(collect, look)];
    return [this.#allocator.top, get(limit), op("i32.gt_u"), when(check)];
  }
  /** `[] -> []`: `collect` moves what was allocated since the heap ended at `start`. Every region that began since then ends. */
  #endingAll(start: number, collect: readonly Instr[]): Instr[] {
    return [get(start), this.#leaveAll(), ...collect, ...this.#free.clear()];
  }
  /**
   * (#10017, #10157) The `code` of a function with results of these types. When it has allocated enough, all of that is
   * collected. The local `start` is for its beginning. Most calls end without a call of the helper, which has the rest,
   * because each local makes the stack of a recursive function run out earlier.
   */
  collectingAtEnd(code: readonly Instr[], start: number, types: readonly ValType[], atEnd: CollectsAtEnd): Instr[] {
    const results = types.map((type) => this.#types.carrier(type));
    const typeIdx = this.#sink.signature({ kind: "func", params: results, results });
    const collect = [get(start), this.#endOfFunction(types, results, atEnd)];
    return [
      ...[this.#allocator.top, set(start), ...code, ...this.#collector.isMuchAtEnd(start, atEnd)],
      { op: "if", blockType: { kind: "type", typeIdx }, then: collect },
    ];
  }
  /** `[results, start] -> [results]` */
  #endOfFunction(types: readonly ValType[], carriers: ValType[], atEnd: CollectsAtEnd): Instr {
    const results = types.map((type, index) => ({ type, read: get(index), write: set(index) }));
    const references = results.filter(({ type }) => this.#types.isReference(type));
    const start = types.length;
    const kinds = types.map(
      (type, index) => (this.#types.isReference(type) ? "reference_" : "") + carriers[index]!.kind,
    );
    const body = (): Instr[] => [
      ...this.#collector.isDueAtEnd(start, this.newest(references), atEnd),
      when(this.#endingAll(start, this.#collector.atEnd(start, references, atEnd))),
      ...results.map(({ read }) => read),
    ];
    const name = ["__end", atEnd.replaceAll(" ", "_"), ...kinds].join("_");
    return call(this.#sink.helper(name, [...carriers, I32], carriers, [], body));
  }
  /**
   * `[patience] -> [limit, patience]`: the loop tries a region sooner than before. A collection comes in the place of one
   * where the loop would wait longer, and would never show whether its passes still build something.
   */
  #afterCollection(): Instr {
    const patience = 0;
    const body = (): Instr[] => [
      ...[get(patience), i32(1), op("i32.shr_u"), i32(BATCH), this.#newer(), set(patience)],
      ...[this.#allocator.top, get(patience), op("i32.add"), this.#beforeCollection(), get(patience)],
    ];
    return call(this.#sink.helper("__region_after_collection", [I32], [I32, I32], [], body));
  }
  /** [region, newest live address, start] -> [collection still due, region released]. */
  #probe(): Instr {
    const [region, newest, start, freed] = [0, 1, 2, 3];
    const body = (): Instr[] => {
      const release = [get(region), get(newest), this.giveBack(), set(freed)];
      return [get(region), when(release), ...this.#collector.isDue(start), get(freed)];
    };
    return call(this.#sink.helper("__region_probe", [I32, I32, I32], [I32, I32], [I32], body));
  }
  /**
   * [region, released, patience] -> [region, limit, due, patience].
   */
  #look(): Instr {
    const { top, allocate } = this.#allocator;
    const [region, freed, patience, due] = [0, 1, 2, 3];
    const hadToStay = (): Instr[] => [
      ...this.leave(get(region)),
      ...[i32(0), set(region)],
      ...[get(patience), i32(MAX_PATIENCE), op("i32.lt_u")],
      when([get(patience), i32(1), op("i32.shl"), set(patience)]),
    ];
    const body = (): Instr[] => [
      get(region),
      when(
        [get(freed), when([i32(BATCH), set(patience), this.#collector.lowerLoopLimit()], hadToStay())],
        [i32(REGION_SIZE), call(allocate), set(region), ...this.begin(region)],
      ),
      get(region),
      // Until a region has shown whether the memory stays, the next run tries at once: a short one ends before that.
      ...[top, get(region), when([i32(0)], [get(patience)], I32), op("i32.add"), set(due)],
      ...[get(due), ...this.#batchLimit()],
      get(due),
      get(patience),
    ];
    return call(this.#sink.helper("__region_look", [I32, I32, I32], [I32, I32, I32, I32], [I32], body));
  }
  /** `[] -> []`: control leaves the loop. */
  afterPasses({ region }: PassVariables): Instr[] {
    return [get(region), when(this.leave(get(region)))];
  }

  /** `[] -> []`: the region ends, and what it still holds belongs to the one around it. */
  leave(region: Instr): Instr[] {
    const parent = 1;
    const body = (): Instr[] => [
      ...this.closeInner(0),
      ...this.#tellParent(0),
      ...word(0, "parent"),
      tee(parent),
      this.#own.write("innermost"),
      get(parent),
      when(word(parent, "start"), [i32(0)], I32),
      this.#own.write("start"),
      // Its own block goes, too, when nothing lies behind it.
      this.#allocator.top,
      get(0),
      i32(REGION_SIZE + 4),
      op("i32.add"),
      op("i32.eq"),
      when(this.#allocator.release([get(0), i32(BLOCK_HEADER.size), op("i32.sub")])),
    ];
    return [region, call(this.#sink.helper("__region_leave", [I32], [], [I32], body))];
  }
  /**
   * `[address] -> []`: every region that began at the address or behind it ends. The block of a call from the host lies
   * before all others, also when the host called while this loop was running: it stays, but can give nothing back.
   */
  #leaveAll(): Instr {
    const [from, region] = [0, 1];
    const innermost = this.#own.read("innermost");
    const isNewer = [...word(region, "start"), get(from), op("i32.gt_u")];
    const body = (): Instr[] => [
      loop([...[innermost, tee(region), get(from), op("i32.lt_u"), LEAVE], ...this.leave(get(region))]),
      ...[get(region), when([...isNewer, when(put(region, "oldest", [i32(0)]))])],
    ];
    return call(this.#sink.helper("__region_leave_all", [I32], [], [I32], body));
  }
  /**
   * `[] -> []`: end every region that is still open inside `region`. When the host called the program meanwhile, `region`
   * is not open any more (`host-regions.ts`). Nobody has told it since what was written, so it has to stay.
   */
  closeInner(region: number): Instr[] {
    const inner = 1;
    const body = (): Instr[] => [
      loop([
        this.#own.read("innermost"),
        tee(inner),
        get(0),
        op("i32.eq"),
        LEAVE,
        get(inner),
        op("i32.eqz"),
        when([...put(0, "oldest", [i32(0)]), get(0), this.#own.write("innermost"), { op: "br", depth: 2 }]),
        ...this.#tellParent(inner),
        ...word(inner, "parent"),
        this.#own.write("innermost"),
      ]),
      ...word(0, "start"),
      this.#own.write("start"),
    ];
    return [
      this.#own.read("innermost"),
      get(region),
      op("i32.ne"),
      when([get(region), call(this.#sink.helper("__region_close_inner", [I32], [], [I32], body))]),
    ];
  }
  /** `[] -> []`: a write into something older than the region around `region` matters to that one, too. */
  #tellParent(region: number): Instr[] {
    return [...word(region, "parent"), ...word(region, "oldest"), this.#noteTarget()];
  }
  /** `[region or 0, address] -> []`. */
  #noteTarget(): Instr {
    const [region, target] = [0, 1];
    const body = (): Instr[] => [
      get(region),
      when([get(target), ...word(region, "oldest"), op("i32.lt_u"), when(put(region, "oldest", [get(target)]))]),
    ];
    return call(this.#sink.helper("__region_note_target", [I32, I32], [], [], body));
  }
  /** `[address, target] -> []`: matters to each region that began between the two; the innermost of them tells the others. */
  #noteWrite(): Instr {
    const [address, target, region, searched] = [0, 1, 2, 3];
    const body = (): Instr[] => [
      get(address),
      get(target),
      op("i32.le_u"),
      when([op("return")]),
      this.#own.read("innermost"),
      set(region),
      loop([
        get(region),
        op("i32.eqz"),
        when([op("return")]),
        get(address),
        ...word(region, "start"),
        op("i32.ge_u"),
        get(searched),
        i32(SEARCHED),
        op("i32.eq"),
        op("i32.or"),
        LEAVE,
        ...word(region, "parent"),
        set(region),
        get(searched),
        i32(1),
        op("i32.add"),
        set(searched),
      ]),
      get(region),
      get(target),
      this.#noteTarget(),
    ];
    return call(this.#sink.helper("__region_note_write", [I32, I32], [], [I32, I32], body));
  }
}

/** `[] -> [i32]`: a word of the region the local names. */
export const word = (region: number, name: keyof typeof WORDS): Instr[] => [
  get(region),
  ...load({ storage: "i32", offset: WORDS[name] }),
];
const put = (region: number, name: keyof typeof WORDS, value: Instr[]): Instr[] => [
  get(region),
  ...value,
  ...store({ storage: "i32", offset: WORDS[name] }),
];
