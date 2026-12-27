// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// IrFunctionBuilder — imperative builder for constructing IrFunction values.
//
// Phase 1 keeps the API narrow: allocate params, open a block, emit instrs,
// terminate the block. No control-flow primitives yet (if/loop sugar) — those
// come in Phase 2 together with AST→IR lowering for real control-flow.

import type { OwnPropertyTest } from "./nodes.js";
import {
  asBlockId,
  asLabelId,
  asValueId,
  closureSignatureEquals,
  irVal,
  irDynamic,
  AllocKind,
  AllocSiteId,
  IrBinop,
  IrBlock,
  IrBlockId,
  IrClassMemberKind,
  IrClassShape,
  IrClosureSignature,
  IrConst,
  IrFuncRef,
  IrFunction,
  IrGlobalRef,
  IrInstr,
  IrInstrRegExpLiteral,
  IrInstrGenYield,
  IrInstrIf,
  IrInstrIfStmt,
  IrLabelId,
  IrObjectShape,
  IrParam,
  IrSiteId,
  IrSlotDef,
  IrTerminator,
  IrType,
  IrUnop,
  IrValueId,
  IrValueIdAllocator,
  IrVecAccess,
  irFnctor,
  irTypeEquals,
  mapDirectUses,
  mapTerminatorUses,
} from "./nodes.js";
import { irFnctorShapeEquals, validateIrFnctorShape, type IrFnctorShape } from "./fnctor-abi.js";
import { copyIrPreparationData, type AllocSiteRegistry } from "./alloc-registry.js";
import { freezePreparedIrRuntimeValue } from "./program/data.js";
import type { IrSourceMapOrigin } from "../shared/contracts/ir-unit-inventory.js";
import type { Instr, ValType } from "./types.js";
import type { RareArm } from "../wasm/model/instructions.js";
import type { IrCountedStringAppendSiteId } from "./strings/counted-string-append-provenance.js";
import { irBool } from "./numeric/boolean-brand.js";
// #3954 phase 1 — the builder's payload-shape question ("does this partition
// have a payload, and of what shape?") is a `TagDomain` question.
// #3954 phase 3 (W5) — the builder now HOLDS its domain (constructor arg,
// defaulting to `producer.ts`'s) instead of reaching for the global inside
// `emitUnbox`, and `emitUnbox`/`emitTagTest` take a neutral `TagId`. `js-tag.ts`
// is no longer imported: the builder names no ECMAScript partition.
import { loweringTrace } from "./lowering/lowering-trace.js";
import { defaultTagDomain } from "./producer.js";
import type { TagDomain, TagId } from "./tag-domain.js";
import type { IrStringConcatMode, IrStringEncoding } from "./string-runtime.js";
import { INTRINSIC_DEFINITIONS, type IntrinsicId } from "./intrinsics.js";
import { BUFFER_LAYOUTS, type IrNumberBuffer, typedArrayType } from "./core/number-buffers.js";
import { MEMORY_ACCESSES, type MemoryAccess, type MemoryAlias } from "./core/memory-access.js";
import { readsCallFrame } from "./core/closure-invocation-callables.js";
import { IrInvariantError } from "./outcomes.js";

type CapturedBuilderSite = Extract<IrSiteId, { readonly origin: IrSourceMapOrigin }>;

interface OpenBlock {
  readonly id: IrBlockId;
  readonly blockArgs: IrValueId[];
  readonly blockArgTypes: IrType[];
  readonly instrs: IrInstr[];
}

/** The operators whose NaN is a quiet one (Wasm core §4.3.3, NaN propagation). */
const QUIET_OPERATORS: ReadonlySet<string> = new Set([
  "f64.add",
  "f64.sub",
  "f64.mul",
  "f64.div",
  "f64.convert_i32_s",
  "f64.convert_i32_u",
]);
/** The operators that give the same for every NaN, up to which quiet one it is. */
const NAN_BLIND_OPERATORS: ReadonlySet<string> = new Set([
  ...QUIET_OPERATORS,
  "f64.eq",
  "f64.ne",
  "f64.lt",
  "f64.le",
  "f64.gt",
  "f64.ge",
  "i32.trunc_sat_f64_s",
]);

export class IrFunctionBuilder {
  private readonly allocator = new IrValueIdAllocator();
  private readonly params: IrParam[] = [];
  private readonly finished: IrBlock[] = [];
  private readonly valueTypes = new Map<IrValueId, IrType>();
  // Exact i32 values widened to f64. SSA values are immutable, so a later
  // truncation of the widened result can always recover the original i32 even
  // when unrelated instructions were emitted between the two conversions.
  private readonly exactI32Widenings = new Map<IrValueId, IrValueId>();
  private current: OpenBlock | null = null;
  // Block IDs are assigned from a monotonic counter rather than from
  // `finished.length`, so forward references (br_if with a not-yet-opened
  // target) can reserve an ID before its defining block exists.
  private nextBlockId = 0;
  private readonly reserved = new Set<IrBlockId>();
  // Slice 6 (#1169e): Wasm-local slots for cross-iteration mutable state.
  private readonly slotDefs: IrSlotDef[] = [];
  // Slice 6 (#1169e): instrs collected by the for-of body builder land in
  // a side buffer when `bodyBuffer` is non-null; the for-of `body` field
  // captures them as a self-contained sequence rather than appending to the
  // current block.
  private bodyBuffer: IrInstr[] | null = null;
  private readonly constantTexts = new Set<IrValueId>();
  // Slice 7a (#1169f): generator / async metadata. Set via `setFuncKind`
  // before the first block is opened. Default is `"regular"` (no special
  // treatment in lowering).
  private funcKind: "regular" | "generator" | "async" = "regular";
  private properTail = false;
  /** (#8731) A call that enters source code without the dispatcher is emitted ({@link requireEntryFrame}). */
  private calledSource = false;
  // #2952 slice 2 — per-function loop-label allocator (see IrLabelId in
  // nodes.ts). Labels identify loop frames for `br.label`; unlabeled
  // break/continue resolve to the innermost loop's synthesised label.
  private nextLabelId = 0;
  declare private sourceSiteCapture?: {
    current: CapturedBuilderSite | undefined;
    capture: (site: IrSiteId) => CapturedBuilderSite;
  };

  constructor(
    readonly id: Pick<IrFunction, "unitId" | "name">,
    private readonly resultTypes: readonly IrType[],
    private readonly exported = false,
    // #1586: module-global allocation-site registry. Optional so test builders
    // and any non-module-driven construction work without one — emitters then
    // simply leave `alloc` unset, which is inert at lowering.
    private allocRegistry?: AllocSiteRegistry,
    // #3954 phase 3 (W5): the tag domain the `dynamic` values built here are
    // interpreted against. Defaults to the producer axis's default
    // (`producer.ts`), so every existing caller is unchanged; a non-JS producer
    // passes its own domain instead of the builder reaching for a global.
    private readonly tagDomain: TagDomain = defaultTagDomain(),
    captureSourceSites = false,
  ) {
    if (captureSourceSites) {
      const invalid = (detail: string): never => {
        throw new Error(`IrFunctionBuilder: requested source origin ${detail}`);
      };
      const capture = (site: IrSiteId): CapturedBuilderSite => {
        const copied = copyIrPreparationData(site);
        if (!copied || typeof copied !== "object" || !copied.origin)
          return invalid("requires an enriched source or generated site");
        const origin = copied.origin;
        if (origin.kind === "source") {
          if (
            !Number.isSafeInteger(copied.line) ||
            !Number.isSafeInteger(copied.column) ||
            copied.line! < 1 ||
            copied.column! < 0 ||
            !origin.point
          )
            return invalid("requires source coordinates and a source point");
          return freezePreparedIrRuntimeValue({ ...copied, line: copied.line!, column: copied.column!, origin });
        }
        if (origin.kind === "generated") {
          if (Object.hasOwn(copied, "line") || Object.hasOwn(copied, "column"))
            return invalid("generated sites must omit diagnostic coordinates");
          return freezePreparedIrRuntimeValue({ origin });
        }
        return invalid("has an unknown origin variant");
      };
      const state: NonNullable<IrFunctionBuilder["sourceSiteCapture"]> = { current: undefined, capture };
      this.sourceSiteCapture = state;
      const select = (explicit?: IrSiteId): CapturedBuilderSite => {
        const current = state.current;
        if (!current) return invalid("requires an active scope");
        if (explicit === undefined) return current;
        const copied = copyIrPreparationData(explicit);
        if (copied.origin !== undefined) return capture(copied);
        if (current.origin.kind !== "source" || copied.line !== current.line || copied.column !== current.column)
          return invalid("diagnostic coordinates do not match the active source scope");
        return current;
      };
      const push = this.pushInstr.bind(this);
      const terminate = this.terminate.bind(this);
      const allocate = this.allocId.bind(this);
      this.pushInstr = (instr) => push({ ...instr, site: select(instr.site) });
      this.terminate = (terminator) => terminate({ ...terminator, site: select(terminator.site) });
      this.allocId = (kind, type, site) => allocate(kind, type, select(site));
    }
  }

  /** Capture one requested lexical scope without changing semantic rollback. */
  withSourceSite<T>(site: CapturedBuilderSite, run: () => T): T {
    const state = this.sourceSiteCapture;
    if (!state) return run();
    const captured = state.capture(site);
    const previous = state.current;
    state.current = captured;
    try {
      return run();
    } finally {
      state.current = previous;
    }
  }

  /**
   * #1586: mint a stable allocation-site id for a value-creating instr. Returns
   * `undefined` when no registry is wired (test builders), in which case the
   * instr's `alloc` field stays absent — lowering ignores it either way.
   */
  private allocId(kind: AllocKind, type: IrType, site?: IrSiteId): AllocSiteId | undefined {
    return this.allocRegistry?.fresh(kind, type, site);
  }

  // --- params -------------------------------------------------------------

  addParam(name: string, type: IrType): IrValueId {
    if (this.current !== null) {
      throw new Error(`IrFunctionBuilder: params must be declared before the first block (func ${this.id.name})`);
    }
    const value = this.freshValue(type);
    this.params.push({ name, type, value });
    return value;
  }

  // --- blocks -------------------------------------------------------------

  openBlock(blockArgTypes: readonly IrType[] = []): IrBlockId {
    if (this.current !== null) {
      throw new Error(`IrFunctionBuilder: previous block not terminated (func ${this.id.name})`);
    }
    const id = asBlockId(this.nextBlockId++);
    this.current = this.makeOpen(id, blockArgTypes);
    return id;
  }

  /**
   * Allocate a block ID without opening it — for forward references in a
   * terminator that must branch to a block we haven't emitted yet. The caller
   * MUST later activate it with `openReservedBlock(id)` before `finish()`.
   */
  reserveBlockId(): IrBlockId {
    const id = asBlockId(this.nextBlockId++);
    this.reserved.add(id);
    return id;
  }

  /**
   * Activate a previously reserved block ID as the current open block.
   */
  openReservedBlock(id: IrBlockId, blockArgTypes: readonly IrType[] = []): void {
    if (this.current !== null) {
      throw new Error(`IrFunctionBuilder: previous block not terminated (func ${this.id.name})`);
    }
    if (!this.reserved.has(id)) {
      throw new Error(`IrFunctionBuilder: block ${id as number} was not reserved (func ${this.id.name})`);
    }
    this.reserved.delete(id);
    this.current = this.makeOpen(id, blockArgTypes);
  }

