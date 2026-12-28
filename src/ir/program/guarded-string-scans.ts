// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10329) Version a numeric scan of a dynamic parameter. A string's own indexed
 * properties are immutable single UTF-16 units. A dense array may miss at any index. */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import { mapNestedBuffers, type IrInstr, type IrInstrForLoop, type IrValueId } from "../core/nodes.js";
import { leave, readSlot, statementIf } from "../core/statements.js";
import { unitScan, type UnitScan } from "../analysis/unit-scan.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, I32, booleanOf, i32Const, numberConst } from "./dynamic-value-types.js";
import { atPlaceOf } from "./expansion-places.js";
import { positions, stringLength } from "./string-positions.js";

type Builders = Pick<MemberAccessBuilders, "fresh" | "intrinsic" | "branch" | "objects">;

/** Duplicate only the scalar operations, keeping the original slots for
 * the accumulator and for the first index still to be visited. */
function scanCopy(
  loop: IrInstrForLoop,
  plan: UnitScan,
  b: Builders,
  length: IrValueId,
  read: (current: IrValueId, unit: IrValueId, body: IrInstr[]) => void,
  loopLabel?: IrInstrForLoop["loopLabel"],
): IrInstr {
  const { fresh } = b;
  const [current, at, test, unit] = [fresh(), fresh(), fresh(), fresh()];
  const body: IrInstr[] = [readSlot(plan.slot, current)];
  read(current, unit, body);
  const values = new Map<IrValueId, IrValueId>();
  const copy = (buffer: readonly IrInstr[]): IrInstr[] =>
    buffer.flatMap((i): IrInstr[] => {
      if (plan.skip.has(i)) return [];
      const nested = mapNestedBuffers(i, copy);
      const next = mapDirectUses(nested, (id) => values.get(id) ?? id);
      if (i.result === null) return [next];
      const result = fresh();
      values.set(i.result, result);
      const code = plan.units.get(i);
      if (i.kind === "dyn.eq" && code !== undefined) {
        const wanted = fresh();
        return [
          i32Const(code, wanted),
          { kind: "binary", op: i.negate ? "i32.ne" : "i32.eq", lhs: unit, rhs: wanted, result, resultType: BOOLEAN },
        ];
      }
      return [{ ...next, result }];
    });
  body.push(...copy(loop.body));
  return {
    kind: "for.loop",
    loopLabel,
    cond: [readSlot(plan.slot, at), booleanOf("f64.lt", at, length, test)],
    condValue: test,
    body,
    update: copy(loop.update),
    result: null,
    resultType: null,
  };
}

function singleUnit(
  loop: IrInstrForLoop,
  b: Builders,
  element: IrValueId,
  zero: IrValueId,
  unit: IrValueId,
): IrInstr[] {
  const { fresh } = b;
  const [isText, value, n, one, single] = [fresh(), fresh(), fresh(), fresh(), fresh()];
  const no = (r: IrValueId) => [i32Const(-1, r)];
  const read = (r: IrValueId): IrInstr[] => {
    const raw = fresh();
    return [
      realmCall("js.object.string-char-code-at", [value, zero], raw),
      { kind: "unary", op: "i32.trunc_sat_f64_s", rand: raw, result: r, resultType: I32 },
    ];
  };
  return [
    b.intrinsic(loop, "js.value.is_string", [element], isText),
    b.branch(
      isText,
      (r) => [
        b.intrinsic(loop, "js.value.as_string", [element], value),
        stringLength(value, n),
        numberConst(1, one),
        booleanOf("f64.eq", n, one, single),
        b.branch(single, read, no, r, I32),
      ],
      no,
      unit,
      I32,
    ),
  ];
}

/** A present element can only equal a single-unit literal when it is itself
 * a one-unit primitive string. A negative unit never matches. A hole must
 * resume the original loop before the current iteration has any effects. */
function denseScan(
  loop: IrInstrForLoop,
  plan: UnitScan,
  b: Builders,
  valid: IrValueId,
  ordinary: IrInstr[],
): IrInstr[] {
  const label = loop.loopLabel;
  const fallback = ordinary[0];
  if (
    label === undefined ||
    !b.objects.realmFamilies.has("array") ||
    ordinary.length !== 1 ||
    fallback?.kind !== "for.loop"
  )
    return ordinary;
  const { fresh } = b;
  const size = fresh();
  const fast: IrInstr[] = [realmCall("js.object.dense-length", [plan.receiver], size)];
  const length = positions(fresh, fast).asNumber(size);
  const zero = positions(fresh, fast).constant(0);
  fast.push(
    scanCopy(
      loop,
      plan,
      b,
      length,
      (current, unit, body) => {
        const [element, miss] = [fresh(), fresh()];
        body.push(
          realmCall("js.object.dense-element", [plan.receiver, current], element),
          { kind: "unary", op: "ref.is_null", rand: element, result: miss, resultType: BOOLEAN },
          statementIf(miss, [leave(label)]),
          ...singleUnit(loop, b, element, zero, unit),
        );
      },
      label,
    ),
  );
  // The proof excludes jumps. Transfer the unused loop label to the prefix.
  // A non-array has length -1 here, so no dense step runs. On completion
  // the original condition reads the unchanged array length once more.
  return [statementIf(valid, fast), { ...fallback, loopLabel: undefined }];
}

export function guardedStringScan(
  loop: IrInstrForLoop,
  b: Builders,
  parameters: ReadonlySet<IrValueId>,
  uses: ReadonlyMap<IrValueId, number>,
  ordinary: IrInstr[],
): IrInstr[] | undefined {
  const plan = unitScan(loop, parameters, uses);
  if (!plan || forcesMiss()) return;
  const { fresh } = b;
  const start = fresh(),
    isText = fresh();
  const guard: IrInstr[] = [
    readSlot(plan.slot, start),
    b.intrinsic(loop, "js.value.is_string", [plan.receiver], isText),
  ];
  const p = positions(fresh, guard);

  const valid = p.isIndex(start, p.integer(start), p.constant(0x7fffffff));
  const ok = p.both(isText, valid);
  const text = fresh(),
    length = fresh();
  // The initial position is an integer >= 0. Only the unit step changes
  // it, and the length test dominates every unchecked read, including on ropes.
  const flat = fresh();
  const fast: IrInstr[] = [
    b.intrinsic(loop, "js.value.as_string", [plan.receiver], text),
    stringLength(text, length),
    realmCall("js.object.string-flatten", [text], flat),
  ];
  fast.push(
    scanCopy(loop, plan, b, length, (current, unit, body) => {
      const index = positions(fresh, body).integer(current);
      body.push(realmCall("js.object.flat-string-unit", [flat, index], unit));
    }),
  );
  const other = denseScan(loop, plan, b, valid, ordinary);
  return [...atPlaceOf(loop, [...guard, statementIf(ok, fast, other)])];
}
