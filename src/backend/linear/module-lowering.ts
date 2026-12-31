// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The linear backend's last step, the counterpart of the WasmGC backend's program finalization: the sealed
// neutral program gets addresses in linear memory and `JSValue`s for its references. `function-places.ts`
// says where its functions are.

import type { StartupProjection, StartupExtension } from "../../wasm/physical/startup-records.js";
import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { FuncTypeDef, GlobalDef, MemoryDef, WasmExport, WasmFunction } from "../../wasm/model/module-records.js";
import { FIRST_ADDRESS } from "../../shared/contracts/linear-memory-layout.js";
import { HELPERS_MEMORY } from "../../shared/contracts/loop-helpers-abi.js";
import { constant } from "../../wasm/model/constants.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { readsThrownValue } from "../../shared/contracts/thrown-value-abi.js";
import { someInstruction } from "../../wasm/model/instruction-walk.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import type { WithBodies } from "../../wasm/physical/neutral-program.js";
import { type Packed, packModule } from "../../wasm/physical/packed-code.js";
import type { ModuleStart } from "../../wasm/physical/started-module.js";
import { isScalar } from "../../wasm/physical/numeric-signatures.js";
import { indexPhysicalTypes } from "../../wasm/physical/type-layout.js";
import { physicalFunctionIndex, physicalFunctionType } from "../../wasm/physical/validate-module.js";
import { AllocatingCode } from "./allocating-code.js";
import { BumpAllocator } from "./bump-allocator.js";
import { CallGraph } from "./call-graph.js";
import { Collector } from "./collector.js";
import { DeclaredTypes } from "./declared-types.js";
import { handOutPasses, helperModule } from "./divided-loops.js";
import {
  type Evaluated,
  evaluateStartup,
  type LeftCode,
  type ProgramState,
  type StartedProgram,
} from "./evaluated-startup.js";
import { tellFirstFacts } from "./first-facts.js";
import { FreeRecords } from "./free-records.js";
import { I32, i32, readGlobal, textOf } from "./emit.js";
import {
  type FunctionModule,
  isObjectOperation,
  type LoweredBody,
  type LoweredGlobal,
  lowerFunction,
} from "./function-lowering.js";
import { FunctionPlaces } from "./function-places.js";
import { FunctionTable } from "./function-table.js";
import { Heap } from "./heap.js";
import { HostRegions } from "./host-regions.js";
import type { LibraryTarget } from "./kept-library.js";
import { keepsObjects } from "./kept-objects.js";
import { type LibraryPart, NO_LIBRARY } from "./library-part.js";
import { LiveHeap } from "./live-heap.js";
import { LoopFields } from "./loop-fields.js";
import { nonZeroSegments, PAGE_SIZE, pagesOf } from "./memory-image.js";
import { MemoryRegions } from "./memory-regions.js";
import type { ModuleSink } from "./module-sink.js";
import { Places } from "./places.js";
import { codeForImage } from "./previous-code.js";
import { DECLARED_ONLY, type PlaceFacts, ProgramFacts } from "./program-facts.js";
import { Layouts } from "./record-layout.js";
import { type MemoryAtEnd, memoryAtEnds } from "./memory-at-end.js";
import { SequenceScans } from "./sequence-scans.js";
import { jobEnd } from "./shared-job.js";
import { StaticImage } from "./static-image.js";
import { tidyFunctions } from "./tidy-functions.js";
import { TypeTests } from "./type-tests.js";
import { WeakRecords } from "./weak-records.js";

/** All that 32 bits address. A shared memory has to say how far it may grow. */
const MAX_PAGES = 1 << 16;

/** What the module begins with. */
interface LinearStart {
  readonly projection?: StartupProjection;
  /** Runs its top-level code now (#9024), and then looks for tests that the whole program does not need (#9617). */
  readonly start?: ModuleStart;
  /** Only with `start`, which makes columns of the code: whether they keep positions for a source map. */
  readonly keepsPositions?: boolean;
  /** See {@link StaticImage}. */
  readonly reserved?: number;
  /** Whether the host may call the program while a call of it waits for the host. */
  readonly nestedCalls?: boolean;
  readonly library?: LibraryPart;
}

