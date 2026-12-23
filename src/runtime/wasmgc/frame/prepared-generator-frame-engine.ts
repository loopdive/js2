// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { RESUME_MODE, STEP_COMPLETION } from "../../../shared/contracts/frame-auxiliaries.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  PreparedFrameFunction,
  PreparedFramePlan,
  PreparedFrameYield,
  PreparedGeneratorFrameOutput,
  PreparedGeneratorFrameResources,
} from "../async/prepared-async-frame-types.js";
import {
  assertDistinctMachinery,
  assertEmissionUnchanged,
  bindFrame,
  constant,
  emitFrameDispatch,
  get,
  newFrame,
  preflightFrameLayout,
  preflightFramePlan,
  set,
  THROW_MODE,
  whenEquals,
  type BoundFrame,
  type FrameKind,
} from "./prepared-frame-dispatch.js";

const { next: NEXT, return: RETURN } = RESUME_MODE;
/** Frame field 0 outside the plan's state ids. */
const EXECUTING = -1;
const COMPLETED = -2;

/** Returns the canonical undefined helper, which the prologue needs for a completed `next()`. */
function preflightGeneratorFrame(
  plan: PreparedFramePlan<PreparedFrameYield>,
  r: PreparedGeneratorFrameResources,
): PreparedFrameFunction {
  preflightFramePlan(plan, r);
  if (r.undefinedSource.kind !== "helper") throw new Error("prepared generator frame requires canonical undefined");
  assertDistinctMachinery([r.entry, r.resume, r.step]);
  if (!r.typeError.message.length) throw new Error("prepared generator frame has no re-entrancy message");
  const resumed = new Set(plan.states.flatMap((s) => (s.terminator.kind === "suspend" ? [s.terminator.next] : [])));
  // A throw is delivered by the resumed state's rejected-resume check, which exists only with a resume operation.
  if (plan.states.some((s) => resumed.has(s.id) && !s.resume))
    throw new Error("prepared generator frame resumes a state without a resume operation");
  preflightFrameLayout(plan, r, []);
  return r.undefinedSource.target;
}

function bindGenerator(r: PreparedGeneratorFrameResources): BoundFrame {
  return bindFrame(r, [r.entry, r.resume, r.step, r.createGenerator, r.typeError.construct, ...r.operations]);
}

/**
 * The resume `(frame, mode, sent) → (value, completion)` (`STEP_COMPLETION`). The state lives in a local while the body runs; frame field 0
 * holds EXECUTING then, so a nested resume throws the re-entrancy TypeError.
 */
function generatorFrameKind(
  plan: PreparedFramePlan<PreparedFrameYield>,
  r: PreparedGeneratorFrameResources,
  bound: BoundFrame,
  undefinedValue: PreparedFrameFunction,
): FrameKind<PreparedFrameYield> {
  const { call, field, store } = bound;
  const throwTag: NeutralInstr = { op: "throw", tagIdx: bound.tag };
  const enter = (state: number): NeutralInstr[] => [get(0), constant(state), store(0)];
  const when = (local: number, value: number, then: NeutralInstr[]): NeutralInstr[] =>
    whenEquals([get(local)], value, then);
  const done = (value: NeutralInstr): NeutralInstr[] => [value, constant(STEP_COMPLETION.completed), { op: "return" }];
  const returns = plan.states.filter((state) => state.returnTo !== undefined);
  const returning = (at: number, completes: NeutralInstr[]): NeutralInstr[] =>
    returns.length
      ? [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              ...returns.flatMap((state) =>
                when(at, state.id, [constant(state.returnTo!), set(at), { op: "br", depth: 1 }]),
              ),
              ...completes,
            ],
          },
        ]
      : completes;
  return {
    scratch: [{ name: "at", type: { kind: "i32" } }],
    bind({ scratch: [at], reason }) {
      return {
        cell: { read: [get(at)], write: (id) => [constant(id), set(at)] },
        prologue: [
          get(0),
          field(0),
          set(at),
          ...when(at, EXECUTING, [...r.typeError.message, call(r.typeError.construct), throwTag]),
          // `return(v)` completes, (#8137) unless it is delivered inside a `finally`, whose return entry runs it first.
          ...when(1, RETURN, returning(at, [...enter(COMPLETED), ...done(get(2))])),
          ...when(at, COMPLETED, [...when(1, THROW_MODE, [get(2), throwTag]), ...done(call(undefinedValue))]),
          get(0),
          get(2),
          store(1),
          get(0),
          get(1),
          store(2),
          // A throw is delivered at the resumed state, through the shared rejected-resume check.
          ...when(1, THROW_MODE, [get(0), get(2), store(4)]),
          ...enter(EXECUTING),
        ],
        reject: [...enter(COMPLETED), get(reason), throwTag],
        catches: [],
        suspend(term, e, park) {
          term.yielded(e);
          const completion = term.delegated ? STEP_COMPLETION.delegated : STEP_COMPLETION.yielded;
          e.body.push(...park, constant(completion), { op: "return" });
        },
        resolve(value, e) {
          e.body.push(...enter(COMPLETED));
          value(e);
          e.body.push(constant(STEP_COMPLETION.completed), { op: "return" });
        },
      };
    },
  };
}

/**
 * Emit the generator factory, resume and step into detached outputs. The factory runs state 0, the parameter
 * prologue, up to the start suspend, so a prologue throw leaves the factory, and (#8038) answers the realm's
 * generator object over the frame, which resumes it through the step, linked to the `prototype` of the function object
 * the start suspend hands out.
 */
export function emitPreparedGeneratorFrame(
  plan: PreparedFramePlan<PreparedFrameYield>,
  r: PreparedGeneratorFrameResources,
): PreparedGeneratorFrameOutput {
  const undefinedValue = preflightGeneratorFrame(plan, r);
  const bound = bindGenerator(r);
  const { call, functionIndex } = bound;
  const resume = emitFrameDispatch(plan, r, bound, 3, generatorFrameKind(plan, r, bound, undefinedValue));
  const frame = plan.values.filter((v) => v.param !== undefined).length;
  const output: PreparedGeneratorFrameOutput = {
    entry: {
      locals: [{ name: "frame", type: { kind: "ref", typeIdx: bound.frame } }],
      body: [
        ...newFrame(plan, r, bound.frame, new Map()),
        set(frame),
        get(frame),
        constant(NEXT),
        { op: "value.null" },
        call(r.resume),
        // The start suspend hands out the generator's function object.
        { op: "drop" },
        get(frame),
        { op: "function.value", function: functionIndex(r.step) },
        call(r.createGenerator),
      ],
    },
    resume: {
      locals: resume.locals,
      body: [...resume.body, { op: "unreachable" }],
    },
    step: {
      locals: [],
      body: [get(0), { op: "object.as", type: bound.frame }, get(1), get(2), call(r.resume)],
    },
  };
  assertEmissionUnchanged(r, bound, () => {
    preflightGeneratorFrame(plan, r);
    return bindGenerator(r);
  });
  return output;
}
