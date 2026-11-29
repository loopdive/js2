/**
 * (#5356) Ref cells for `let`/`const` bindings that a hoisted nested
 * `function` captures mutably, keyed by the RAW slot each cell was seeded from
 * (`FunctionContext.eagerCaptureBoxes`).
 *
 * `localMap` / `boxedCaptures` are name-keyed and get hidden inside a
 * shadowing block or a CaseBlock scope (`saveBlockScopedShadowsForNames`), while the
 * hoisted function's capture keeps naming the raw slot (`outerLocalIdx`).
 * Consumers that need the binding's storage resolve the cell through here:
 * slot-keyed, so scope hiding cannot lose it; frame-local, so a lifted sibling
 * frame never sees the declaring frame's record.
 *
 * A body-level binding's cell is minted at function top
 * (`emitEagerCaptureBoxes`). (#7624) A nested-block binding's cell slot is
 * reserved there too, but the cell is minted at its block's entry
 * (`bindBlockScopedSlot`).
 */
import { ts } from "../../ts-api.js";
import { allocLocal, getLocalType } from "../context/locals.js";
import type { BlockScopedSlot, FunctionContext } from "../context/types.js";

type EagerCaptureBox = NonNullable<FunctionContext["eagerCaptureBoxes"]> extends Map<number, infer V> ? V : never;

/** Record the cell `emitEagerCaptureBoxes` minted from `rawSlot` in this frame. */
export function recordEagerCaptureBox(fctx: FunctionContext, rawSlot: number, box: EagerCaptureBox): void {
  (fctx.eagerCaptureBoxes ??= new Map()).set(rawSlot, box);
}

/**
 * The cell this frame minted from `rawSlot`, when the cell local still carries
 * that cell type. Type-checked because a consumer forwards the slot directly
 * into a callee's capture ABI.
 */
export function eagerCaptureBoxOf(fctx: FunctionContext, rawSlot: number): EagerCaptureBox | undefined {
  const box = fctx.eagerCaptureBoxes?.get(rawSlot);
  if (box === undefined) return undefined;
  const type = getLocalType(fctx, box.cellSlot);
  if (type === undefined || (type.kind !== "ref" && type.kind !== "ref_null")) return undefined;
  return type.typeIdx === box.refCellTypeIdx ? box : undefined;
}

/** (#7624) Record a nested-block declaration's slots, by declaration and by value slot. */
export function recordBlockScopedSlot(
  fctx: FunctionContext,
  decl: ts.VariableDeclaration,
  record: BlockScopedSlot,
): void {
  (fctx.blockScopedSlots ??= new Map()).set(decl, record);
  (fctx.blockScopedSlotsBySlot ??= new Map()).set(record.valueSlot, record);
}

/** (#7624) The nested-block declaration's `blockScopedSlots` record whose value slot is `slot`. */
export function blockScopedSlotAt(fctx: FunctionContext, slot: number): BlockScopedSlot | undefined {
  return fctx.blockScopedSlotsBySlot?.get(slot);
}

/**
 * (#7624) The name of a nested-block binding's TDZ-flag or cell local. `deduplicateLocals` merges same-named `__`
 * locals of one type, so a binding that shadows an enclosing one of the same name (`record.shadows`) carries its
 * value slot in the name: the inner and outer bindings must never share a flag or a cell.
 */
export function blockScopedLocalName(prefix: "__tdz_" | "__boxed_", name: string, record: BlockScopedSlot): string {
  return record.shadows ? `${prefix}${name}#${record.valueSlot}` : `${prefix}${name}`;
}

/**
 * True when `localMap[name]` is the nested-block binding `record` — the raw
 * slot, or the cell minted from it — i.e. compilation is inside its block.
 */
export function blockScopedSlotIsBound(fctx: FunctionContext, name: string, record: BlockScopedSlot): boolean {
  const live = fctx.localMap.get(name);
  return (
    live !== undefined && (live === record.valueSlot || live === eagerCaptureBoxOf(fctx, record.valueSlot)?.cellSlot)
  );
}