/**
 * A program without objects has nothing to lower and is returned as it is. One that addresses memory itself can have
 * constant objects: they lie behind the pages that it says are its own.
 */
export function lowerToLinearMemory<M extends PhysicalModuleStorage<NeutralInstr>>(
  program: M,
  { start, projection, keepsPositions = false, reserved, nestedCalls = false, library }: LinearStart = {},
): WithBodies<M, Instr> | Packed<WithBodies<M, Instr>> {
  if (!usesObjects(program)) return program as WithBodies<M, Instr>;
  if (program.imports.length || program.tables.length)
    throw new Error("linear backend: a program with objects cannot have an import or a table");
  const [own] = program.memories;
  const first = own ? own.min * PAGE_SIZE : (reserved ?? FIRST_ADDRESS);
  const initial = initialState(program, Math.max(first, sharedAreaEnd(program)), library);
  const { image, values } = initial;
  const make = (input: PhysicalModuleStorage<NeutralInstr>) =>
    new ModuleLowering(input, nestedCalls, initial, library, projection);
  if (!start && !keepsPositions && !library && !nestedCalls && reserved !== undefined) {
    const code = codeForImage(program, values, image.start, image.end, (input) => make(input).lower());
    return { ...program, ...code, dataSegments: image.segments() };
  }
  const lowering = make(program);
  const lowered = { ...program, ...lowering.lower(), dataSegments: image.segments() };
  if (!start) return lowered;
  return evaluateStartup(packModule(lowered, keepsPositions), lowering, start, (evaluated) => {
    lowering.analyze(evaluated);
    return packModule({ ...lowered, ...lowering.lower() }, keepsPositions);
  });
}

/** Lay out every initializer before deciding whether the command still has the same code.
 * The object bytes may change even if all the values the functions see are identical. */
function initialState(program: PhysicalModuleStorage<NeutralInstr>, reserved: number, library = NO_LIBRARY) {
  const closed = hasNumericInterface(program);
  const types = new DeclaredTypes(program.types, closed, library.types);
  const layouts = new Layouts(types);
  const functions = new FunctionTable(program, types, library);
  const image = new StaticImage(types, layouts, functions, reserved);
  const values = program.globals.map(({ init, type }) => image.global(init, type));
  return { closed, types, layouts, functions, image, values };
}

/** (#9566) The first address behind what the program shares with threads that help it. */
function sharedAreaEnd({ types, functions }: PhysicalModuleStorage<NeutralInstr>): number {
  const { entries } = indexPhysicalTypes(types);
  const parameters = functions.flatMap(({ runsLoopPasses, typeIdx }) => {
    const { definition } = entries[typeIdx]!;
    return runsLoopPasses && definition.kind === "func" ? [definition.params.length] : [];
  });
  return parameters.length ? jobEnd(Math.max(...parameters)) : 0;
}

function usesObjects({ types, functions, globals }: PhysicalModuleStorage<NeutralInstr>): boolean {
  if (indexPhysicalTypes(types).entries.some(({ definition }) => definition.kind !== "func")) return true;
  return [...functions.map((fn) => fn.body), ...globals.map((global) => global.init)].some((code) =>
    someInstruction(code, (instr) => isObjectOperation(instr) || instr.op === "function.call"),
  );
}

/**
 * Whether the exports take and give plain numbers only, so that no reference leaves the module or enters it. A thrown
 * value does not count: JavaScript only hands it back to the module, before any other call.
 */
function hasNumericInterface(program: PhysicalModuleStorage<NeutralInstr>): boolean {
  return program.exports.every(({ name, desc }) => {
    if (readsThrownValue(name)) return true;
    if (desc.kind === "global") {
      const { type, mutable } = program.globals[desc.index]!;
      // A writable f64 global could import arbitrary NaN payloads without the parameter check.
      return isScalar(type) && !(mutable && type.kind === "f64");
    }
    if (desc.kind !== "func") return false;
    const { typeIdx } = program.functions[physicalFunctionIndex(program, desc.index)]!;
    const { params, results } = physicalFunctionType(program, typeIdx);
    return [...params, ...results].every(isScalar);
  });
}

