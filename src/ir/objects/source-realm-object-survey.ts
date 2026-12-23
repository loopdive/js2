// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Which of the realm's plain objects (`Math`, `JSON`, `Reflect`, …) a Prepared program's source reads, and what the
// members it may reach through them need (`programObjects`).
import { ts } from "../../ts-api.js";
import { occurrenceIsWriteTarget, outermostParenthesized } from "../../shared/binding-writes.js";
import { REALM_OBJECT_ROWS, type RealmFamily, type RealmObject } from "../program/builtin-prototype-keys.js";
import { ownKeyListOf } from "../runtime/contracts/manifest.js";
import { isCallSpread } from "./source-iteration-survey.js";
import { DESCRIPTORS_READ } from "./source-method-name-survey.js";

/** The realm object a name reads, and the member read off it. */
interface RealmObjectRead {
  readonly object?: RealmObject;
  readonly member?: string;
}

/** Whether `read` names a member of `family` that `reaches` holds for, or reads its object as a value, which may reach any. */
export const mayReadMember = (
  read: RealmObjectRead | undefined,
  family: RealmObject["family"],
  reaches: (member: string) => boolean,
): boolean => read?.object?.family === family && (read.member === undefined || reaches(read.member));

/** `readsAll`: the program may read each of the objects as a value. */
export function realmObjectSurvey(readsAll: boolean) {
  const objects = new Set<RealmObject>(readsAll ? REALM_OBJECT_ROWS : []);
  let parsesJson = readsAll;
  let argumentLists = readsAll;
  let listsOwnKeys = false;
  let mathOwnProperties = readsAll;
  return {
    /** `read`: what `node` reads, where it is a name of the realm's. */
    note(node: ts.Node, read: RealmObjectRead | undefined) {
      // (#7979) Reflect.apply and Reflect.construct read their argument list through the built-in caller; a Reflect read
      // as a value may reach either.
      argumentLists ||=
        isCallSpread(node) || mayReadMember(read, "reflect", (member) => member === "apply" || member === "construct");
      if (read?.object === undefined) return;
      objects.add(read.object);
      parsesJson ||=
        mayReadMember(read, "json", (member) => member === "parse") &&
        !ts.isTypeOfExpression(outermostParenthesized(node as ts.Identifier).parent);
      // (#8005) Reflect.ownKeys answers a realm array, (#8547) which holds a built-in's well-known symbols as values.
      listsOwnKeys ||= mayReadMember(read, "reflect", (member) => ownKeyListOf("Reflect", member) !== undefined);
      // A reference to the pristine singleton needs its ordinary shape when it escapes, a different
      // property is observed, or the direct pow member is replaced.
      mathOwnProperties ||=
        read.object.family === "math" && (read.member !== "pow" || occurrenceIsWriteTarget(node.parent));
    },
    /** (#8651) `name`: a static of `Object` the program calls or reads; one walks a built-in's own keys. */
    noteObjectStatic(name: string | undefined) {
      listsOwnKeys ||= name === DESCRIPTORS_READ;
    },
    reserve(families: Set<RealmFamily>, memberNames: ReadonlySet<string>) {
      if (listsOwnKeys) families.add("array").add("symbol");
      for (const { family, modelled } of objects)
        if (modelled === undefined || modelled.some((name) => memberNames.has(name))) families.add(family);
      return { parsesJson, argumentLists, listsOwnKeys, mathOwnProperties };
    },
  };
}