/**
 * The cell a call site must forward for a mutable capture when THIS frame
 * minted it at function top and only the NAME is hidden (a shadowing block or
 * CaseBlock scope, where `boxedCaptures` cannot answer). Minting a second cell
 * from the raw slot would read a slot the declaration no longer writes, and
 * re-aiming `localMap` would hijack the shadowing binding's name. Owner test:
 * the raw slot still names the captured binding in this frame (the evidence
 * `captureSourceSlot` relies on) and the name is not one of this frame's own
 * leading capture params.
 */
export function eagerCaptureCellForCall(
  fctx: FunctionContext,
  cap: { name: string; outerLocalIdx: number },
  refCellTypeIdx: number,
): number | undefined {
  const box = eagerCaptureBoxOf(fctx, cap.outerLocalIdx);
  if (box === undefined || box.refCellTypeIdx !== refCellTypeIdx || !ownsCaptureSlot(fctx, cap)) return undefined;
  return box.cellSlot;
}

/** The capture's raw slot is this frame's own binding of the name (not one of its leading capture params). */
function ownsCaptureSlot(fctx: FunctionContext, cap: { name: string; outerLocalIdx: number }): boolean {
  const rawSlotDef =
    cap.outerLocalIdx < fctx.params.length
      ? fctx.params[cap.outerLocalIdx]
      : fctx.locals[cap.outerLocalIdx - fctx.params.length];
  return rawSlotDef?.name === cap.name && !(fctx.liftedCaptureNames?.has(cap.name) ?? false);
}

/**
 * (#7624) True when a call site forwards a capture of this frame's own binding
 * while the NAME denotes a different, shadowing binding (a nested block's
 * `let` of the same name): name-keyed lookups (`localMap`, `boxedCaptures`,
 * `tdzFlagLocals`) then answer for the shadowing binding, so the capture must
 * be read from its own slot, cell and flag.
 */
export function captureNameShadowed(fctx: FunctionContext, cap: { name: string; outerLocalIdx: number }): boolean {
  const live = fctx.localMap.get(cap.name);
  return (
    live !== undefined &&
    live !== cap.outerLocalIdx &&
    live !== eagerCaptureBoxOf(fctx, cap.outerLocalIdx)?.cellSlot &&
    ownsCaptureSlot(fctx, cap)
  );
}

/**
 * (#7624) For a call under a shadowing name (`captureNameShadowed`), push a
 * fresh TDZ flag box of the capture's OWN raw flag: the name-keyed flag maps
 * answer for the shadowing binding. False when there is nothing to do here.
 */
export function pushOwnTdzFlagBox(
  fctx: FunctionContext,
  cap: { name: string; outerLocalIdx: number; outerTdzFlagIdx?: number },
  i32RefCellTypeIdx: number,
): boolean {
  const flag = cap.outerTdzFlagIdx;
  if (flag === undefined || getLocalType(fctx, flag)?.kind !== "i32" || !captureNameShadowed(fctx, cap)) return false;
  fctx.body.push({ op: "local.get", index: flag }, { op: "struct.new", typeIdx: i32RefCellTypeIdx });
  return true;
}

/**
 * (#7624) Bind a nested-block `let`/`const` to its `blockScopedSlots` record at
 * its block's entry. Each evaluation of the block (each loop iteration) is a
 * fresh binding: a binding a hoisted function captures mutably gets a fresh
 * cell here (`boxedCaptures` then routes the declaration's writes through it),
 * and `resetFlag` puts the TDZ flag back to uninitialized.
 */