  private makeOpen(id: IrBlockId, blockArgTypes: readonly IrType[]): OpenBlock {
    const blockArgs: IrValueId[] = [];
    for (const ty of blockArgTypes) {
      const v = this.freshValue(ty);
      blockArgs.push(v);
    }
    return { id, blockArgs, blockArgTypes: [...blockArgTypes], instrs: [] };
  }

  blockArg(slot: number): IrValueId {
    const cur = this.requireBlock();
    if (slot < 0 || slot >= cur.blockArgs.length) {
      throw new Error(`IrFunctionBuilder: block arg slot ${slot} out of range`);
    }
    return cur.blockArgs[slot];
  }

  terminate(given: IrTerminator): void {
    const terminator = mapTerminatorUses(given.kind === "return" ? this.convertedReturn(given) : given, this.made);
    const cur = this.requireBlock();
    this.finished.push({
      id: cur.id,
      blockArgs: cur.blockArgs,
      blockArgTypes: cur.blockArgTypes,
      instrs: cur.instrs,
      terminator: loweringTrace.placed(terminator),
    });
    this.current = null;
  }

  private convertedReturn(terminator: Extract<IrTerminator, { kind: "return" }>): IrTerminator {
    const [given = null] = terminator.values;
    const value = this.returned(given);
    return value === given ? terminator : { ...terminator, values: value === null ? [] : [value] };
  }

  // --- instructions -------------------------------------------------------

