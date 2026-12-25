// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// ─── (#2958) standalone/WASI unhandled-rejection tracking ───────────────────
//
// A native `$Promise` that settles REJECTED with no reaction attached is a
// silent failure in standalone/WASI mode (host mode inherits the JS host's
// HostPromiseRejectionTracker; standalone had nothing — the program exited 0
// with the error swallowed). This mirrors Node's default: at PROGRAM EXIT (the
// `_start` tail, after the microtask/event-loop drain), report every still-
// unhandled rejection to stderr and `proc_exit(1)`.
//
// Mechanism (self-contained; adds no tracking-specific field to the `$Promise`
// struct, so Promise construction does not depend on this substrate):
//   - an intrusive singly-linked list of `$__unhandled_node` records, prepended
//     (O(1)) whenever a promise rejects with a null callback list — both at the
//     direct `Promise.reject(x)` mint (`emitStandalonePromiseReject`) and at the
//     `__promise_reject` settle of a previously-pending promise (which is the
//     funnel for async-fn rejections, executor `reject`, `.then`-chain rejection
//     propagation, combinator rejections and resolve-value adoption rejects);
//   - a later `.then/.catch` on an already-rejected receiver marks the matching
//     node handled (`__mark_rejection_handled`), so the reporter skips it —
//     which also silences a same-turn late attach, since the report is deferred
//     to program exit.
// The whole substrate is `ctx.wasi`-gated; a non-wasi build never registers it.
//
// Extracted from async-scheduler.ts (#3102 LOC-budget) — the inline hooks that
// call into this substrate (settle-body note, `.then`/`.finally` mark, `await`
// and combinator mark) stay beside the machinery they patch in async-scheduler /
// async-frame / promise-combinators; only the standalone helper family lives here.

import type { Instr } from "../ir/types.js";
import { buildNoteUnhandledRejection as buildUnhandledRejectionInstructions } from "../runtime/wasmgc/promise/settlement-bodies.js";
import type { CodegenContext } from "./context/types.js";
import { addFuncType } from "./registry/types.js";
import { definedFuncAt, mintDefinedFunc, pushDefinedFunc } from "./func-space.js";
import {
  getOrInitState,
  getOrRegisterPromiseType,
  type AsyncSchedulerState,
  type CodegenContextWithScheduler,
} from "./async-scheduler.js";
import { gcFragment, neutralToGc } from "../wasm/physical/neutral-to-gc.js";

/**
 * (#2958) Idempotently register the unhandled-rejection tracking substrate:
 * the `$__unhandled_node` struct type, the `__unhandled_head` list-head global,
 * and the `__mark_rejection_handled(p eqref)` helper. No-op unless `ctx.wasi`
 * (the native `$Promise` carrier is wasi-gated). Must run BEFORE any
 * `buildPromiseSettleBody` call so the settle body can read the head global idx.
 */
