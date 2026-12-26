// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The linear backend's last step, the counterpart of the WasmGC backend's program finalization: the sealed
// neutral program gets addresses in linear memory and `JSValue`s for its references. Its functions keep their indices;
// the ones the backend adds follow behind them.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmExport, WasmFunction } from "../../wasm/model/module-records.js";
import { constant } from "../../wasm/model/constants.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import { withoutFinishedSetups } from "../../wasm/physical/finished-setups.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import type { WithBodies } from "../../wasm/physical/neutral-program.js";
import { isScalar } from "../../wasm/physical/numeric-signatures.js";
import { indexPhysicalTypes } from "../../wasm/physical/type-layout.js";
import { physicalFunctionIndex, physicalFunctionType } from "../../wasm/physical/validate-module.js";
import { AllocatingCode } from "./allocating-code.js";
import { BumpAllocator } from "./bump-allocator.js";
import { CallGraph } from "./call-graph.js";
import { DeclaredTypes } from "./declared-types.js";
import { beginningWith, type ProgramState, runStart, type StartedProgram } from "./evaluated-startup.js";
import { tellFirstFacts } from "./first-facts.js";
import {
  type FunctionModule,
  isObjectOperation,
  type LoweredBody,
  type LoweredGlobal,
  lowerFunction,
} from "./function-lowering.js";
import { FunctionTable } from "./function-table.js";
import { Heap } from "./heap.js";
import { HostRegions } from "./host-regions.js";
import { LiveHeap } from "./live-heap.js";
import { LoopFields } from "./loop-fields.js";
import { PAGE_SIZE, pagesOf } from "./memory-image.js";
import { MemoryRegions } from "./memory-regions.js";
import type { StartModule } from "../../wasm/physical/started-module.js";
import type { ModuleSink } from "./module-sink.js";
import { Places } from "./places.js";
import { DECLARED_ONLY, type PlaceFacts, ProgramFacts } from "./program-facts.js";
import { Layouts } from "./record-layout.js";
import { SequenceScans } from "./sequence-scans.js";
import { StaticImage } from "./static-image.js";
import { TypeTests } from "./type-tests.js";
import { WeakRecords } from "./weak-records.js";

interface LinearOptions {
  /** Whether to look at the whole program first, for the tests that no function needs (#9617). */
  readonly analyzes?: boolean;
  /** Runs its top-level code now (#9024). */
  readonly start?: StartModule;
  /** See {@link StaticImage}. */
  readonly reserved?: number;
}

/**
 * A program without objects has nothing to lower and is returned as it is. One that addresses memory itself can have
 * constant objects: they lie behind the pages that it says are its own.
 */
export function lowerToLinearMemory<M extends PhysicalModuleStorage<NeutralInstr>>(
  program: M,
  { analyzes, start, reserved }: LinearOptions = {},
): WithBodies<M, Instr> {
  if (!usesObjects(program)) return program as WithBodies<M, Instr>;
  if (program.imports.length || program.tables.length)
    throw new Error("linear backend: a program with objects cannot have an import or a table");
  const [own] = program.memories;
  const lowering = new ModuleLowering(program, own ? own.min * PAGE_SIZE : reserved);
  const module = (rest: M): WithBodies<M, Instr> => ({ ...rest, ...lowering.lower(rest) });
  const started = start && runStart(module(program), lowering, start);
  const rest = started ? { ...withoutFinishedSetups(program, started.globalValue), startFuncIdx: undefined } : program;
  if (analyzes) lowering.analyze(rest, started?.state);
  return started ? beginningWith(module(rest), started.state) : module(rest);
}

function usesObjects({ types, functions, globals }: PhysicalModuleStorage<NeutralInstr>): boolean {
  if (indexPhysicalTypes(types).entries.some(({ definition }) => definition.kind !== "func")) return true;
  let found = false;
  for (const code of [...functions.map((fn) => fn.body), ...globals.map((global) => global.init)])
    walkInstructionDag(code, (instr) => {
      found ||= isObjectOperation(instr) || instr.op === "function.call";
    });
  return found;
}

