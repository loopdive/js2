// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A key of which the source tells all the names it can be: the access tries one after the other. */
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

/** `name` as a key that is a constant to its access. */
export const namedKey = (builder: IrFunctionBuilder, name: string): IrValueId =>
  builder.emitBox(builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String));

const isNamed = (builder: IrFunctionBuilder, key: IrValueId, name: string): IrValueId =>
  builder.emitDynEq(key, namedKey(builder, name), { loose: false, negate: false });

/**
 * What `read` gives for the one of `names` that `key` is, and (#10751) `otherwise` for another key. Without `otherwise`
 * the last name needs no test.
 */
export function readNamed(
  builder: IrFunctionBuilder,
  key: IrValueId,
  [name, ...others]: readonly string[],
  read: (name: string) => IrValueId,
  otherwise?: () => IrValueId,
): IrValueId {
  if (name === undefined) return otherwise!();
  if (others.length === 0 && !otherwise) return read(name);
  return builder.emitIfElseValue(
    isNamed(builder, key, name),
    () => read(name),
    () => readNamed(builder, key, others, read, otherwise),
    irDynamic(),
  );
}

/** Runs `store` for the one of `names` that `key` is, and `otherwise` for another key. */
export function storeNamed(
  builder: IrFunctionBuilder,
  key: IrValueId,
  [name, ...others]: readonly string[],
  store: (name: string) => void,
  otherwise: () => void,
): void {
  if (name === undefined) {
    otherwise();
    return;
  }
  const cond = isNamed(builder, key, name);
  const then = builder.collectBodyInstrs(() => store(name));
  builder.emitIfStmt({
    cond,
    then,
    else: builder.collectBodyInstrs(() => storeNamed(builder, key, others, store, otherwise)),
  });
}