export function ensureUnhandledRejectionTracking(ctx: CodegenContext): void {
  const state = getOrInitState(ctx as CodegenContextWithScheduler);
  if (!ctx.wasi) return;
  if (state.unhandledHeadGlobalIdx !== -1) return; // already registered

  // $__unhandled_node { promise (ref null eq), next externref, handled i32 (mut) }.
  // `promise` is stored as `eqref` so the mark-handled walk can `ref.eq`-compare
  // it against the receiver promise; `next` rides an externref (the existing
  // $PromiseCallback pattern — avoids a self-referential type def); `handled`
  // starts 0 and flips to 1 when a reaction is later attached.
  const nodeTypeIdx = ctx.mod.types.length;
  ctx.mod.types.push({
    kind: "struct",
    name: "$__unhandled_node",
    fields: [
      { name: "promise", type: { kind: "eqref" }, mutable: false },
      { name: "next", type: { kind: "externref" }, mutable: false },
      { name: "handled", type: { kind: "i32" }, mutable: true },
    ],
  });
  ctx.structMap.set("$__unhandled_node", nodeTypeIdx);
  ctx.typeIdxToStructName.set(nodeTypeIdx, "$__unhandled_node");
  ctx.structFields.set("$__unhandled_node", [
    { name: "promise", type: { kind: "eqref" as const }, mutable: false },
    { name: "next", type: { kind: "externref" as const }, mutable: false },
    { name: "handled", type: { kind: "i32" as const }, mutable: true },
  ]);
  state.unhandledNodeTypeIdx = nodeTypeIdx;

  // Global list head (externref → the most-recently-prepended node, or null).
  const headGlobalIdx = ctx.numImportGlobals + ctx.mod.globals.length;
  ctx.mod.globals.push({
    name: "__unhandled_head",
    type: { kind: "externref" },
    mutable: true,
    init: [{ op: "ref.null.extern" }],
  });
  state.unhandledHeadGlobalIdx = headGlobalIdx;

  // __mark_rejection_handled(p eqref): walk the list; the (single) node whose
  // `promise` is ref-identical to `p` gets `handled = 1`, then stop.
  const markTypeIdx = addFuncType(ctx, [{ kind: "eqref" }], [], "$__mark_rejection_handled_type");
  const markFuncIdx = mintDefinedFunc(ctx);
  const CUR = 1; // local: current node as externref
  const NODE = 2; // local: current node cast to (ref $__unhandled_node)
  pushDefinedFunc(ctx, markFuncIdx, {
    name: "__mark_rejection_handled",
    typeIdx: markTypeIdx,
    locals: [
      { name: "$cur", type: { kind: "externref" } },
      { name: "$node", type: { kind: "ref", typeIdx: nodeTypeIdx } },
    ],
    body: [
      { op: "global.get", index: headGlobalIdx },
      { op: "local.set", index: CUR },
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          {
            op: "loop",
            blockType: { kind: "empty" },
            body: [
              { op: "local.get", index: CUR },
              { op: "ref.is_null" },
              { op: "br_if", depth: 1 },
              { op: "local.get", index: CUR },
              { op: "any.convert_extern" },
              { op: "ref.cast", typeIdx: nodeTypeIdx },
              { op: "local.set", index: NODE },
              // if ref.eq(node.promise, p): node.handled = 1; break.
              { op: "local.get", index: NODE },
              { op: "struct.get", typeIdx: nodeTypeIdx, fieldIdx: 0 },
              { op: "local.get", index: 0 },
              { op: "ref.eq" },
              {
                op: "if",
                blockType: { kind: "empty" },
                then: [
                  { op: "local.get", index: NODE },
                  { op: "i32.const", value: 1 },
                  { op: "struct.set", typeIdx: nodeTypeIdx, fieldIdx: 2 },
                  { op: "br", depth: 2 },
                ],
              },
              // cur = node.next
              { op: "local.get", index: NODE },
              { op: "struct.get", typeIdx: nodeTypeIdx, fieldIdx: 1 },
              { op: "local.set", index: CUR },
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
    ],
    exported: false,
  });
  ctx.funcMap.set("__mark_rejection_handled", markFuncIdx);
  state.markRejectionHandledFuncIdx = markFuncIdx;

  state.reportUnhandledFuncIdx = mintDefinedFunc(ctx);
  pushDefinedFunc(ctx, state.reportUnhandledFuncIdx, {
    name: "__report_unhandled_rejections",
    typeIdx: addFuncType(ctx, [], [], "$__report_unhandled_rejections_type"),
    locals: [
      { name: "$cur", type: { kind: "externref" } },
      { name: "$node", type: { kind: "ref", typeIdx: nodeTypeIdx } },
      { name: "$oldest", type: { kind: "externref" } },
    ],
    body: [],
    exported: false,
  });
}

/**
 * (#2958) Emit `__note_unhandled_rejection`-equivalent inline instructions that
 * prepend `promiseInstrs`' value (which MUST leave a `(ref $Promise)` /
 * eqref-compatible value on the stack) onto `__unhandled_head`. Returns [] when
 * tracking is inactive (non-wasi). The value is consumed (not left on stack).
 */
export function buildNoteUnhandledRejection(state: AsyncSchedulerState, promiseOnStack: Instr[]): Instr[] {
  return neutralToGc(buildUnhandledRejectionInstructions(state, gcFragment(promiseOnStack)));
}

/**
 * (#2958) Fills `__report_unhandled_rejections()`, which the event loop calls whenever the microtask queue has run
 * empty: the oldest rejection that nothing handles ends the program with its reason on stderr and exit code 1, as in
 * node. Runs from `addWasiStartExport`, once the imports have their final indices. The function stays empty in a module
 * without a way to write or to exit.
 */
export function fillUnhandledRejectionReporter(ctx: CodegenContext): void {
  const state = getOrInitState(ctx as CodegenContextWithScheduler);
  if (state.reportUnhandledFuncIdx < 0 || ctx.wasiProcExitIdx < 0) return;
  // Need a stderr write path: direct fd_write import, or the node:fs writeSync shim.
  if (ctx.linkNodeShims ? ctx.nodeFsWriteSyncIdx < 0 : ctx.wasiFdWriteIdx < 0) return;
  const reporter = definedFuncAt(ctx, state.reportUnhandledFuncIdx);
  if (reporter === undefined) return;

  const nodeTypeIdx = state.unhandledNodeTypeIdx;
  const promiseTypeIdx = getOrRegisterPromiseType(ctx);
  const CUR = 0;
  const NODE = 1;
  const OLDEST = 2;
  const promise: Instr[] = [
    { op: "local.get", index: NODE },
    { op: "struct.get", typeIdx: nodeTypeIdx, fieldIdx: 0 },
    { op: "ref.cast", typeIdx: promiseTypeIdx },
  ];
  const printReasonIdx = ctx.funcMap.get("__wasi_start_print_exn");
  reporter.body = [
    // The list starts with the newest one.
    { op: "global.get", index: state.unhandledHeadGlobalIdx },
    { op: "local.set", index: CUR },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: CUR },
            { op: "ref.is_null" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: CUR },
            { op: "any.convert_extern" },
            { op: "ref.cast", typeIdx: nodeTypeIdx },
            { op: "local.tee", index: NODE },
            { op: "struct.get", typeIdx: nodeTypeIdx, fieldIdx: 2 },
            // An `await` marks the promise itself.
            ...promise,
            { op: "struct.get", typeIdx: promiseTypeIdx, fieldIdx: 4 },
            { op: "i32.or" },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: CUR },
                { op: "local.set", index: OLDEST },
              ],
            },
            { op: "local.get", index: NODE },
            { op: "struct.get", typeIdx: nodeTypeIdx, fieldIdx: 1 },
            { op: "local.set", index: CUR },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "ref.null.extern" },
    { op: "global.set", index: state.unhandledHeadGlobalIdx },
    { op: "local.get", index: OLDEST },
    { op: "ref.is_null" },
    { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
    ...writeConstantToStderr(ctx, `Unhandled promise rejection${printReasonIdx === undefined ? "\n" : ": "}`),
    ...(printReasonIdx === undefined
      ? []
      : ([
          { op: "local.get", index: OLDEST },
          { op: "any.convert_extern" },
          { op: "ref.cast", typeIdx: nodeTypeIdx },
          { op: "local.set", index: NODE },
          ...promise,
          { op: "struct.get", typeIdx: promiseTypeIdx, fieldIdx: 1 },
          { op: "call", funcIdx: printReasonIdx },
        ] satisfies Instr[])),
    { op: "i32.const", value: 1 },
    { op: "call", funcIdx: ctx.wasiProcExitIdx },
    { op: "unreachable" },
  ];
}