/** Whether the exports take and give plain numbers only, so that no reference leaves the module or enters it. */
function hasNumericInterface(program: PhysicalModuleStorage<NeutralInstr>): boolean {
  return program.exports.every(({ desc }) => {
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

const NEVER_RUNS: LoweredBody = { locals: [], body: [{ op: "unreachable" }] };

class ModuleLowering implements FunctionModule, ModuleSink, StartedProgram {
  readonly #program: PhysicalModuleStorage<NeutralInstr>;
  readonly types: DeclaredTypes;
  readonly layouts: Layouts;
  readonly places: Places;
  facts: PlaceFacts = DECLARED_ONLY;
  readonly functions: FunctionTable;
  readonly tests: TypeTests;
  readonly regions: MemoryRegions;
  readonly allocating: AllocatingCode;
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
  readonly #caches: WeakRecords;
  readonly #host: HostRegions;
  readonly #signatures = new Map<string, number>();
  readonly #globals: readonly LoweredGlobal[];
  readonly #exported: ReadonlySet<number>;
  /** The bodies that rely on the analysis. */
  #analyzed: ReadonlyMap<number, LoweredBody> | undefined;
  readonly #added: WasmFunction[] = [];
  readonly #helpers = new Map<string, number>();

  constructor(program: PhysicalModuleStorage<NeutralInstr>, reserved?: number) {
    this.#program = program;
    this.types = new DeclaredTypes(program.types, hasNumericInterface(program));
    this.layouts = new Layouts(this.types);
    this.places = new Places(this.types);
    this.functions = new FunctionTable(program, this.types);
    this.#exported = new Set(
      program.exports.flatMap(({ desc }) => (desc.kind === "func" ? [physicalFunctionIndex(program, desc.index)] : [])),
    );
    this.tests = new TypeTests(this.types, this.functions);
    this.#image = new StaticImage(this.types, this.layouts, this.functions, reserved);
    this.#globals = this.#lowerGlobals();
    this.#allocator = new BumpAllocator(this, this.#image.end);
    const roots = this.#globals.filter(({ mutable }) => mutable);
    this.#caches = new WeakRecords(this, this.types, this.layouts, this.#allocator);
    this.regions = new MemoryRegions(this, this.types, this.#allocator, roots, this.#caches);
    const calls = new CallGraph(program);
    this.allocating = new AllocatingCode(program, this.types, calls);
    this.loopFields = new LoopFields(program, this.types, calls);
    this.#host = new HostRegions(
      this,
      this.types,
      this.regions,
      this.#allocator,
      program.exports.map(({ name }) => name),
    );
    this.heap = new Heap(this, this.types, this.layouts, this.regions, this.#allocator);
    this.scans = new SequenceScans(this, this.layouts);
  }

  /** Learns what holds in all of `program`, whose memory and globals begin as in `state` if it has started. */
  analyze(program: PhysicalModuleStorage<NeutralInstr>, state?: ProgramState): void {
    const facts = new ProgramFacts(this.types);
    this.facts = facts;
    tellFirstFacts(facts, program, this, {
      image: state?.image ?? this.#image.bytes,
      start: this.#image.start,
      global: (index) => state?.globals.get(index) ?? this.#globals[index]!.initial,
    });
    this.#analyzed = facts.solve((index) => this.#body(program.functions[index]!, index));
  }

  /** `program` is the one that was analyzed last, if any was. */
  lower(program: PhysicalModuleStorage<NeutralInstr>): Partial<PhysicalModuleStorage> {
    const lowered = program.functions.map((fn, index) => {
      const { locals, body } = this.#analyzed ? (this.#analyzed.get(index) ?? NEVER_RUNS) : this.#body(fn, index);
      return { ...this.#function(fn.name, this.types.signature(fn.typeIdx), locals, body), exported: fn.exported };
    });
    if (program.memories.length && this.#allocator.used)
      throw new Error("linear backend: a program that addresses memory itself cannot make objects");
    const exports = program.exports.map((entry) => ({ ...entry, desc: this.#export(entry) }));
    return {
      ...this.#output,
      ...this.functions.resources(),
      functions: [...lowered, ...this.#added],
      tags: program.tags.map((tag) => ({ ...tag, typeIdx: this.signature(this.types.signature(tag.typeIdx)) })),
      exports,
      memories: [{ min: pagesOf(this.#image.end) }],
      dataSegments: this.#image.segments(),
      funcOrdinalToPosition: [],
    };
  }

  #body({ typeIdx, locals, body }: WasmFunction<NeutralInstr>, index: number): LoweredBody {
    const signature = this.types.signature(typeIdx);
    return lowerFunction(this, { index, signature, locals, body, exported: this.#exported.has(index) });
  }

  /** The regions of the started program have ended: their globals are not among these and begin anew. */
  state(memory: ArrayBuffer, global: (index: number) => number | bigint, room: number): ProgramState | undefined {
    const heap = new LiveHeap(this.types, this.layouts, memory, this.#image.end);
    const globals = new Map<number, number | bigint>();
    for (const { mutable, index, type } of this.#globals)
      if (mutable) globals.set(index, heap.value(type, global(index)));
    const image = heap.image(room);
    if (!image) return undefined;
    if (this.#allocator.pointer !== undefined) globals.set(this.#allocator.pointer, image.length);
    // The records of a list are static, so their addresses stay.
    for (const index of this.#caches.globals) globals.set(index, global(index));
    return { image, globals };
  }

  /** What the host gets: a function that allocates gives its memory back. */
  #export({ name, desc }: WasmExport): WasmExport["desc"] {
    if (desc.kind === "global") return { ...desc, index: this.global(desc.index).index };
    if (desc.kind !== "func" || !this.#allocator.used) return desc;
    return { ...desc, index: this.#host.entry(name, this.callee(desc.index)) };
  }

  #function(name: string, signature: FuncTypeDef, locals: ValType[], body: WasmFunction["body"]): WasmFunction {
    const declared = locals.map((type, index) => ({ name: `l${index}`, type }));
    return { name, typeIdx: this.signature(signature), locals: declared, body, exported: false };
  }
  helper(name: string, params: ValType[], results: ValType[], locals: ValType[], body: () => Instr[]): number {
    let index = this.#helpers.get(name);
    if (index === undefined) {
      const fn = this.#function(name, { kind: "func", params, results }, locals, body());
      index = this.#program.functions.length + this.#added.push(fn) - 1;
      this.#helpers.set(name, index);
    }
    return index;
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
    return { index, signature: this.types.signature(this.#program.functions[index]!.typeIdx) };
  }
  payload(tag: number): readonly ValType[] {
    return this.types.signature(this.#program.tags[tag]!.typeIdx).params;
  }
  global(index: number): LoweredGlobal {
    return this.#globals[index]!;
  }
  #lowerGlobals(): LoweredGlobal[] {
    return this.#program.globals.map(({ name, type, mutable, init }) => {
      const initial = this.#image.global(init, type);
      const value = constant(initial);
      // Fields may change, but an immutable binding still names the same allocation.
      const known =
        !mutable && initial.sourceType.kind === "ref" ? { type: initial.sourceType.typeIdx, nonNull: true } : undefined;
      const index = this.addGlobal({ name, type: this.types.carrier(type), mutable, init: [value] });
      return {
        type,
        index,
        mutable,
        known,
        initial: initial.value,
        read: mutable ? { op: "global.get", index } : value,
      };
    });
  }
}