export function bindBlockScopedSlot(
  fctx: FunctionContext,
  name: string,
  record: BlockScopedSlot,
  resetFlag: boolean,
): void {
  const box = eagerCaptureBoxOf(fctx, record.valueSlot);
  if (box !== undefined) {
    fctx.body.push(
      { op: "local.get", index: record.valueSlot },
      { op: "struct.new", typeIdx: box.refCellTypeIdx },
      { op: "local.set", index: box.cellSlot },
    );
    fctx.localMap.set(name, box.cellSlot);
    (fctx.boxedCaptures ??= new Map()).set(name, { refCellTypeIdx: box.refCellTypeIdx, valType: box.valType });
  } else {
    fctx.localMap.set(name, record.valueSlot);
  }
  if (record.flagSlot === undefined) return;
  (fctx.tdzFlagLocals ??= new Map()).set(name, record.flagSlot);
  if (resetFlag) {
    fctx.body.push({ op: "i32.const", value: 0 }, { op: "local.set", index: record.flagSlot });
  }
}

type BoxedCaptureEntry = NonNullable<FunctionContext["boxedCaptures"]> extends Map<string, infer V> ? V : never;
type RedirectedPatternBinding = { name: string; cellSlot: number; scratch: number; box: BoxedCaptureEntry };

/**
 * Point every identifier in an ARRAY binding pattern whose binding currently
 * lives in a ref cell at a scratch local of the cell's VALUE type for the
 * duration of the destructuring, and hide its `boxedCaptures` entry so reads
 * inside the pattern (defaults such as `[a, b = a]`) treat the scratch as a
 * plain local. The array lanes of `destructureParamArray` store each element
 * with `local.set` into `localMap.get(name)` after coercing to that local's
 * declared type; aimed at the cell slot that coercion is `any.convert_extern;
 * ref.cast <cell>` — an `illegal cast` trap on the first element (measured:
 * `let [a, b] = arr` with `a` mutated by a hoisted function). The object lane
 * already redirects per element (#4618); this is the pattern-level twin.
 * `flushRedirectedPatternBindings` writes the scratch values through the
 * cells and restores the maps.
 */
export function redirectBoxedPatternBindings(
  fctx: FunctionContext,
  pattern: ts.BindingPattern,
  out: RedirectedPatternBinding[] = [],
): RedirectedPatternBinding[] {
  for (const element of pattern.elements) {
    if (ts.isOmittedExpression(element)) continue;
    if (ts.isObjectBindingPattern(element.name) || ts.isArrayBindingPattern(element.name)) {
      redirectBoxedPatternBindings(fctx, element.name, out);
      continue;
    }
    if (!ts.isIdentifier(element.name)) continue;
    const name = element.name.text;
    const box = fctx.boxedCaptures?.get(name);
    const cellSlot = fctx.localMap.get(name);
    if (box === undefined || cellSlot === undefined) continue;
    const type = getLocalType(fctx, cellSlot);
    if (
      type === undefined ||
      (type.kind !== "ref" && type.kind !== "ref_null") ||
      type.typeIdx !== box.refCellTypeIdx
    ) {
      continue;
    }
    const scratch = allocLocal(fctx, `__box_dstr_${name}_${fctx.locals.length}`, box.valType);
    fctx.localMap.set(name, scratch);
    fctx.boxedCaptures?.delete(name);
    out.push({ name, cellSlot, scratch, box });
  }
  return out;
}

/** Write each redirected scratch value through its cell (null-guarded, as #4618) and restore the maps. */
export function flushRedirectedPatternBindings(fctx: FunctionContext, redirected: RedirectedPatternBinding[]): void {
  for (const entry of redirected) {
    fctx.body.push({ op: "local.get", index: entry.cellSlot });
    fctx.body.push({ op: "ref.is_null" });
    fctx.body.push({
      op: "if",
      blockType: { kind: "empty" },
      then: [],
      else: [
        { op: "local.get", index: entry.cellSlot },
        { op: "local.get", index: entry.scratch },
        { op: "struct.set", typeIdx: entry.box.refCellTypeIdx, fieldIdx: 0 },
      ],
    });
    fctx.localMap.set(entry.name, entry.cellSlot);
    (fctx.boxedCaptures ??= new Map()).set(entry.name, entry.box);
  }
}
