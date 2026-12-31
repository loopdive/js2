// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7274) The closed native ArrayBuffer / DataView surface a host-free lane
 * lowers through the IR, as ONE node-identity plan that the selector and
 * from-ast both consult (the #2135 rule; the shape of #4576's DOM plan).
 *
 * The values are the lane's native objects — a `$__vec_i32_byte` buffer (or
 * its `$__resizable_ab` subtype) and a `$__dv_window` view — carried as
 * `extern<ArrayBuffer>` / `extern<DataView>`, i.e. the same `externref`
 * legacy stores in a script var's `__mod_` slot. Every operation lowers to a
 * direct call of one externref-ABI adapter over legacy's own emitters
 * (`codegen/buffers/ir-native-buffer.ts`), never to dynamic member dispatch
 * (#7261). The admission table is `native-buffer-operands.ts`.
 *
 * The plan certifies:
 *  - a construction the table admits, whose DataView buffer operand is a
 *    certified ArrayBuffer;
 *  - a top-level script `var` every write of which is a certified producer of
 *    one class (a construction, or an ArrayBuffer `slice` result);
 *  - on a certified receiver (a producer, or such a var read in module-init
 *    after its declaration), the table's getters and calls.
 * A handle-producing operation is certified only where the plan itself
 * consumes the handle (see `planBufferOperations`). Anything else is not in
 * the plan and keeps its current route.
 */
import { ts } from "../../ts-api.js";
import {
  type IrNativeBufferClass,
  type IrNativeBufferConstruct,
  type IrNativeBufferCallMember,
  type IrNativeBufferGetMember,
} from "./native-buffer-operands.js";

export type { IrNativeBufferClass } from "./native-buffer-operands.js";

export type IrNativeBufferOperation =
  | IrNativeBufferConstruct
  | {
      readonly kind: "get";
      readonly member: IrNativeBufferGetMember;
      readonly receiver: ts.Expression;
      readonly receiverClass: IrNativeBufferClass;
    }
  | {
      readonly kind: "call";
      readonly member: IrNativeBufferCallMember;
      readonly receiver: ts.Expression;
      readonly receiverClass: IrNativeBufferClass;
      readonly args: readonly ts.Expression[];
    };