/** What the objects of a program get that addresses its memory itself: only its own code makes that grow. */
const OBJECT_ROOM = 1 << 28;

const NEVER_RUNS: LoweredBody = { locals: [], body: [{ op: "unreachable" }] };
const DOES_NOTHING: LoweredBody = { locals: [], body: [] };

class ModuleLowering implements FunctionModule, ModuleSink, StartedProgram {
  readonly #program: PhysicalModuleStorage<NeutralInstr>;
  readonly types: DeclaredTypes;
  readonly layouts: Layouts;
  readonly places: Places;
  facts: PlaceFacts = DECLARED_ONLY;
  /** The bodies that rely on the facts. */
  #analyzed: ReadonlyMap<number, LoweredBody> | undefined;
  readonly functions: FunctionTable;
  readonly tests: TypeTests;
  readonly regions: MemoryRegions;
  readonly allocating: AllocatingCode;
  readonly #atEnd: ReadonlyMap<number, MemoryAtEnd>;
  readonly loopFields: LoopFields;
  readonly heap: Heap;
  readonly scans: SequenceScans;
  readonly #output: Pick<PhysicalModuleStorage, "types" | "functions" | "globals"> = {
    types: [],
    functions: [],
    globals: [],
  };
  readonly #image: StaticImage;
  readonly #allocator: BumpAllocator;
  readonly #collector: Collector;
  readonly #caches: WeakRecords;
  readonly #host: HostRegions;
  readonly #signatures = new Map<string, number>();
  readonly #globals: readonly LoweredGlobal[];
  readonly #added: WasmFunction[] = [];
  readonly #helpers = new Map<string, number>();
  readonly rootVisitors = new Set<number>();
  readonly #variables = new Map<string, number>();
  readonly #library: LibraryPart;
  /** The program's own globals, until the library's part of the module is complete. */
  readonly #ownGlobals: GlobalDef[] = [];
  readonly #functionPlaces: FunctionPlaces;
  /** The functions of the program itself. */
  readonly #rest: readonly number[];
  /** How many globals of the backend lie between those of the library and those of the program. */
  #globalsBehindLibrary = 0;
  readonly #exportedFunctions: ReadonlySet<number>;
  /** Writes the helpers that library code asks for: their code may name entries of the program, which have no place yet. */
  #waiting: (() => void)[] | undefined;

  constructor(
    program: PhysicalModuleStorage<NeutralInstr>,
    nested: boolean,
    initial: ReturnType<typeof initialState>,
    library = NO_LIBRARY,
    private readonly projection?: StartupProjection,
  ) {
    this.#program = program;
    this.#library = library;
    this.#waiting = library.functions ? [] : undefined;
    const { closed, types, layouts, functions, image, values } = initial;
    this.types = types;
    this.layouts = layouts;
    this.places = new Places(types);
    this.functions = functions;
    this.tests = new TypeTests(types, functions);
    this.#image = image;
    this.#globals = this.#lowerGlobals(values);
    if (!this.#waiting) this.#output.globals.push(...this.#ownGlobals);
    this.#allocator = new BumpAllocator(this, this.#image.end, program.memories.length ? OBJECT_ROOM : undefined);
    const roots = this.#globals.filter(({ mutable }) => mutable);
    const free = new FreeRecords(this, this.types, program.functions);
    this.#caches = new WeakRecords(this, this.types, this.layouts, this.#allocator);
    this.#collector = new Collector(this, this.types, this.layouts, this.#allocator, roots, this.#image, this.#caches);
    this.regions = new MemoryRegions(this, this.types, this.#allocator, roots, free, this.#caches, this.#collector);
    const calls = new CallGraph(program);
    this.#functionPlaces = new FunctionPlaces(library.functions, program.functions.length, calls);
    const keeps = nested || keepsObjects(program, this.types, calls);
    // What the host calls while a function runs may keep objects behind those of the function.
    const tidy = nested ? new Set<number>() : tidyFunctions(program, this.types, calls, free);
    this.allocating = new AllocatingCode(program, this.types, calls, tidy);
    this.#atEnd = memoryAtEnds(program, this.types, calls, tidy, this.allocating);
    this.loopFields = new LoopFields(program, this.types, calls);
    this.#host = new HostRegions(
      this,
      this.types,
      this.regions,
      this.#allocator,
      program.exports.map(({ name }) => name),
      this.#collector,
      !closed ? "fixed" : keeps ? { nested } : "nothing",
    );
    this.heap = new Heap(this, this.types, this.layouts, this.regions, this.#allocator, free);
    this.#rest = [...program.functions.keys()].filter((index) => !this.#functionPlaces.isOfLibrary(index));
    this.scans = new SequenceScans(this, this.layouts);
    this.#exportedFunctions = new Set(
      program.exports.flatMap(({ desc }) => (desc.kind === "func" ? [physicalFunctionIndex(program, desc.index)] : [])),
    );
  }

  /** Learns what holds in the whole program, which runs from its start or begins as `evaluated`. */
  analyze(evaluated?: Evaluated): void {
    const program = evaluated ? { ...this.#program, startFuncIdx: undefined } : this.#program;
    const facts = new ProgramFacts(this.types);
    this.facts = facts;
    tellFirstFacts(facts, program, this, {
      image: evaluated?.state.image ?? this.#image.bytes,
      start: this.#image.start,
      global: (index) => {
        const { type, known, initial } = this.#globals[index]!;
        if (known && this.types.isReference(type)) return undefined;
        return evaluated?.state.globals.get(index) ?? initial;
      },
    });
    /** Such as a setup that the start has finished. */
    const isDone = (index: number): boolean =>
      evaluated !== undefined && evaluated.module.code.isEmpty(evaluated.module.functions[index]!.list);
    this.#analyzed = facts.solve((index) => (isDone(index) ? DOES_NOTHING : this.#lowerBody(index)));
  }

  lower(): Partial<PhysicalModuleStorage> {
    const lowered = this.#lowerLibrary();
    const helpers = this.#library.functions ? this.#added.length : 0;
    this.#functionPlaces.placeRest(this.#rest, helpers);
    this.#completeLibraryPart();
    lowered.push(...this.#added.slice(0, helpers), ...this.#rest.map((index) => this.#lowerFunction(index)));
    const { startFuncIdx } = this.#program;
    const exports = this.#program.exports.map((entry) => ({ ...entry, desc: this.#exported(entry) }));
    const functions = () => [...lowered, ...this.#added.slice(helpers)];
    const all = () => ({ types: this.#output.types, functions: functions() });
    const shares = handOutPasses(lowered, all, this);
    const memory: MemoryDef = {
      min: pagesOf(this.#memoryEnd(this.#image.end)),
      ...(shares.length && { max: MAX_PAGES, shared: true }),
    };
    if (shares.length) exports.push({ name: HELPERS_MEMORY, desc: { kind: "memory", index: 0 } });
    return {
      ...this.#output,
      ...this.functions.resources(this.#functionPlaces),
      functions: functions(),
      ...(startFuncIdx !== undefined && { startFuncIdx: this.callee(startFuncIdx).index }),
      ...(shares.length && { loopHelpers: helperModule(all(), shares, this, memory) }),
      tags: this.#program.tags.map((tag) => ({ ...tag, typeIdx: this.signature(this.types.signature(tag.typeIdx)) })),
      exports,
      memories: [memory],
      funcOrdinalToPosition: [],
    };
  }

  #lowerFunction(index: number): WasmFunction {
    const { name, typeIdx, exported, runsLoopPasses } = this.#program.functions[index]!;
    const { locals, body } = this.#analyzed ? (this.#analyzed.get(index) ?? NEVER_RUNS) : this.#lowerBody(index);
    return { ...this.#function(name, this.types.signature(typeIdx), locals, body), exported, runsLoopPasses };
  }
  #lowerBody(index: number): LoweredBody {
    const { typeIdx, locals, body } = this.#program.functions[index]!;
    return lowerFunction(this, {
      index,
      signature: this.types.signature(typeIdx),
      locals,
      body,
      exported: this.#exportedFunctions.has(index),
      memoryAtEnd: this.#atEnd.get(index),
    });
  }

  #lowerLibrary(): WasmFunction[] {
    const { ofLibrary, added } = this.#functionPlaces;
    const { kept } = this.#library;
    if (!kept) return ofLibrary.map((index) => this.#lowerFunction(index));
    const functions = ofLibrary.map((index) => this.#program.functions[index]!);
    const source = { functions, placeOf: added, answers: this.#answers(ofLibrary) };
    return kept.functions(source, this.tests, this.loopFields, {
      lower: (place) => this.#lowerRecorded(ofLibrary[place]!),
      take: ({ types, globals }) => {
        types.forEach((type) => this.signature(type));
        this.#output.globals.push(...globals);
      },
    });
  }
  #lowerRecorded(index: number): ReturnType<LibraryTarget["lower"]> {
    const { types, globals } = this.#output;
    const before = { types: types.length, globals: globals.length, shared: this.#added.length + this.#variables.size };
    const lowered = this.#lowerFunction(index);
    return {
      lowered,
      types: types.slice(before.types) as FuncTypeDef[],
      globals: globals.slice(before.globals),
      isShared: this.#added.length + this.#variables.size > before.shared,
    };
  }
  /** What the whole program decides about the code of the functions at `indices`, except what is asked now and then. */
  #answers(indices: readonly number[]): string {
    const { types, functions, globals } = this.#library;
    const answers = [
      // A name can hold a number of the program. The backend's own tell what the global is for.
      ...[this.#output.types, this.#output.globals.map((global, index) => (index < globals ? global.init : global))],
      ...[this.heap.reusedObject, this.types.answers(types), this.functions.answers, this.allocating.answers(indices)],
      this.#image.textAnswers(),
      indices.map((index) => this.#atEnd.get(index)),
      ...[indices.filter((index) => this.#exportedFunctions.has(index)), indices.length - functions],
    ];
    return textOf(answers);
  }

  /** The regions of the started program have ended: their globals are not among these and begin anew. */
  state(
    memory: ArrayBuffer,
    global: (index: number) => number | bigint,
    code: LeftCode,
    room: number,
  ): ProgramState | undefined {
    const trace = (extensions?: ReadonlyMap<number, StartupExtension>) => {
      const heap = new LiveHeap(this.types, this.layouts, memory, this.#image, extensions);
      const globals = new Map<number, number | bigint>();
      for (const { mutable, index, type } of this.#globals)
        if (mutable)
          globals.set(index, heap.value(type, code.globals.has(index) ? global(index) : this.types.zero(type)));
      for (const integer of code.integers) heap.integer(integer);
      // The records of a list are static, so their addresses stay.
      for (const index of this.#caches.globals) {
        heap.integer(global(index));
        globals.set(index, global(index));
      }
      const image = heap.image(room);
      return { heap, globals, image };
    };
    let { heap, globals, image } = trace();
    if (image && this.projection) {
      const changes = heap.project(this.projection, (index) => {
        const { read, type } = this.#globals[index]!;
        if (!this.types.isReference(type)) return;
        return read.op === "i32.const" || read.op === "i64.const" ? heap.referenceAddress(read.value) : undefined;
      });
      if (changes.size) {
        const projected = trace(changes);
        if (projected.image) ({ globals, image } = projected);
      }
    }
    if (!image) return undefined;
    if (this.#allocator.pointer !== undefined) globals.set(this.#allocator.pointer, image.length);
    for (const [index, value] of this.#collector.startingAt(image.length)) globals.set(index, value);
    const dataSegments = nonZeroSegments(image, this.#image.start);
    return { image, dataSegments, memoryEnd: this.#memoryEnd(image.length), globals };
  }
  /** Where the memory has to end at least when the program starts with objects up to `objectsEnd`. */
  #memoryEnd(objectsEnd: number): number {
    return this.#allocator.used ? Math.max(this.#allocator.firstEnd, objectsEnd) : objectsEnd;
  }

  /** What the host gets: a function that allocates gives its memory back. */
  #exported({ name, desc }: WasmExport): WasmExport["desc"] {
    if (desc.kind === "global") return { ...desc, index: this.global(desc.index).index };
    if (desc.kind !== "func") return desc;
    const callee = this.callee(desc.index);
    if (!this.#allocator.used) return { ...desc, index: callee.index };
    const { body } = this.#program.functions[physicalFunctionIndex(this.#program, desc.index)]!;
    return { ...desc, index: this.#host.entry(name, callee, this.allocating.makesNothing(body)) };
  }

  #function(name: string, signature: FuncTypeDef, locals: ValType[], body: WasmFunction["body"]): WasmFunction {
    const declared = locals.map((type, index) => ({ name: `l${index}`, type }));
    return { name, typeIdx: this.signature(signature), locals: declared, body, exported: false };
  }
  helper(name: string, params: ValType[], results: ValType[], locals: ValType[], body: () => Instr[]): number {
    let index = this.#helpers.get(name);
    if (index === undefined) {
      const waiting = this.#waiting;
      const fn = this.#function(name, { kind: "func", params, results }, locals, waiting ? [] : body());
      waiting?.push(() => (fn.body = body()));
      index = (waiting ? this.#functionPlaces.ofLibrary : this.#program.functions).length + this.#added.push(fn) - 1;
      this.#helpers.set(name, index);
    }
    return index;
  }
  /** Nothing is added to the library's part any more, so the program's own entries have their places from here on. */
  #completeLibraryPart(): void {
    const waiting = this.#waiting;
    if (!waiting) return;
    this.#waiting = undefined;
    const { globals } = this.#output;
    this.#globalsBehindLibrary = globals.length - this.#library.globals;
    globals.push(...this.#ownGlobals);
    for (const write of waiting) write();
  }
  rootVisitor(...helper: Parameters<ModuleSink["helper"]>): number {
    const index = this.helper(...helper);
    this.rootVisitors.add(index);
    return index;
  }
  variable(name: string, init: number): number {
    let index = this.#variables.get(name);
    if (index === undefined)
      this.#variables.set(name, (index = this.addGlobal({ name, type: I32, mutable: true, init: [i32(init)] })));
    return index;
  }
  hasVariable(name: string): boolean {
    return this.#variables.has(name);
  }
  addGlobal(global: PhysicalModuleStorage["globals"][number]): number {
    return this.#output.globals.push(global) - 1;
  }
  signature({ params, results }: FuncTypeDef): number {
    const carriers = (types: readonly ValType[]): ValType[] => types.map((type) => this.types.carrier(type));
    const signature: FuncTypeDef = { kind: "func", params: carriers(params), results: carriers(results) };
    const key = JSON.stringify(signature);
    let index = this.#signatures.get(key);
    if (index === undefined) this.#signatures.set(key, (index = this.#output.types.push(signature) - 1));
    return index;
  }

  callee(handle: number): { index: number; signature: FuncTypeDef } {
    const index = physicalFunctionIndex(this.#program, handle);
    return {
      index: this.#functionPlaces.of(index),
      signature: this.types.signature(this.#program.functions[index]!.typeIdx),
    };
  }
  payload(tag: number): readonly ValType[] {
    return this.types.signature(this.#program.tags[tag]!.typeIdx).params;
  }
  global(index: number): LoweredGlobal {
    return this.#globals[index]!;
  }
  #lowerGlobals(values: ReturnType<typeof initialState>["values"]): LoweredGlobal[] {
    return this.#program.globals.map(({ name, type, mutable }, position) => {
      const initial = values[position]!;
      const value = constant(initial);
      // Fields may change, but an immutable binding still names the same allocation.
      const known =
        !mutable && initial.sourceType.kind === "ref" ? { type: initial.sourceType.typeIdx, nonNull: true } : undefined;
      const ofLibrary = position < this.#library.globals;
      const definition = { name, type: this.types.carrier(type), mutable, init: [value] };
      (ofLibrary ? this.#output.globals : this.#ownGlobals).push(definition);
      const place = (): number => {
        if (ofLibrary) return position;
        if (this.#waiting) throw new Error(`linear backend: library code names the program's variable ${name}`);
        return position + this.#globalsBehindLibrary;
      };
      return {
        type,
        mutable,
        known,
        initial: initial.value,
        get index() {
          return place();
        },
        get read() {
          return mutable ? readGlobal(place()) : value;
        },
      };
    });
  }
}
