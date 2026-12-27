// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { STRING_KEY_LISTS } from "../resources/native-realm-arrays.js";

/** What the objects of a realm must do beyond storing properties, each for the features of the program that ask it. */
const ASKED_BY = {
  makesRealms: ["js.object.create-realm"],
  completeOwnNames: ["js.object.own-names"],
  completeOwnKeys: [
    "js.object.set-integrity",
    "js.object.test-integrity",
    "js.object.own-symbols",
    "js.object.own-keys",
  ],
  listsStringKeys: STRING_KEY_LISTS,
  setsIntegrity: ["js.object.set-integrity"],
  nonExtensibleObjects: [
    "js.object.prevent-extensions",
    "js.object.set-integrity",
    "js.object.create-raw-json",
    "js.object.freeze-built-ins",
  ],
  forInKeys: ["js.object.for-in-keys"],
  moduleBindings: ["js.object.bind-export"],
  brandsBuiltIns: ["js.object.finds-built-in"],
  freezesBuiltIns: ["js.object.freeze-built-ins"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export const objectModes = (features: readonly string[]): { readonly [Mode in keyof typeof ASKED_BY]?: true } =>
  Object.fromEntries(
    Object.entries(ASKED_BY)
      .filter(([, asking]) => asking.some((feature) => features.includes(feature)))
      .map(([mode]) => [mode, true]),
  );
