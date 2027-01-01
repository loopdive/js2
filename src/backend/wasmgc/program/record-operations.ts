// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import {
  nativeJsonParserObjects,
  nativeJsonWriterObjects,
  type NativeSourceObjectFeature,
} from "../resources/native-source-objects.js";
import type { NativeRealmReservations, RealmKernel } from "./native-realm.js";
import type { RecordOperations } from "./receiver-layout-bodies.js";

/** What the passes of compact and wide records change so that the realm's operations know objects with fixed fields. */
export function recordOperations(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  k: RealmKernel,
  index: (feature: NativeSourceObjectFeature) => number | undefined,
): RecordOperations | undefined {
  const { values, dynamicValues: dynamic } = pack.strings.number ?? {};
  if (!values) return undefined;
  const constructible = index("js.object.is-constructor");
  const construction =
    constructible !== undefined && dynamic?.isFunction && dynamic.isString && dynamic.isUndefined
      ? {
          constructible,
          closureLayout: index("js.object.has-source-closure-layout"),
          isOrdinary: index("js.object.is-ordinary-carrier"),
          isProxy: index("js.object.is-proxy"),
          isFunction: tx.physicalIndex(dynamic.isFunction),
          isUndefined: tx.physicalIndex(dynamic.isUndefined),
          primitive: new Set(
            tx.physicalIndices([dynamic.isString, values.functions.isNumber, k.booleans.isBoolean, k.bigints.isBigInt]),
          ),
        }
      : undefined;
  const parser = nativeJsonParserObjects(tx, k.sourceObjects);
  const writer = nativeJsonWriterObjects(tx, k.sourceObjects);
  return {
    create: index("js.object.create-with-prototype"),
    set: index("js.object.set"),
    construction,
    parser: parser && {
      create: tx.physicalIndex(parser.create),
      define: tx.physicalIndex(parser.define),
      readObjectPrototype: tx.physicalIndex(k.kernel.functions.objectPrototype),
    },
    jsonWriter: writer && {
      object: tx.physicalIndex(writer.object),
      close: tx.physicalIndex(writer.close),
      readObjectPrototype: tx.physicalIndex(k.kernel.functions.objectPrototype),
      quotedKey: tx.physicalIndex(writer.quotedKey),
      nameType: pack.strings.strings.layout.nativeStrTypeIdx,
      memberName: tx.physicalIndex(writer.memberName),
      memberValue: tx.physicalIndex(writer.memberValue),
    },
    copy: index("js.object.try-copy-own-data"),
    copyFour: index("js.object.try-copy-four-own-data"),
    replace: index("js.object.try-replace-data-pair"),
    fieldRead: index("js.object.try-element-field-read"),
    ownWrite: index("js.object.try-write-own-data"),
    define: index("js.object.define-element-data"),
    undefinedGlobal: tx.physicalIndex(values.globals.undefined),
  };
}