  emitConst(value: IrConst, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "const", value, result, resultType });
    if (value.kind === "f64") this.quietNumbers.add(result);
    return result;
  }

  /** (#7839) A call with a result type answers its value: no caller needs a void check. */
  emitCall(target: IrFuncRef, args: readonly IrValueId[], resultType: IrType, prototypeMethod?: string): IrValueId;
  emitCall(
    target: IrFuncRef,
    args: readonly IrValueId[],
    resultType: IrType | null,
    prototypeMethod?: string,
  ): IrValueId | null;
  emitCall(
    target: IrFuncRef,
    args: readonly IrValueId[],
    resultType: IrType | null,
    prototypeMethod?: string,
  ): IrValueId | null {
    const { binding } = target;
    if (binding.kind === "unit") this.calledSource = true;
    else if (binding.kind === "intrinsic" && readsCallFrame(binding.symbol)) this.requireEntryFrame(binding.symbol);
    const result = this.freshResult(resultType);
    // #1588 Phase 2: a call that produces a string is a string allocation site.
    // Minting the id is inert at lowering (the encoding analysis reads it; the
    // emitted Wasm is unchanged), and gives the analysis an attachment point
    // for call-result origin rules (JSON.parse, string methods, …).
    const alloc = resultType?.kind === "string" ? this.allocId("string", resultType) : undefined;
    this.pushInstr({
      kind: "call",
      target,
      args: [...args],
      result,
      resultType,
      alloc,
      ...(prototypeMethod && { prototypeMethod }),
    });
    return result;
  }

  /** Emit one closed semantic intrinsic before any runtime provider is chosen. */
  emitIntrinsic(id: IntrinsicId, args: readonly IrValueId[], site?: IrSiteId): IrValueId {
    const definition = INTRINSIC_DEFINITIONS[id];
    if (args.length !== definition.signature.params.length) {
      throw new Error(
        `IrFunctionBuilder: ${id} expects ${definition.signature.params.length} argument(s), received ${args.length}`,
      );
    }
    for (let index = 0; index < args.length; index++) {
      const actual = this.typeOf(args[index]!);
      const expected = definition.signature.params[index]!;
      if (!irTypeEquals(actual, expected)) {
        throw new Error(`IrFunctionBuilder: ${id} argument ${index} does not match its semantic signature`);
      }
    }
    const result = this.freshValue(definition.signature.result);
    this.pushInstr({
      kind: "intrinsic",
      id,
      version: definition.signature.version,
      args: [...args],
      result,
      resultType: definition.signature.result,
      ...(site ? { site } : {}),
    });
    return result;
  }

  emitGlobalGet(target: IrGlobalRef, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "global.get", target, result, resultType });
    return result;
  }

  emitGlobalSet(target: IrGlobalRef, value: IrValueId): void {
    this.pushInstr({ kind: "global.set", target, value, result: null, resultType: null });
  }

  emitBinary(op: IrBinop, lhs: IrValueId, rhs: IrValueId, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    const operand = (value: IrValueId): IrValueId => (NAN_BLIND_OPERATORS.has(op) ? this.beforeQuiet(value) : value);
    this.pushInstr({ kind: "binary", op, lhs: operand(lhs), rhs: operand(rhs), result, resultType });
    if (QUIET_OPERATORS.has(op)) this.quietNumbers.add(result);
    return result;
  }

  emitUnary(op: IrUnop, rand: IrValueId, resultType: IrType): IrValueId {
    // (#3741) `i32.trunc_sat_f64_s(f64.convert_i32_s(x))` === `x` for every
    // i32 `x`: the widening is exact (every int32 is representable in f64) and
    // the saturating truncation of an exact in-range integer is the identity.
    //
    // This matters because #3741 gives provably-int32 locals an i32 Wasm slot
    // and widens on EVERY read, so that no consumer observes the promotion.
    // Without this cancellation the single most common consumer — an array
    // index, `arr[i]` — would pay `convert` + `trunc_sat` where it used to pay
    // just `trunc_sat`, i.e. the promotion would PESSIMIZE indexed loops.
    //
    if (op === "i32.trunc_sat_f64_s") {
      const exactI32 = this.exactI32Widenings.get(rand);
      if (exactI32 !== undefined) return exactI32;
    }
    const result = this.freshValue(resultType);
    this.pushInstr({
      kind: "unary",
      op,
      rand: NAN_BLIND_OPERATORS.has(op) ? this.beforeQuiet(rand) : rand,
      result,
      resultType,
    });
    if (op === "f64.convert_i32_s") this.exactI32Widenings.set(result, rand);
    if (QUIET_OPERATORS.has(op)) this.quietNumbers.add(result);
    return result;
  }

  emitSelect(condition: IrValueId, whenTrue: IrValueId, whenFalse: IrValueId, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "select", condition, whenTrue, whenFalse, result, resultType });
    return result;
  }

  /**
   * (#1392) Emit `unary("ref.is_null", val)` — tests a Wasm reference for
   * null. Result is `i32` (1 if null, 0 otherwise). The architect-spec
   * name `emitRefIsNull` mirrors the existing `emitUnary` /
   * `emitBinary` / `emitSelect` family and surfaces the underlying op
   * at the call site so #1375's optional-chain lowering reads naturally
   * (`cx.builder.emitRefIsNull(recv)`).
   *
   * `val`'s IrType MUST be a `val`-kind wrapping a Wasm reference type
   * (`ref` / `ref_null` / `externref` / `funcref`); the verifier and the
   * Wasm validator together reject other operand shapes.
   */
  emitRefIsNull(val: IrValueId): IrValueId {
    return this.emitUnary("ref.is_null", val, irBool());
  }

  /**
   * (#1392) Emit a value-producing short-circuiting if/else. Both `then`
   * and `else` are pre-collected instruction buffers (typically built
   * via `collectBodyInstrs(...)`); the lowerer emits a Wasm
   * `if (result T) ... else ... end` so only the matching branch
   * executes.
   *
   * `thenValue` / `elseValue` are SSA value IDs DEFINED INSIDE the
   * corresponding arm — the lowerer emits each arm's instruction tree
   * and leaves the carrier value on the Wasm stack at end-of-arm; the
   * post-block `local.set` binds the if-instr's result to whichever
   * carrier ran.
   */
  emitIfElse(
    args: Pick<IrInstrIf, "cond" | "then" | "thenValue" | "else" | "elseValue" | "rare"> & { resultType: IrType },
  ): IrValueId {
    const [then, thenValue] = this.madeInArm(args.then, args.thenValue);
    const [orElse, elseValue] = this.madeInArm(args.else, args.elseValue);
    const result = this.freshValue(args.resultType);
    this.pushInstr({
      kind: "if",
      cond: args.cond,
      then,
      thenValue,
      else: orElse,
      elseValue,
      ...(args.rare && { rare: args.rare }),
      result,
      resultType: args.resultType,
    });
    return result;
  }

  /**
   * (#7106) `cond ? then() : orElse()` as one {@link emitIfElse}: each callback
   * emits its arm into that arm's own buffer (`then` first) and returns the
   * arm's value.
   */
  emitIfElseValue(
    cond: IrValueId,
    then: () => IrValueId,
    orElse: () => IrValueId,
    resultType: IrType,
    rare?: RareArm,
  ): IrValueId {
    let thenValue!: IrValueId;
    const thenBody = this.collectBodyInstrs(() => {
      thenValue = then();
    });
    let elseValue!: IrValueId;
    const elseBody = this.collectBodyInstrs(() => {
      elseValue = orElse();
    });
    return this.emitIfElse({ cond, then: thenBody, thenValue, else: elseBody, elseValue, resultType, rare });
  }

  // --- string ops (#1169a) ------------------------------------------------

  emitStringConst(value: string, message?: true): IrValueId {
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("string", resultType);
    this.pushInstr({ kind: "string.const", value, ...(message && { message }), result, resultType, alloc });
    this.constantTexts.add(result);
    return result;
  }

  /** (#9190) Whether `value` is a text that this function holds, or the box of one. */
  isConstantText(value: IrValueId): boolean {
    return this.constantTexts.has(value);
  }

  emitStringConcat(
    lhs: IrValueId,
    rhs: IrValueId,
    encodingEvidence?: IrStringEncoding,
    concatMode: IrStringConcatMode = "immutable",
  ): IrValueId {
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("string", resultType);
    this.pushInstr({ kind: "string.concat", lhs, rhs, result, resultType, alloc, encodingEvidence, concatMode });
    return result;
  }

  emitStringRepeat(
    value: IrValueId,
    count: IrValueId,
    encodingEvidence: IrStringEncoding,
    countedStringAppendSite?: IrCountedStringAppendSiteId,
    countedStringAppendTripCount?: number,
  ): IrValueId {
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("string", resultType);
    this.pushInstr({
      kind: "string.repeat",
      value,
      count,
      result,
      resultType,
      alloc,
      encodingEvidence,
      ...(countedStringAppendSite === undefined ? {} : { countedStringAppendSite }),
      ...(countedStringAppendTripCount === undefined ? {} : { countedStringAppendTripCount }),
    });
    return result;
  }

  emitStringEq(lhs: IrValueId, rhs: IrValueId, negate: boolean): IrValueId {
    const result = this.freshValue(irBool());
    this.pushInstr({ kind: "string.eq", lhs, rhs, negate, result, resultType: irBool() });
    return result;
  }

  emitStringLen(value: IrValueId, inputEncoding?: IrStringEncoding): IrValueId {
    const resultType: IrType = { kind: "val", val: { kind: "f64" } };
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "string.len", value, result, resultType, inputEncoding });
    return result;
  }

  emitStringCharAt(
    value: IrValueId,
    index: IrValueId,
    inputEncoding: IrStringEncoding,
    encodingEvidence: IrStringEncoding,
  ): IrValueId {
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("string", resultType);
    this.pushInstr({
      kind: "string.char_at",
      value,
      index,
      inputEncoding,
      encodingEvidence,
      result,
      resultType,
      alloc,
    });
    return result;
  }

  emitStringCharCodeAt(value: IrValueId, index: IrValueId, inputEncoding: IrStringEncoding): IrValueId {
    const resultType: IrType = { kind: "val", val: { kind: "f64" } };
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "string.char_code_at", value, index, inputEncoding, result, resultType });
    return result;
  }

  // --- dynamic value ops (#2949 S5.0) -------------------------------------
  //
  // Builder-level emit vocabulary for the `IrType.dynamic` boxed-any carrier:
  // `box` erases a concrete value into the carrier, `unbox` reads a proven
  // partition's payload back out, and `tag.test` classifies the carrier's
  // runtime JS tag. These are the plumbing the S5.1–S5.P dynamic-use-in-body
  // producers consume; the node-level LOWERING already landed in slices 2/3
  // (`lower.ts` box/unbox/tag.test cases → `resolveDynamicLowering` →
  // `IrDynamicLowering`, backed by `$AnyValue` / `__any_box_*` on WasmGC and
  // the `__box_number` / classifier import family on host).
  //
  // S5.0 is byte-inert by construction: these methods only APPEND verifier-
  // clean nodes, and no producer calls them yet (from-ast/select unchanged),
  // so no compiled function's Wasm changes (prove-emit-identity IDENTICAL).

  /**
   * Emit `box{value → toType}` — erase a concrete value into a boxed-any
   * carrier (`toType.kind === "dynamic"`) or a scalar tagged union
   * (`toType.kind === "union"`). Result type is `toType`.
   *
   * The operand must NOT itself be dynamic — a re-box is provably redundant
   * (verifier R1); this is asserted here so a producer bug surfaces at
   * construction time rather than as a malformed double-boxed carrier that
   * only fails later in verify/lower.
   *
   * A `dynamic` `toType` may carry a `tag` refinement (`irDynamic(JS_TAG_IDS.X)`);
   * lowering maps it onto the canonical boxing helper's representation hint
   * (e.g. a Boolean-refined i32 boxes as tag-4, not an unbranded number),
   * so producers that statically know the partition SHOULD refine the box
   * target — see slice-3 note 4 in the #2949 issue file.
   */
  emitBox(value: IrValueId, toType: IrType): IrValueId {
    if (this.typeOf(value).kind === "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitBox operand ${value} is already dynamic — re-boxing a dynamic value is invalid (#2949 R1) (func ${this.id.name})`,
      );
    }
    const result = this.freshValue(toType);
    const alloc = this.allocId("box", toType);
    this.pushInstr({ kind: "box", value, toType, result, resultType: toType, alloc });
    if (this.constantTexts.has(value)) this.constantTexts.add(result);
    this.noteBox(result, value);
    return result;
  }

  private readonly deferred = new Map<IrValueId, () => IrValueId>();

  /**
   * (#9045) A value that `make` emits at each use, so one that only a rare path uses costs nothing elsewhere. `make` has
   * no effect, and depends on nothing but values that are in scope here.
   */
  deferValue(type: IrType, make: () => IrValueId): IrValueId {
    const value = this.freshValue(type);
    this.deferred.set(value, make);
    return value;
  }

  /** `value`, made here where it is a deferred one: what a call and the read of its method share has to be one value. */
  made = (value: IrValueId): IrValueId => this.deferred.get(value)?.() ?? value;

  /** An arm's value is made in the arm. */
  private madeInArm(body: readonly IrInstr[], value: IrValueId): [readonly IrInstr[], IrValueId] {
    let result = value;
    const making = this.collectBodyInstrs(() => {
      result = this.made(value);
    });
    return result === value ? [body, value] : [[...body, ...making], result];
  }

  private readonly boxOperands = new Map<IrValueId, IrValueId>();

  /** (#9045) The value that the dynamic `box` was made of, which is in scope wherever `box` is. */
  boxOperand(box: IrValueId): IrValueId | undefined {
    return this.boxOperands.get(box);
  }

  noteBox(box: IrValueId, operand: IrValueId): void {
    this.boxOperands.set(box, operand);
  }

  private readonly numberContents = new Map<IrValueId, IrValueId>();

  /** (#9115) The f64 of a dynamic value that is a number or, as a hole, undefined. It is in scope wherever that is. */
  numberContent(value: IrValueId): IrValueId | undefined {
    return this.numberContents.get(value);
  }

  noteNumberContent(value: IrValueId, content: IrValueId): void {
    this.numberContents.set(value, content);
  }

  /** Numbers whose NaN, if they are one, is quiet: what arithmetic gives, and constants. */
  private readonly quietNumbers = new Set<IrValueId>();
  private readonly quieted = new Map<IrValueId, IrValueId>();

  /** (#9115) `value`, whose NaN, if it is one, is no marker of `undefined`: those are signaling. */
  emitQuietNumber(value: IrValueId): IrValueId {
    if (this.quietNumbers.has(value)) return value;
    const f64 = irVal({ kind: "f64" });
    const quiet = this.emitBinary("f64.add", value, this.emitConst({ kind: "f64", value: -0 }, f64), f64);
    this.quieted.set(quiet, value);
    return quiet;
  }

  private beforeQuiet = (value: IrValueId): IrValueId => this.quieted.get(value) ?? value;

  /** (#9115) The i32 that the f64 `value` was widened from. */
  wordOf = (value: IrValueId): IrValueId | undefined => this.exactI32Widenings.get(value);

  private returned = (value: IrValueId | null): IrValueId | null => value;

  /** (#9045) Every later return gives what `convert` makes of its value: the function's result, or null for none. */
  convertReturns(convert: (value: IrValueId | null) => IrValueId | null): void {
    this.returned = convert;
  }

  /**
   * Emit `unbox{value, tagId}` — read the proven partition's payload off a
   * boxed-any carrier. The caller MUST have proved the tag already (via an
   * earlier `emitTagTest`, or a static refinement); lowering emits a payload
   * read without a runtime re-check.
   *
   * `tagId` must be payload-bearing: a SINGLETON partition has no payload
   * (`carrierKindOf === null`, verifier R2 — ECMAScript's Null/Undefined) and
   * its identity is observed via `emitTagTest` alone, so unboxing one is
   * rejected here.
   *
   * Result type is the partition's payload ValType per the DOMAIN's
   * `carrierKindOf`: `i32`, `f64`, or a ref-shaped carrier. The exact ref
   * ValType is a resolver/consumer decision at lowering (host: the externref
   * carrier is the value; WasmGC: String rides `externval`, Object/Function
   * ride `refval` — see slice-3 hazard (b)); the plumbing declares the
   * ref-shaped result as `externref` and the S5.4 member-read producer refines
   * it where a native ref is needed.
   *
   * #3954 phase 3 (W5) — takes a neutral `TagId` and asks `this.tagDomain`,
   * rather than taking `JsTag` and computing the ValType from the JS domain
   * reached as a global. A JS producer passes `JS_TAG_IDS.X`.
   */
  emitUnbox(value: IrValueId, tagId: TagId): IrValueId {
    const domain = this.tagDomain;
    const payload = domain.carrierKindOf(tagId);
    if (payload === null) {
      throw new Error(
        `IrFunctionBuilder: emitUnbox with payload-less partition ${domain.nameOf(tagId)} is invalid — use emitTagTest (#2949 R2) (func ${this.id.name})`,
      );
    }
    const payloadVal: ValType =
      payload === "i32" ? { kind: "i32" } : payload === "f64" ? { kind: "f64" } : { kind: "externref" };
    const resultType = irVal(payloadVal);
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "unbox", value, tagId, result, resultType });
    return result;
  }

  /**
   * Emit `tag.test{value, tagId}` — does the carrier's runtime tag match the
   * partition? Result is `i32` (1 if it matches, else 0).
   *
   * `tagId` may be ANY partition, including a payload-less singleton (testing
   * for them is the point — verifier R3). Under the JS domain the V2
   * numeric-class invariant applies: the two number partitions are ONE class,
   * so `tag.test` against either `NumberI32` or `NumberF64` lowers to the same
   * numeric-class test in both backends (slice-3 note 3 in the #2949 issue).
   */
  emitTagTest(value: IrValueId, tagId: TagId): IrValueId {
    const result = this.freshValue(irBool());
    this.pushInstr({ kind: "tag.test", value, tagId, result, resultType: irBool() });
    return result;
  }

  /**
   * Emit `dyn.truthy{value}` — `ToBoolean(value)` (§7.1.2) on a boxed-any
   * carrier. Result is `i32` (1 = truthy, 0 = falsy), usable directly as an
   * `if` / loop / ternary `condValue` (#2949 S5.1).
   *
   * The operand MUST be `dynamic` — this is the general JS-truthiness op, not
   * a Boolean-partition read. Feeding a concrete scalar here is a producer
   * bug (a concrete value already lowers ToBoolean inline via the existing
   * `coerceLoopCondToBool` arms), so it is rejected at construction time
   * rather than silently mis-lowering the carrier. Lowering routes through
   * `IrDynamicLowering.emitToBoolean` → `coercion-engine.emitToBoolean`
   * (`__any_unbox_bool` gc / `__is_truthy` host) — one ToBoolean engine (D4).
   */
  /**
   * Emit `dyn.undefined` — the JS `undefined` value on the boxed-any carrier
   * (#7104). Result is `dynamic` refined to the Undefined partition; lowering
   * routes to the lane's canonical `undefined` representation via
   * `IrDynamicLowering.emitUndefined`.
   */
  emitDynUndefined(tag?: TagId): IrValueId {
    const resultType = irDynamic(tag);
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.undefined", result, resultType });
    return result;
  }

  /**
   * Emit `dyn.typeof{value}` — JS `typeof` over every partition of the
   * boxed-any carrier (#7104); result is `string`. Routes to the lane's
   * runtime `__typeof` via `IrDynamicLowering.emitTypeof`.
   */
  emitDynTypeof(value: IrValueId): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynTypeof operand ${value} is not dynamic — static typeof folds inline (#7104) (func ${this.id.name})`,
      );
    }
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.typeof", value, result, resultType });
    return result;
  }

  /**
   * Emit `dyn.to_string{value}` — JS `ToString` over every partition of the
   * boxed-any carrier (#7106 S1); result is `string`. Routes to the lane's
   * runtime `__extern_toString` via `IrDynamicLowering.emitToString`.
   */
  emitDynToString(value: IrValueId): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynToString operand ${value} is not dynamic — static ToString folds inline (#7106) (func ${this.id.name})`,
      );
    }
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.to_string", value, result, resultType });
    return result;
  }

  /**
   * Emit `dyn.json_stringify{value}` — one-argument `JSON.stringify` over the
   * boxed-any carrier (#7106 S1b); the result is `string`, or (#8632) dynamic
   * on the Prepared path.
   */
  emitDynJsonStringify(value: IrValueId, resultType: IrType): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynJsonStringify operand ${value} is not dynamic (#7106 S1b) (func ${this.id.name})`,
      );
    }
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.json_stringify", value, result, resultType });
    return result;
  }

  /**
   * Emit `dyn.object_tag{value}` — `Object.prototype.toString.call(value)` over
   * the boxed-any carrier (#7106 S1c); result is `string`.
   */
  emitDynObjectTag(value: IrValueId): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynObjectTag operand ${value} is not dynamic (#7106 S1c) (func ${this.id.name})`,
      );
    }
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.object_tag", value, result, resultType });
    return result;
  }

  /** #7106 S1g — Object.prototype.hasOwnProperty / propertyIsEnumerable over the carrier; result bool. */
  emitDynOwnProperty(receiver: IrValueId, key: IrValueId, test: OwnPropertyTest): IrValueId {
    for (const [label, operand] of [
      ["receiver", receiver],
      ["key", key],
    ] as const) {
      if (this.typeOf(operand).kind !== "dynamic") {
        throw new Error(
          `IrFunctionBuilder: emitDynOwnProperty ${label} ${operand} is not dynamic (#7106 S1g) (func ${this.id.name})`,
        );
      }
    }
    const resultType: IrType = irBool();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.own_property", receiver, key, test, result, resultType });
    return result;
  }

  /** #7106 S1i — publish a direct call site's actual argument count to the callee's prologue. */
  emitDynPublishArgc(count: number): void {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(
        `IrFunctionBuilder: emitDynPublishArgc count must be a non-negative integer, got ${count} (#7106 S1i) (func ${this.id.name})`,
      );
    }
    this.pushInstr({ kind: "dyn.publish_argc", count, result: null, resultType: null });
  }

  /** #7106 S1e — the invocation's `arguments.length` (actual argument count); result f64. */
  emitDynArgumentsLength(formals: number): IrValueId {
    if (!Number.isInteger(formals) || formals < 0) {
      throw new Error(
        `IrFunctionBuilder: emitDynArgumentsLength formals must be a non-negative integer, got ${formals} (#7106 S1e) (func ${this.id.name})`,
      );
    }
    this.requireEntryFrame("arguments.length");
    const resultType: IrType = irVal({ kind: "f64" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.arguments_length", formals, result, resultType });
    return result;
  }

  /** #7106 S3c — the ordinary function invocation's `this` binding; result dynamic. */
  emitDynCurrentThis(strict: boolean): IrValueId {
    this.requireEntryFrame("this");
    const resultType = irDynamic();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.current_this", strict, result, resultType });
    return result;
  }

  /** #7106 — the realm's global object (`globalThis`); result dynamic. */
  emitDynGlobalObject(): IrValueId {
    const resultType = irDynamic();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.global_object", result, resultType });
    return result;
  }

  /** #7106 S3c — `value instanceof F` for a known top-level function constructor; result i32. */
  emitDynInstanceOfFunction(value: IrValueId, target: IrFuncRef): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynInstanceOfFunction operand ${value} is not dynamic (#7106 S3c) (func ${this.id.name})`,
      );
    }
    if (target.binding.kind !== "unit") {
      throw new Error(
        `IrFunctionBuilder: emitDynInstanceOfFunction target ${target.name} is not a source unit (#7106 S3c) (func ${this.id.name})`,
      );
    }
    const result = this.freshValue(irBool());
    this.pushInstr({ kind: "dyn.instanceof_fn", value, target, result, resultType: irBool() });
    return result;
  }

  /** #7106 — the generic `value instanceof target` over two dynamic carriers; result boolean i32. */
  emitDynInstanceOf(value: IrValueId, target: IrValueId): IrValueId {
    for (const operand of [value, target]) {
      if (this.typeOf(operand).kind !== "dynamic") {
        throw new Error(
          `IrFunctionBuilder: emitDynInstanceOf operand ${operand} is not dynamic (#7106) (func ${this.id.name})`,
        );
      }
    }
    const resultType: IrType = irBool();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.instanceof", value, target, result, resultType });
    return result;
  }

  /** #7106 S1c — checked native-string carrier recovery from a dynamic value; result string. */
  emitDynStringCarrier(value: IrValueId): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynStringCarrier operand ${value} is not dynamic (#7106 S1c) (func ${this.id.name})`,
      );
    }
    const resultType: IrType = { kind: "string" };
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.string_carrier", value, result, resultType });
    return result;
  }

  /** #7106 S3a — `new callee(...args)` over dynamic carriers; result dynamic. */
  emitDynConstruct(callee: IrValueId, args: readonly IrValueId[]): IrValueId {
    for (const [label, v] of [["callee", callee] as const, ...args.map((a, i) => [`arg${i}`, a] as const)]) {
      if (this.typeOf(v).kind !== "dynamic") {
        throw new Error(
          `IrFunctionBuilder: emitDynConstruct ${label} operand ${v} is not dynamic (#7106 S3a) (func ${this.id.name})`,
        );
      }
    }
    const resultType = irDynamic();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.construct", callee, args: [...args], result, resultType });
    return result;
  }

  emitDynTruthy(value: IrValueId): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynTruthy operand ${value} is not dynamic — general truthiness applies only to the boxed-any carrier (#2949 S5.1) (func ${this.id.name})`,
      );
    }
    const result = this.freshValue(irBool());
    this.pushInstr({ kind: "dyn.truthy", value, result, resultType: irBool() });
    return result;
  }

  /**
   * Emit `dyn.to_number{value}` — `ToNumber(value)` (§7.1.4) on a boxed-any
   * carrier. Result is `f64`, feeding the existing `f64.lt`/`gt`/`le`/`ge`
   * numeric-abstract relational compare path (#2949 S5.3).
   *
   * The operand MUST be `dynamic` — this is the carrier ToNumber, not a
   * concrete-scalar conversion (a concrete numeric operand converts to f64
   * inline). Feeding a concrete value here is a producer bug, rejected at
   * construction time rather than mis-lowering the carrier. Lowering routes
   * through `IrDynamicLowering.emitToNumber` — `__any_to_f64` (gc, the SAME
   * boxed-any→f64 helper legacy's `__any_lt` family uses) / `__unbox_number`
   * (host, `Number(v)`) — one ToNumber engine (D4). SCOPE: numeric-abstract
   * only; string×string lexicographic relational is DEFERRED (see the
   * `IrInstrDynToNumber` node doc).
   */
  emitDynToNumber(value: IrValueId): IrValueId {
    if (this.typeOf(value).kind !== "dynamic") {
      throw new Error(
        `IrFunctionBuilder: emitDynToNumber operand ${value} is not dynamic — carrier ToNumber applies only to the boxed-any carrier (#2949 S5.3) (func ${this.id.name})`,
      );
    }
    const content = this.numberContent(value);
    if (content !== undefined) return this.emitQuietNumber(content);
    const resultType = irVal({ kind: "f64" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.to_number", value, result, resultType });
    return result;
  }

  /**
   * Emit `dyn.eq{lhs, rhs, loose, negate}` — strict/loose equality between two
   * boxed-any carriers, result the boolean-branded `i32` (#2949 S5.2; branded since #7354 W).
   *
   * BOTH operands MUST be `dynamic`. The producer boxes any concrete operand
   * into the carrier first (`emitBox(v, irDynamic(...))`), leaving the dyn side
   * as-is, so both operands are carriers by the time they reach here — exactly
   * the `(ref null $AnyValue, ref null $AnyValue)` shape the canonical
   * `__any_strict_eq` / `__any_eq` helpers take. A concrete operand slipping
   * through is a producer bug (a concrete `===` has an inline scalar compare),
   * rejected at construction rather than mis-lowered through the carrier.
   *
   * @param opts.loose  `true` = `==`/`!=` (`__any_eq`); `false` = `===`/`!==`
   *                    (`__any_strict_eq`).
   * @param opts.negate `true` = `!==`/`!=` — append `i32.eqz` at lowering.
   */
  emitDynEq(lhs: IrValueId, rhs: IrValueId, opts: { loose: boolean; negate: boolean }): IrValueId {
    for (const [label, v] of [
      ["lhs", lhs],
      ["rhs", rhs],
    ] as const) {
      if (this.typeOf(v).kind !== "dynamic") {
        throw new Error(
          `IrFunctionBuilder: emitDynEq ${label} operand ${v} is not dynamic — carrier equality applies only to boxed-any operands; box concrete operands first (#2949 S5.2) (func ${this.id.name})`,
        );
      }
    }
    const resultType: IrType = irBool();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.eq", lhs, rhs, loose: opts.loose, negate: opts.negate, result, resultType });
    return result;
  }

  /**
   * Emit `dyn.member_get{recv, key}` — a dynamic member read `recv[key]` /
   * `recv.name` on a boxed-any receiver, result `dynamic` (#3053 U1 / #2949
   * S5.4).
   *
   * BOTH operands MUST be `dynamic` carriers. The receiver is already the
   * carrier (an `any`-typed value); the key is a boxed property name (string)
   * or boxed index — the producer boxes them first, so this node always sees
   * the `(carrier, carrier) -> carrier` shape the unified reader primitive
   * `__dyn_member_get(recv, key)` (#3053 U0) takes and returns. A concrete
   * operand slipping through is a producer bug (the receiver would need a box,
   * the key its own `ToPropertyKey`), rejected here at construction rather than
   * mis-lowered through the carrier ABI.
   *
   * Lowering routes through `IrDynamicLowering.emitMemberGet` — a bare
   * `[call __dyn_member_get]` that flips `ctx.usesDynMemberGet`. The result
   * carrier is identity-preserving + tag-honest (the helper closes the
   * externref↔carrier round-trip in its OWN frame, U0), so the read composes:
   * `recv.a.z` is two chained `dyn.member_get`s with no `__any_to_extern`
   * tag-6 breaker in between.
   */
  emitDynMemberGet(recv: IrValueId, key: IrValueId): IrValueId {
    for (const [label, v] of [
      ["recv", recv],
      ["key", key],
    ] as const) {
      if (this.typeOf(v).kind !== "dynamic") {
        throw new Error(
          `IrFunctionBuilder: emitDynMemberGet ${label} operand ${v} is not dynamic — the dynamic member read applies only to boxed-any carriers; box the receiver/key first (#3053 U1 / #2949 S5.4) (func ${this.id.name})`,
        );
      }
    }
    const resultType = irDynamic();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "dyn.member_get", recv, key, result, resultType });
    return result;
  }

  /** Only a direct carrier read preserves a missing key as undefined, unlike a boxed typed load. */
  isLastDynamicMemberRead(value: IrValueId): boolean {
    const last = (this.bodyBuffer ?? this.current?.instrs)?.at(-1);
    return last?.kind === "dyn.member_get" && last.result === value;
  }

  /**
   * Emit the void, strict statement-position write dual of
   * {@link emitDynMemberGet}. Receiver, key, and value must already use the
   * canonical dynamic carrier; conversion is explicit at the AST producer.
   */
  emitDynMemberSet(recv: IrValueId, key: IrValueId, value: IrValueId, sloppy = false): void {
    for (const [label, v] of [
      ["recv", recv],
      ["key", key],
      ["value", value],
    ] as const) {
      if (this.typeOf(v).kind !== "dynamic") {
        throw new Error(
          `IrFunctionBuilder: emitDynMemberSet ${label} operand ${v} is not dynamic — the dynamic member write accepts only boxed-any carriers (#3795) (func ${this.id.name})`,
        );
      }
    }
    this.pushInstr({
      kind: "dyn.member_set",
      recv,
      key,
      value,
      ...(sloppy ? { sloppy: true as const } : {}),
      result: null,
      resultType: null,
    });
  }

  // --- object ops (#1169b) ------------------------------------------------

  /**
   * Emit `object.new` to materialize an object literal. The caller is
   * responsible for canonicalizing `shape.fields` (sorted ascending by
   * name) and for ensuring `values[i]` matches `shape.fields[i].type`.
   * The arity check is enforced here so a stray slice-2 selector miss
   * surfaces immediately instead of as a malformed Wasm struct.new.
   */
  emitObjectNew(shape: IrObjectShape, values: readonly IrValueId[]): IrValueId {
    if (values.length !== shape.fields.length) {
      throw new Error(
        `IrFunctionBuilder: object.new value count ${values.length} != shape field count ${shape.fields.length} (func ${this.id.name})`,
      );
    }
    const resultType: IrType = { kind: "object", shape };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("object", resultType);
    this.pushInstr({
      kind: "object.new",
      shape,
      values: [...values],
      result,
      resultType,
      alloc,
    });
    return result;
  }

  /**
   * Emit `object.get` to read a named field. Caller passes the field's
   * declared IrType so the SSA def's static type matches the shape's
   * field type without a second lookup at lowering time.
   */
  emitObjectGet(value: IrValueId, name: string, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    this.pushInstr({
      kind: "object.get",
      value,
      name,
      result,
      resultType,
    });
    return result;
  }

  /** (#9568) Nothing reaches the object `value` any more when the function ends. */
  emitObjectTemporary(value: IrValueId): void {
    this.pushInstr({ kind: "object.temporary", value, result: null, resultType: null });
  }

  /**
   * Emit `object.set` to write a named field. Void result.
   */
  emitObjectSet(value: IrValueId, name: string, newValue: IrValueId): void {
    this.pushInstr({
      kind: "object.set",
      value,
      name,
      newValue,
      result: null,
      resultType: null,
    });
  }

  // --- function-style constructor ops (#3521) ---------------------------

  /**
   * Emit a nominal function-style constructor instance. The flattened
   * capture ABI is the legacy values-then-TDZ-flags segment; user arguments
   * remain a separate list so a resolver cannot accidentally reorder them.
   */
  emitFnctorNew(
    shape: IrFnctorShape,
    captureArgs: readonly IrValueId[],
    args: readonly IrValueId[],
    constructorIdentity: IrValueId | null,
  ): IrValueId {
    const shapeError = validateIrFnctorShape(shape);
    if (shapeError) throw new Error(`IrFunctionBuilder: invalid fnctor shape: ${shapeError}`);
    const captureArity = shape.captures.reduce((count, capture) => count + (capture.hasTdzFlag ? 2 : 1), 0);
    if (captureArgs.length !== captureArity) {
      throw new Error(
        `IrFunctionBuilder: fnctor.new capture count ${captureArgs.length} != ABI count ${captureArity} (func ${this.id.name})`,
      );
    }
    if (args.length !== shape.userParamTypes.length) {
      throw new Error(
        `IrFunctionBuilder: fnctor.new arg count ${args.length} != constructor arity ${shape.userParamTypes.length} (func ${this.id.name})`,
      );
    }
    if (shape.hiddenIdentity !== (constructorIdentity !== null)) {
      throw new Error(
        `IrFunctionBuilder: fnctor.new hidden identity ${shape.hiddenIdentity ? "must be present" : "must be absent"} (func ${this.id.name})`,
      );
    }
    const resultType = irFnctor(shape);
    const result = this.freshValue(resultType);
    const alloc = this.allocId("object", resultType);
    this.pushInstr({
      kind: "fnctor.new",
      shape,
      captureArgs: [...captureArgs],
      args: [...args],
      constructorIdentity,
      result,
      resultType,
      alloc,
    });
    return result;
  }

  /** Emit a named field read from a nominal function-style constructor. */
  emitFnctorGet(value: IrValueId, shape: IrFnctorShape, fieldName: string): IrValueId {
    const shapeError = validateIrFnctorShape(shape);
    if (shapeError) throw new Error(`IrFunctionBuilder: invalid fnctor shape: ${shapeError}`);
    const field = shape.fields.find((candidate) => candidate.name === fieldName);
    if (!field) throw new Error(`IrFunctionBuilder: unknown fnctor field '${fieldName}' (func ${this.id.name})`);
    const receiverType = this.typeOf(value);
    if (receiverType.kind !== "fnctor" || !irFnctorShapeEquals(receiverType.shape, shape)) {
      throw new Error(`IrFunctionBuilder: fnctor.get receiver shape mismatch (func ${this.id.name})`);
    }
    const result = this.freshValue(field.type);
    this.pushInstr({ kind: "fnctor.get", shape, value, fieldName, result, resultType: field.type });
    return result;
  }

  // --- closure / ref-cell ops (#1169c) -----------------------------------

  /**
   * Materialize a closure value. Caller is responsible for ensuring
   * `captureFieldTypes[i]` matches the IR type of the SSA value at
   * `captures[i]`. The arity check below catches mistakes early.
   */
  emitClosureNew(
    liftedFunc: IrFuncRef,
    signature: IrClosureSignature,
    captureFieldTypes: readonly IrType[],
    captures: readonly IrValueId[],
    options: Pick<NonNullable<IrFunction["closureSubtype"]>, "hostOneShot" | "domCallbackAuthority"> & {
      readonly prototypeMethod?: string;
    } = {},
  ): IrValueId {
    if (captureFieldTypes.length !== captures.length) {
      throw new Error(
        `IrFunctionBuilder: closure.new captureFieldTypes count ${captureFieldTypes.length} != captures count ${captures.length} (func ${this.id.name})`,
      );
    }
    const resultType: IrType = { kind: "closure", signature };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("closure", resultType);
    this.pushInstr({
      kind: "closure.new",
      liftedFunc,
      signature,
      captureFieldTypes: [...captureFieldTypes],
      captures: [...captures],
      ...(options.prototypeMethod && { prototypeMethod: options.prototypeMethod }),
      ...(options.hostOneShot ? { hostOneShot: true } : {}),
      ...(options.domCallbackAuthority ? { domCallbackAuthority: options.domCallbackAuthority } : {}),
      result,
      resultType,
      alloc,
    });
    return result;
  }

  /**
   * Read a capture field from the implicit `__self` closure struct.
   * Caller passes the field's IrType so the SSA def's static type is
   * stable without a second resolver lookup at lowering time.
   */
  emitClosureCap(self: IrValueId, index: number, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    this.pushInstr({
      kind: "closure.cap",
      self,
      index,
      result,
      resultType,
    });
    return result;
  }

  /**
   * Invoke a closure value. Caller passes `resultType` (= signature.returnType)
   * for the SSA def, or null for a void call in statement position.
   */
  emitClosureCall(callee: IrValueId, args: readonly IrValueId[], resultType: IrType | null): IrValueId | null {
    this.calledSource = true;
    const result = this.freshResult(resultType);
    this.pushInstr({
      kind: "closure.call",
      callee,
      args: [...args],
      result,
      resultType,
    });
    return result;
  }

  /**
   * Wrap a value in a fresh ref cell. The SSA def's type is
   * `{ kind: "boxed", inner }`. #1926 — the `boxed` IrType carries an IrType
   * `inner` (a scalar, or (#7354 L0c) the dynamic carrier on the Prepared
   * lane); the resolver lowers it to the cell's ValType.
   */
  emitRefCellNew(value: IrValueId, inner: IrType): IrValueId {
    const resultType: IrType = { kind: "boxed", inner };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("refcell", resultType);
    this.pushInstr({
      kind: "refcell.new",
      value,
      result,
      resultType,
      alloc,
    });
    return result;
  }

  /**
   * (#8348) The value of `type` whose `externref` view is `view`, a parameter of a body whose native frame holds the
   * view: the frame producer derives the value again in every helper that reads it (`async-linear-prepare.ts`).
   */
  emitFrameHeld(view: IrValueId, type: IrType): IrValueId {
    const result = this.freshValue(type);
    this.pushInstr({ kind: "coerce.from_externref", value: view, result, resultType: type });
    return result;
  }

  /**
   * Read the inner value out of a ref cell. The SSA def's type is the cell's
   * `inner` IrType. #1926 — `inner` is now the `boxed` IrType's `inner`
   * field (an IrType), passed straight through as the result type. Callers
   * pass the same `inner` they used for the matching `boxed` cell (for V1
   * primitive cells this is `irVal(scalar)`, so the result type is
   * `{ kind: "val", val: scalar }` exactly as before).
   */
  emitRefCellGet(cell: IrValueId, inner: IrType): IrValueId {
    const resultType: IrType = inner;
    const result = this.freshValue(resultType);
    this.pushInstr({
      kind: "refcell.get",
      cell,
      result,
      resultType,
    });
    return result;
  }

  /**
   * Write a new value through the ref cell. Void result.
   */
  emitRefCellSet(cell: IrValueId, value: IrValueId): void {
    this.pushInstr({
      kind: "refcell.set",
      cell,
      value,
      result: null,
      resultType: null,
    });
  }

  /**
   * Phase 1 escape hatch — emit raw backend ops with a stated stack delta.
   * Verifier requires stackDelta to match the effective push count.
   */
  emitRawWasm(ops: readonly Instr[], stackDelta: number): void {
    this.pushInstr({ kind: "raw.wasm", ops: [...ops], stackDelta, result: null, resultType: null });
  }

  // --- class ops (#1169d) -------------------------------------------------

  /**
   * Emit `class.new` through the class-owned AST-free `<className>_new`
   * wrapper. Caller is responsible for ensuring
   * `args[i]` matches `shape.constructorParams[i]`. The arity check below
   * catches mistakes early.
   */
  emitClassNew(shape: IrClassShape, args: readonly IrValueId[], isTemporary = false): IrValueId {
    if (args.length !== shape.constructorParams.length) {
      throw new Error(
        `IrFunctionBuilder: class.new arg count ${args.length} != constructor arity ${shape.constructorParams.length} (func ${this.id.name}, class ${shape.className})`,
      );
    }
    const resultType: IrType = { kind: "class", shape };
    const result = this.freshValue(resultType);
    // The ctor body allocates internally (black-box per #1586 non-goals); the
    // site is the constructing call, kind "object".
    const alloc = this.allocId("object", resultType);
    this.pushInstr({
      kind: "class.new",
      shape,
      ...(isTemporary && { isTemporary }),
      ...(shape.constructorTarget ? { target: shape.constructorTarget } : {}),
      args: [...args],
      result,
      resultType,
      alloc,
    });
    return result;
  }

  /**
   * Emit `class.get` to read a named field on a class instance. Caller
   * passes the field's IrType (looked up against the receiver's shape) so
   * the SSA def's static type matches without a second resolver lookup.
   */
  emitClassGet(value: IrValueId, fieldName: string, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    this.pushInstr({
      kind: "class.get",
      value,
      fieldName,
      result,
      resultType,
    });
    return result;
  }

  /**
   * Emit `class.set` to write a named field on a class instance. Void
   * result. The receiver's shape must contain `fieldName`; arity / type
   * checks happen at the AST→IR layer.
   */
  emitClassSet(value: IrValueId, fieldName: string, newValue: IrValueId): void {
    this.pushInstr({
      kind: "class.set",
      value,
      fieldName,
      newValue,
      result: null,
      resultType: null,
    });
  }

  /** Invoke an instance member while keeping semantic kind separate from its
   * compatibility spelling. A void method/setter returns `null`.
   */
  emitClassCall(
    receiver: IrValueId,
    methodName: string,
    memberKind: Exclude<IrClassMemberKind, "static">,
    args: readonly IrValueId[],
    resultType: IrType | null,
    target?: IrFuncRef,
  ): IrValueId | null {
    const result = this.freshResult(resultType);
    this.pushInstr({
      kind: "class.call",
      receiver,
      memberKind,
      methodName,
      ...(target ? { target } : {}),
      args: [...args],
      result,
      resultType,
    });
    return result;
  }

  /**
   * #3000-E: emit `class.super_init` for a derived ctor's `super(args)`. Runs
   * the PARENT's `<parent>_init` on the already-allocated `self`. Statement-only
   * (no SSA result) — the parent init's `(ref $struct)` return is dropped by the
   * lowering. `self` is the subclass instance (a WasmGC subtype of the parent).
   */
  emitClassSuperInit(parentShape: IrClassShape, self: IrValueId, args: readonly IrValueId[]): void {
    this.pushInstr({
      kind: "class.super_init",
      parentShape,
      ...(parentShape.constructorInitTarget ? { target: parentShape.constructorInitTarget } : {}),
      self,
      args: [...args],
      result: null,
      resultType: null,
    });
  }

  /**
   * #3000-E: emit `class.super_call` for `super.method(args)`. Static-dispatches
   * to the PARENT's `<parent>_<method>` slot with the subclass receiver.
   * `resultType` is the parent method descriptor's `returnType` (`null` for void);
   * returns `null` for void methods (callers in expression position reject null).
   *
   * (#3522 W1-C) `memberKind` names the parent slot: omitted (or `"method"`)
   * keeps `<parent>_<methodName>`; `"getter"` / `"setter"` select the accessor
   * slots that back `super.<accessor>` reads and writes.
   */
  emitClassSuperCall(
    parentShape: IrClassShape,
    receiver: IrValueId,
    methodName: string,
    args: readonly IrValueId[],
    resultType: IrType | null,
    target?: IrFuncRef,
    memberKind?: Exclude<IrClassMemberKind, "static">,
  ): IrValueId | null {
    const result = this.freshResult(resultType);
    this.pushInstr({
      kind: "class.super_call",
      parentShape,
      receiver,
      methodName,
      ...(memberKind ? { memberKind } : {}),
      ...(target ? { target } : {}),
      args: [...args],
      result,
      resultType,
    });
    return result;
  }

  /**
   * (#3144) Emit `class.instanceof` — `value instanceof <targetShape.className>`.
   * `value` must be an `IrType.class` SSA def (non-null class carrier).
   */
  emitClassInstanceOf(value: IrValueId, targetShape: IrClassShape): IrValueId {
    const resultType = irBool();
    const result = this.freshValue(resultType);
    this.pushInstr({
      kind: "class.instanceof",
      value,
      targetShape,
      result,
      resultType,
    });
    return result;
  }

  /**
   * (#3144) Emit `class.static_call` for `C.m(args)` on a local user class.
   * No receiver (legacy statics take no `self` param). `resultType` is the
   * static descriptor's `returnType` (`null` for void → returns `null`).
   */
  emitClassStaticCall(
    shape: IrClassShape,
    methodName: string,
    args: readonly IrValueId[],
    resultType: IrType | null,
    target?: IrFuncRef,
  ): IrValueId | null {
    const result = this.freshResult(resultType);
    this.pushInstr({
      kind: "class.static_call",
      shape,
      methodName,
      ...(target ? { target } : {}),
      args: [...args],
      result,
      resultType,
    });
    return result;
  }

  // --- extern class ops (#1169i — slice 10) -------------------------------

  /**
   * Slice 10 (#1169i) — emit `extern.new` for `new ExternClass(args)`.
   * Result type is `{ kind: "extern", className }` — opaque externref
   * carrying the class identity statically.
   */
  emitExternNew(className: string, args: readonly IrValueId[], importPrefix = className): IrValueId {
    const resultType: IrType = { kind: "extern", className };
    const result = this.freshValue(resultType);
    const alloc = this.allocId("extern", resultType);
    this.pushInstr({
      kind: "extern.new",
      className,
      importPrefix,
      args: [...args],
      result,
      resultType,
      alloc,
    });
    return result;
  }

  /**
   * Slice 10 (#1169i) — emit `extern.call` for `<recv>.<method>(args)` on
   * an extern-class receiver. `resultType` is the method's registered
   * result IrType (or `null` for void). Returns `null` for void methods.
   */
  emitExternCall(
    className: string,
    method: string,
    receiver: IrValueId,
    args: readonly IrValueId[],
    resultType: IrType | null,
  ): IrValueId | null {
    const result = this.freshResult(resultType);
    // #1588 Phase 2: string-returning extern call (e.g. TextDecoder.decode) is
    // a string allocation site — inert id for the encoding analysis.
    const alloc = resultType?.kind === "string" ? this.allocId("string", resultType) : undefined;
    this.pushInstr({
      kind: "extern.call",
      className,
      method,
      receiver,
      args: [...args],
      result,
      resultType,
      alloc,
    });
    return result;
  }

  /**
   * Slice 10 (#1169i) — emit `extern.prop` for a property read on an
   * extern-class receiver.
   */
  emitExternProp(className: string, property: string, receiver: IrValueId, resultType: IrType): IrValueId {
    const result = this.freshValue(resultType);
    this.pushInstr({
      kind: "extern.prop",
      className,
      property,
      receiver,
      result,
      resultType,
    });
    return result;
  }

  /**
   * Slice 10 (#1169i) — emit `extern.propSet` for a property write on an
   * extern-class receiver. Void result.
   */
  emitExternPropSet(className: string, property: string, receiver: IrValueId, value: IrValueId): void {
    this.pushInstr({
      kind: "extern.propSet",
      className,
      property,
      receiver,
      value,
      result: null,
      resultType: null,
    });
  }

  /** The source plan supplies the realm carrier type for a native literal. */
  emitRegExpLiteral(
    literal: Pick<IrInstrRegExpLiteral, "pattern" | "flags" | "shared">,
    resultType: IrType = { kind: "extern", className: "RegExp" },
  ): IrValueId {
    const result = this.freshValue(resultType);
    const alloc = this.allocId("extern", resultType);
    this.pushInstr({ kind: "extern.regex", ...literal, result, resultType, alloc });
    return result;
  }

  // --- finalize -----------------------------------------------------------

  typeOf(value: IrValueId): IrType {
    const t = this.valueTypes.get(value);
    if (t === undefined) {
      throw new Error(`IrFunctionBuilder: unknown value ${value} in func ${this.id.name}`);
    }
    return t;
  }

  finish(closureSubtype?: NonNullable<IrFunction["closureSubtype"]>): IrFunction {
    if (this.current !== null) {
      throw new Error(`IrFunctionBuilder: finish() while block ${this.current.id} still open (func ${this.id.name})`);
    }
    if (this.reserved.size > 0) {
      const ids = [...this.reserved].map((b) => b as number).join(",");
      throw new Error(`IrFunctionBuilder: reserved block(s) [${ids}] never opened (func ${this.id.name})`);
    }
    if (this.finished.length === 0) {
      throw new Error(`IrFunctionBuilder: function ${this.id.name} has no blocks`);
    }
    // Blocks may have been pushed out-of-order (a forward-referenced block is
    // opened after blocks allocated during its predecessor's lowering). The
    // verifier and the lowerer both expect `blocks[i].id === i`.
    const sorted = [...this.finished].sort((a, b) => (a.id as number) - (b.id as number));
    return {
      ...this.id,
      params: this.params,
      resultTypes: [...this.resultTypes],
      blocks: sorted,
      exported: this.exported,
      valueCount: this.allocator.count,
      ...(closureSubtype ? { closureSubtype } : {}),
      ...(this.slotDefs.length > 0 ? { slots: [...this.slotDefs] } : {}),
      ...(this.funcKind !== "regular" ? { funcKind: this.funcKind } : {}),
      ...(this.properTail ? { properTail: true as const } : {}),
    };
  }

  // --- generator / async (slice 7a — #1169f) ------------------------------

  /**
   * Slice 7a (#1169f): set the function kind. Must be called before any
   * `gen.push` / `gen.epilogue` is emitted. Idempotent — subsequent calls
   * with the same value are no-ops; calls with a different value throw.
   */
  setFuncKind(kind: "regular" | "generator" | "async"): void {
    if (kind !== "regular" && this.funcKind !== "regular" && this.funcKind !== kind) {
      throw new Error(`IrFunctionBuilder: setFuncKind conflict in ${this.id.name} (was ${this.funcKind}, now ${kind})`);
    }
    this.funcKind = kind;
  }

  /** (#8731) The function is strict code with a call in tail position (`hasTailCall`). */
  setProperTail(): void {
    this.properTail = true;
  }

  /**
   * (#8731) The call frame's shared state (`this`, the argument count, the extra arguments, new.target) is this call's
   * at entry only: a source function called without the dispatcher can tail call through it, which leaves its callee's
   * state. So a read stands before every such call, and in no buffer, which a loop could run again.
   */
  private requireEntryFrame(what: string): void {
    // invariant (producer-promise): each entry binds its frame's values first (`enterClosure`, `takeEntry`).
    if (this.calledSource || this.bodyBuffer !== null)
      throw new IrInvariantError(
        "selection-preparation-mismatch",
        "build",
        `IrFunctionBuilder: ${what} is read after the function's entry (func ${this.id.name})`,
      );
  }

  /**
   * (#1373b C-1) The IrType recorded for an SSA value, or `undefined` for an
   * unknown id. Used by from-ast's `await` lowering to decide passthrough
   * (non-externref operand — already the raw value under the sync model) vs
   * emitting an `await` instr (externref operand — per-lane unwrap/identity
   * decided in lower.ts).
   */
  valueType(value: IrValueId): IrType | undefined {
    return this.valueTypes.get(value);
  }

  /**
   * (#1373b C-1) Emit an `await` instr over an externref-shaped operand.
   * Result is externref (the settled value under the sync-pass-through model:
   * native-carrier lanes unwrap one `$Promise` level, JS-host lanes pass the
   * operand through — see lower.ts `case "await"`). Only valid inside
   * `funcKind === "async"` functions.
   */
  emitAwait(operand: IrValueId, resultType: IrType = { kind: "val", val: { kind: "externref" } }): IrValueId {
    if (this.funcKind !== "async") {
      throw new Error(`IrFunctionBuilder: emitAwait requires funcKind=async (${this.id.name})`);
    }
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "await", operand, result, resultType });
    return result;
  }

  /** (#7850) Emit `gen.start`, which hands out the function object `fn` (#8038); its result is the first `next`'s. */
  emitGenStart(fn: IrValueId): IrValueId {
    return this.emitGenSuspend((result, resultType) => ({ kind: "gen.start", operand: fn, result, resultType }));
  }

  /**
   * (#7850) Emit `gen.yield operand`; the result is the value the resuming `next` sends, or (#8139) with `delegation`,
   * that of a `yield*`, is written to its slots.
   */
  emitGenYield(operand: IrValueId, how: Pick<IrInstrGenYield, "delegation" | "mark"> = {}): IrValueId {
    return this.emitGenSuspend((result, resultType) => ({
      kind: "gen.yield",
      operand,
      ...how,
      result,
      resultType,
    }));
  }

  private emitGenSuspend(instr: (result: IrValueId, resultType: IrType) => IrInstr): IrValueId {
    if (this.funcKind !== "generator") {
      throw new Error(`IrFunctionBuilder: generator suspensions require funcKind=generator (${this.id.name})`);
    }
    const resultType = irDynamic();
    const result = this.freshValue(resultType);
    this.pushInstr(instr(result, resultType));
    return result;
  }

  private requireBlock(): OpenBlock {
    if (this.current === null) {
      throw new Error(`IrFunctionBuilder: no open block (func ${this.id.name})`);
    }
    return this.current;
  }

  /** Allocate a value id and register its type. */
  private freshValue(type: IrType): IrValueId {
    const value = this.allocator.fresh();
    this.valueTypes.set(value, type);
    return value;
  }

  /** The result of a call-like instruction: a fresh value, or none where the callee returns nothing. */
  private freshResult(resultType: IrType | null): IrValueId | null {
    return resultType === null ? null : this.freshValue(resultType);
  }

  /**
   * Slice 6 (#1169e): single push site for IR instrs. Routes to either the
   * current open block's instr list or — if a body buffer is active — into
   * that buffer instead. The for-of-body builder uses this redirection so
   * its lowered statements end up in `IrInstrForOfVec.body` rather than in
   * the surrounding block's instr list.
   */
  private pushInstr(instr: IrInstr): void {
    const complete = this.deferred.size > 0 ? mapDirectUses(instr, this.made) : instr;
    const buffer = this.bodyBuffer ?? this.requireBlock().instrs;
    buffer.push(loweringTrace.placed(complete));
  }

  // --- slot allocation (slice 6 — #1169e) ---------------------------------

  /**
   * Allocate a Wasm-local slot for cross-iteration mutable state. Returns
   * the slot's stable index, usable with `slot.read` / `slot.write`.
   * `type` must be a primitive ValType (no struct refs in slice 6).
   */
  declareSlot(name: string, type: ValType, role: Pick<IrSlotDef, "stringBuilder" | "typeRef"> = {}): number {
    const index = this.slotDefs.length;
    this.slotDefs.push({ index, name, type, ...role });
    return index;
  }

  /** Read a slot by its index. Returns the SSA value of the load. */
  emitSlotRead(slotIndex: number): IrValueId {
    return this.emitSlotReadAs(slotIndex, irVal(this.slotDef(slotIndex, "read").type));
  }

  /**
   * Slice 6 part 4 refactor (#1185): read a slot but tag the SSA def
   * with a caller-supplied IrType instead of `irVal(slot.type)`.
   * The Wasm-level value produced is identical — `slot.read` lowers
   * to a single `local.get` either way — so this is purely a
   * type-system rewrite. The caller is responsible for ensuring
   * `asType` is interconvertible with `irVal(slot.type)` at the
   * Wasm level (e.g. `IrType.string` and `(ref $AnyString)` are
   * interconvertible in native-strings mode).
   *
   * Used by the slot-binding `asType` widening in `lowerExpr`'s
   * identifier handler — see the `slot` arm of `ScopeBinding`.
   */
  emitSlotReadAs(slotIndex: number, asType: IrType): IrValueId {
    this.slotDef(slotIndex, "read");
    const result = this.freshValue(asType);
    this.pushInstr({ kind: "slot.read", slotIndex, result, resultType: asType });
    return result;
  }

  /** Write a value to a slot by its index. */
  emitSlotWrite(slotIndex: number, value: IrValueId): void {
    this.slotDef(slotIndex, "write");
    this.pushInstr({ kind: "slot.write", slotIndex, value, result: null, resultType: null });
  }

  private slotDef(slotIndex: number, op: "read" | "write"): IrSlotDef {
    const slot = this.slotDefs[slotIndex];
    if (!slot) throw new Error(`IrFunctionBuilder: slot.${op} with unknown index ${slotIndex} (func ${this.id.name})`);
    return slot;
  }

  // --- vec ops (slice 6 — #1169e) -----------------------------------------

  /** Read `vec.length` (returned as f64 to match JS Number semantics). */
  emitVecLen(vec: IrValueId): IrValueId {
    const resultType = irVal({ kind: "f64" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "vec.len", vec, result, resultType });
    return result;
  }

  /** Read a proven vector length without the JavaScript-number promotion. */
  emitVecLenI32(vec: IrValueId): IrValueId {
    const resultType = irVal({ kind: "i32" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "vec.len", vec, integer: true, result, resultType });
    return result;
  }

  /**
   * Index into a vec's data array. `indexI32` MUST be an i32-typed SSA value
   * (not f64). `elemType` is the element's IrType, and the result carries it.
   */
  emitVecGet(vec: IrValueId, indexI32: IrValueId, elemType: IrType, access: IrVecAccess = {}): IrValueId {
    const result = this.freshValue(elemType);
    this.pushInstr({ kind: "vec.get", vec, index: indexI32, ...access, result, resultType: elemType });
    return result;
  }

  /** Store one value into a planned dense-vector element. */
  emitVecSet(vec: IrValueId, indexI32: IrValueId, newValue: IrValueId, access: IrVecAccess = {}): void {
    this.pushInstr({ kind: "vec.set", vec, index: indexI32, newValue, ...access, result: null, resultType: null });
  }

  /** Read an element the number buffer has. */
  emitBufferGet(buffer: IrNumberBuffer, index: IrValueId): IrValueId {
    const resultType = irVal({ kind: BUFFER_LAYOUTS[buffer.element].value });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "buffer.get", buffer, index, result, resultType });
    return result;
  }

  /** The number buffer as a value. */
  emitBufferValue(buffer: IrNumberBuffer): IrValueId {
    const resultType = typedArrayType(buffer);
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "buffer.value", buffer, result, resultType });
    return result;
  }

  /** Store into an element the number buffer has. */
  emitBufferSet(buffer: IrNumberBuffer, index: IrValueId, newValue: IrValueId): void {
    this.pushInstr({ kind: "buffer.set", buffer, index, newValue, result: null, resultType: null });
  }

  /** Read a number `offset` bytes behind `address` in the memory that the program addresses itself. */
  emitMemoryLoad(access: MemoryAccess, address: IrValueId, offset = 0, alias: MemoryAlias = "any"): IrValueId {
    const resultType = irVal({ kind: MEMORY_ACCESSES[access].value });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "memory.load", access, alias, address, offset, result, resultType });
    return result;
  }

  emitMemoryStore(
    access: MemoryAccess,
    address: IrValueId,
    newValue: IrValueId,
    offset = 0,
    alias: MemoryAlias = "any",
  ): void {
    this.pushInstr({ kind: "memory.store", access, alias, address, offset, newValue, result: null, resultType: null });
  }

  emitMemoryBulk(operation: "copy" | "fill", address: IrValueId, source: IrValueId, length: IrValueId): void {
    this.pushInstr({ kind: "memory.bulk", operation, address, source, length, result: null, resultType: null });
  }

  emitMemoryGrow(pages: IrValueId): IrValueId {
    const resultType = irVal({ kind: "i32" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "memory.grow", pages, result, resultType });
    return result;
  }

  /** Update the logical i32 length of an already-allocated vector. */
  emitVecSetLength(vec: IrValueId, lengthI32: IrValueId): void {
    this.pushInstr({ kind: "vec.set_length", vec, length: lengthI32, result: null, resultType: null });
  }

  /** `resultType` is the resolver's, so that reads downstream retain the same identity. */
  emitVecNewFixed(
    elements: readonly IrValueId[],
    elementType: IrType,
    resultType: IrType,
    capacity = elements.length,
  ): IrValueId {
    const result = this.freshValue(resultType);
    const alloc = this.allocId("array", resultType);
    const kind = "vec.new_fixed";
    this.pushInstr({ kind, elements: [...elements], elementType, capacity, result, resultType, alloc });
    return result;
  }

  // --- for-of-vec (slice 6 — #1169e) --------------------------------------

  /**
   * Run a callback that emits the loop body's IR instrs into a side buffer.
   * The callback typically calls `lowerStmt` on each TS body statement;
   * those calls go through `lowerExpr` etc. and produce IR via the normal
   * builder methods, which route into the side buffer instead of the
   * current block.
   *
   * Returns the captured body instrs.
   */
  collectBodyInstrs(emit: () => void): IrInstr[] {
    // (#1392) Nesting support — required for nested optional chains
    // (`a?.b?.c` lowers to nested `IrInstrIf`s, each with its own arm
    // buffer). Save & restore the previous buffer so emissions inside
    // the inner `emit()` route to its own buffer; instructions emitted
    // AFTER the inner returns continue routing to the outer buffer.
    const previous = this.bodyBuffer;
    const buffer: IrInstr[] = [];
    this.bodyBuffer = buffer;
    try {
      emit();
    } finally {
      this.bodyBuffer = previous;
    }
    return buffer;
  }

  /** Run `emit` for what it answers alone: its slots stay, its instructions and allocation sites do not (#9669). */
  dryRun<T>(emit: () => T): T {
    const { allocRegistry } = this;
    this.allocRegistry = undefined;
    let answer!: T;
    try {
      this.collectBodyInstrs(() => {
        answer = emit();
      });
    } finally {
      this.allocRegistry = allocRegistry;
    }
    return answer;
  }

  /**
   * Emit at the head of the open block. A loop under construction collects its body in a buffer and becomes one
   * instruction of the open block, so code emitted here from inside the body runs once, before the loop.
   */
  emitAtBlockHead(emit: () => void): void {
    this.requireBlock().instrs.unshift(...this.collectBodyInstrs(emit));
  }

  emitForOfVec(args: {
    vec: IrValueId;
    elementType: IrType;
    counterSlot: number;
    lengthSlot: number;
    vecSlot: number;
    dataSlot: number;
    elementSlot: number;
    body: readonly IrInstr[];
    /** #2952 slice 2 — loop identity for `br.label` targeting. */
    loopLabel?: IrLabelId;
  }): void {
    this.pushInstr({
      kind: "forof.vec",
      vec: args.vec,
      elementType: args.elementType,
      counterSlot: args.counterSlot,
      lengthSlot: args.lengthSlot,
      vecSlot: args.vecSlot,
      dataSlot: args.dataSlot,
      elementSlot: args.elementSlot,
      body: args.body,
      ...(args.loopLabel !== undefined ? { loopLabel: args.loopLabel } : {}),
      result: null,
      resultType: null,
    });
  }

  // --- coercion + iterator protocol (slice 6 part 3 — #1182) -----------

  /**
   * Coerce a reference-typed IR value to externref. Caller is responsible
   * for ensuring `value` has a reference IrType — numeric ValTypes
   * (i32/f64) cannot be coerced and produce an invalid Wasm body.
   */
  emitCoerceToExternref(value: IrValueId, frameView?: true): IrValueId {
    const resultType: IrType = irVal({ kind: "externref" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "coerce.to_externref", value, result, resultType, ...(frameView && { frameView }) });
    return result;
  }

  /**
   * Pack an internal closure into the canonical externref callable ABI.
   * This is intentionally the only closure→callable conversion: signatures
   * must match exactly, so the boundary does not introduce callback
   * covariance or broaden selection.
   */
  emitCallablePack(value: IrValueId, signature: IrClosureSignature): IrValueId {
    const valueType = this.typeOf(value);
    if (valueType.kind !== "closure" || !closureSignatureEquals(valueType.signature, signature)) {
      throw new Error(`IrFunctionBuilder: callable pack requires an exact closure signature (func ${this.id.name})`);
    }
    return this.#callable(value, signature);
  }

  /**
   * Preserve the exact externref returned by ordinary Get. This only records
   * logical intent: native acceptance must prove the actual keyed descriptor
   * result, including every callable projection reconstructed by the codec.
   * No allocation, cast, call or exception occurs at this representation step.
   */
  emitOrdinaryGetCallableResult(value: IrValueId, signature: IrClosureSignature): IrValueId {
    const definition = (this.bodyBuffer ?? this.current?.instrs)?.find((row) => row.result === value);
    const type = this.typeOf(value);
    if (
      type.kind !== "val" ||
      type.typeRef ||
      type.val.kind !== "externref" ||
      definition?.kind !== "call" ||
      definition.target.binding.kind !== "intrinsic" ||
      definition.target.binding.symbol !== "js.object.get" ||
      definition.args.length !== 3
    )
      throw new Error(`IrFunctionBuilder: callable result requires its actual ordinary Get (func ${this.id.name})`);
    return this.#callable(value, signature);
  }

  /** (#9173) The dynamic `value` as the function of `signature` that it is known to be. */
  emitCallableOf(value: IrValueId, signature: IrClosureSignature): IrValueId {
    return this.#callable(this.emitCoerceToExternref(value), signature, { isKnownCallable: true });
  }

  #callable(value: IrValueId, signature: IrClosureSignature, known?: { readonly isKnownCallable: true }): IrValueId {
    const resultType: IrType = { kind: "callable", signature };
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "coerce.to_externref", value, ...known, result, resultType });
    return result;
  }

  /**
   * Construct a host iterator handle from an externref iterable.
   * `async: false` calls `__iterator`; `async: true` calls
   * `__async_iterator` (reserved for #1169f, slice 7).
   */
  emitIterNew(iterable: IrValueId, async: boolean): IrValueId {
    const resultType: IrType = irVal({ kind: "externref" });
    const result = this.freshValue(resultType);
    const alloc = this.allocId("iterator", resultType);
    this.pushInstr({ kind: "iter.new", iterable, async, result, resultType, alloc });
    return result;
  }

  /**
   * Advance the iterator (`iter.next()`). Result is the iterator-result
   * object as externref. Side-effecting — DCE must not eliminate.
   */
  emitIterNext(iter: IrValueId): IrValueId {
    const resultType: IrType = irVal({ kind: "externref" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "iter.next", iter, result, resultType });
    return result;
  }

  /** Read `.done` off an iterator-result object. */
  emitIterDone(resultObj: IrValueId): IrValueId {
    const resultType = irBool();
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "iter.done", resultObj, result, resultType });
    return result;
  }

  /** Read `.value` off an iterator-result object. Returns externref. */
  emitIterValue(resultObj: IrValueId): IrValueId {
    const resultType: IrType = irVal({ kind: "externref" });
    const result = this.freshValue(resultType);
    this.pushInstr({ kind: "iter.value", resultObj, result, resultType });
    return result;
  }

  /** Call `iter.return()`. Void result. */
  emitIterReturn(iter: IrValueId): void {
    this.pushInstr({ kind: "iter.return", iter, result: null, resultType: null });
  }

  emitForOfIter(args: {
    iterable: IrValueId;
    iterSlot: number;
    resultSlot: number;
    elementSlot: number;
    body: readonly IrInstr[];
    /** #2952 slice 2 — loop identity for `br.label` targeting. */
    loopLabel?: IrLabelId;
  }): void {
    this.pushInstr({
      kind: "forof.iter",
      iterable: args.iterable,
      iterSlot: args.iterSlot,
      resultSlot: args.resultSlot,
      elementSlot: args.elementSlot,
      body: args.body,
      ...(args.loopLabel !== undefined ? { loopLabel: args.loopLabel } : {}),
      result: null,
      resultType: null,
    });
  }

  // --- string for-of (slice 6 part 4 — #1183) -----------------------------

  /**
   * Emit a `forof.string` declarative instr — the native-strings counter
   * loop over a string. Caller pre-allocates all four slots and passes
   * the body buffer collected via `collectBodyInstrs`. The lowerer is
   * responsible for emitting the `__str_charAt` calls + counter
   * arithmetic; this builder method just records the structured node.
   */
  emitForOfString(args: {
    str: IrValueId;
    counterSlot: number;
    lengthSlot: number;
    strSlot: number;
    elementSlot: number;
    body: readonly IrInstr[];
    /** #2952 slice 2 — loop identity for `br.label` targeting. */
    loopLabel?: IrLabelId;
  }): void {
    this.pushInstr({
      kind: "forof.string",
      str: args.str,
      counterSlot: args.counterSlot,
      lengthSlot: args.lengthSlot,
      strSlot: args.strSlot,
      elementSlot: args.elementSlot,
      body: args.body,
      ...(args.loopLabel !== undefined ? { loopLabel: args.loopLabel } : {}),
      result: null,
      resultType: null,
    });
  }

  // --- exception handling (slice 9 — #1169h) ------------------------------

  /**
   * Slice 9 (#1169h): emit a `throw` instruction. The `value` MUST be an
   * SSA value of `(externref)` ValType — callers coerce upstream via
   * `emitCoerceToExternref` for ref / object / class / closure values,
   * and via the legacy box helper for f64 / i32 (boxed by the host).
   *
   * The instruction produces no SSA value; control doesn't fall through.
   * The current block must still be terminated by the caller (typically
   * with `unreachable` for top-level throws, or implicitly by the surrounding
   * try-body buffer mechanism).
   */
  emitThrow(value: IrValueId): void {
    this.pushInstr({ kind: "throw", value, result: null, resultType: null });
  }

  /**
   * (#2856) Emit an early `return [value]` from inside a nested body buffer
   * (loop bodies / if.stmt arms). Lowers to the Wasm `return` op. `value`
   * is null for a bare `return;` in a void function; otherwise it must
   * already be coerced to the function's declared result type. See
   * `IrInstrEarlyReturn` for the soundness scope (no try/finally, no
   * iterator-protocol for-of, no generators — selector/from-ast enforced).
   */
  emitEarlyReturn(given: IrValueId | null): void {
    const value = this.returned(given);
    this.pushInstr({ kind: "early.return", value, result: null, resultType: null });
  }

  /**
   * Slice 9 (#1169h): emit a `try` instruction with a body, optional catch
   * handler, and optional finally body. Mirrors the for-of declarative
   * shape — the caller pre-collects each buffer via `collectBodyInstrs`.
   * Result is void.
   */
  emitTry(args: {
    body: readonly IrInstr[];
    catchClause?: { payloadSlot: number; body: readonly IrInstr[] };
    finallyBody?: readonly IrInstr[];
  }): void {
    this.pushInstr({
      kind: "try",
      body: args.body,
      ...(args.catchClause ? { catchClause: args.catchClause } : {}),
      ...(args.finallyBody ? { finallyBody: args.finallyBody } : {}),
      result: null,
      resultType: null,
    });
  }

  // --- generic structured loops (slice 12 — #1280) ------------------------

  /**
   * Slice 12 (#1280): emit a `while (cond) body` declarative loop. The
   * caller pre-collects the cond + body buffers via `collectBodyInstrs`
   * and threads through the SSA value emitted by the cond's last
   * instruction. The lowerer emits the canonical
   * `block { loop { <cond>; i32.eqz; br_if 1; <body>; br 0 } }`
   * Wasm pattern.
   */
  emitWhileLoop(args: {
    cond: readonly IrInstr[];
    condValue: IrValueId;
    body: readonly IrInstr[];
    /** #2952 slice 1 — set for `do { body } while (cond)` (post-test loop). */
    postCond?: boolean;
    /** #2952 slice 2 — loop identity for `br.label` targeting. */
    loopLabel?: IrLabelId;
  }): void {
    this.pushInstr({
      kind: "while.loop",
      cond: args.cond,
      condValue: args.condValue,
      body: args.body,
      ...(args.postCond ? { postCond: true } : {}),
      ...(args.loopLabel !== undefined ? { loopLabel: args.loopLabel } : {}),
      result: null,
      resultType: null,
    });
  }

  /**
   * Slice 12 (#1280): emit a `for (init; cond; update) body` declarative
   * loop. `init` is emitted as separate IR instructions BEFORE this
   * instr (a `let i = 0` is just a `lowerVarDecl`, no special encoding
   * needed). The instr carries cond, body, update.
   */
  emitForLoop(args: {
    cond: readonly IrInstr[];
    condValue: IrValueId;
    body: readonly IrInstr[];
    update: readonly IrInstr[];
    /** #2952 slice 2 — loop identity for `br.label` targeting. */
    loopLabel?: IrLabelId;
  }): void {
    this.pushInstr({
      kind: "for.loop",
      cond: args.cond,
      condValue: args.condValue,
      body: args.body,
      update: args.update,
      ...(args.loopLabel !== undefined ? { loopLabel: args.loopLabel } : {}),
      result: null,
      resultType: null,
    });
  }

  // --- multi-exit control flow (#2952 slice 2) -----------------------------

  /**
   * #2952 slice 2 — allocate a fresh per-function loop label. The from-ast
   * layer calls this once per lowered loop; unlabeled `break` / `continue`
   * emit `br.label` against the innermost loop's label.
   */
  freshLoopLabel(): IrLabelId {
    return asLabelId(this.nextLabelId++);
  }

  /**
   * #2952 slice 2 — emit a `br.label` (unlabeled `break` / `continue`
   * targeting the loop identified by `label`). Buffer-terminating; the
   * caller must not emit further instructions into the same buffer.
   */
  emitBrLabel(label: IrLabelId, mode: "break" | "continue"): void {
    this.pushInstr({ kind: "br.label", label, mode, result: null, resultType: null });
  }

  /**
   * Whether the buffer being filled already ends in a `br.label`. Reading
   * the emitted instr, not the statement kind, also covers a break/continue
   * that a plain block lowered inline into this buffer.
   */
  activeBufferBranched(): boolean {
    return (this.bodyBuffer ?? this.current?.instrs)?.at(-1)?.kind === "br.label";
  }

  /**
   * #2952 slice 2 — emit a statement-level `if (cond) then [else]` inside a
   * nested buffer. Both arms are pre-collected via `collectBodyInstrs`;
   * `else` may be an empty array (plain if). Result is void.
   */
  emitIfStmt(args: Pick<IrInstrIfStmt, "cond" | "then" | "else" | "rare">): void {
    this.pushInstr({
      kind: "if.stmt",
      cond: args.cond,
      then: args.then,
      else: args.else,
      ...(args.rare && { rare: args.rare }),
      result: null,
      resultType: null,
    });
  }

  /**
   * #2952 slice 4 — emit a break-only labeled frame (`lbl: { ... }` over a
   * non-loop statement). Body pre-collected via `collectBodyInstrs`;
   * `br.label{label, "break"}` inside it exits the frame.
   */
  emitLabeledBlock(args: { label: IrLabelId; body: readonly IrInstr[] }): void {
    this.pushInstr({
      kind: "labeled.block",
      label: args.label,
      body: args.body,
      result: null,
      resultType: null,
    });
  }

  /**
   * #2952 slice 4 — emit a `switch` over literal tests. `tests[k]` is the
   * clause-k literal (null = default); `bodies[k]` its statement buffer
   * (falls through into k+1 unless it breaks). `breakLabel` is the exit
   * frame `break` targets (allocate via `freshLoopLabel`).
   */
  emitSwitch(args: {
    disc: IrValueId;
    discSlot: number;
    tests: readonly (number | null)[];
    bodies: readonly (readonly IrInstr[])[];
    breakLabel: IrLabelId;
  }): void {
    this.pushInstr({
      kind: "switch",
      disc: args.disc,
      discSlot: args.discSlot,
      tests: args.tests,
      bodies: args.bodies,
      breakLabel: args.breakLabel,
      result: null,
      resultType: null,
    });
  }
}

// Convenience: value-id brand with no underlying type map — useful for tests
// that want to pass raw integers around.
export function v(n: number): IrValueId {
  return asValueId(n);
}