/** Writes `text` from a data segment of its own (page 0, from offset 1024: clear of the iovec scratch at 0..8). */
function writeConstantToStderr(ctx: CodegenContext, text: string): Instr[] {
  const bytes = new TextEncoder().encode(text);
  const offset = Math.max(1024, ...ctx.mod.dataSegments.map((segment) => segment.offset + segment.bytes.length));
  ctx.mod.dataSegments.push({ offset, bytes });
  if (ctx.linkNodeShims) {
    return [
      { op: "i32.const", value: 2 },
      { op: "i32.const", value: offset },
      { op: "i32.const", value: bytes.length },
      { op: "call", funcIdx: ctx.nodeFsWriteSyncIdx },
      { op: "drop" },
    ];
  }
  return [
    { op: "i32.const", value: 0 },
    { op: "i32.const", value: offset },
    { op: "i32.store", align: 2, offset: 0 },
    { op: "i32.const", value: 4 },
    { op: "i32.const", value: bytes.length },
    { op: "i32.store", align: 2, offset: 0 },
    { op: "i32.const", value: 2 }, // fd = stderr
    { op: "i32.const", value: 0 }, // iovs ptr
    { op: "i32.const", value: 1 }, // iovs len
    { op: "i32.const", value: 8 }, // nwritten ptr
    { op: "call", funcIdx: ctx.wasiFdWriteIdx },
    { op: "drop" },
  ];
}
