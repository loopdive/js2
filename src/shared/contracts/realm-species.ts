// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8108) The realm constructors with a `get [Symbol.species]` accessor, whose getter returns its `this` value
 * (§23.1.2.5, §25.1.5.3, §24.1.2.2, §27.2.4.8, §22.2.5.2, §24.2.2.2, §23.2.2.4, §25.2.4.2),
 * and each getter's catalog id.
 */
export const SPECIES_CONSTRUCTORS = Object.freeze([
  "Array",
  "ArrayBuffer",
  "Map",
  "Promise",
  "RegExp",
  "Set",
  "TypedArray",
  "SharedArrayBuffer",
] as const);
export type SpeciesConstructor = (typeof SPECIES_CONSTRUCTORS)[number];

/** The catalog id of `name`'s `get [Symbol.species]`. */
export const speciesGetterId = (name: SpeciesConstructor): string => `%get ${name}[@@species]%`;
