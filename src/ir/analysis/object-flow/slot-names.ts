// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8948) Which names of properties a struct can keep in a slot.

/** Of all names, few start like a number, `NaN` and `Infinity` among them. */
const STARTS_AS_NUMBER = /^[-0-9IN]/;

/** The name of a property that a number spells. */
export const isIndexName = (name: string): boolean => STARTS_AS_NUMBER.test(name) && String(Number(name)) === name;

/** Whether a struct can keep a property of that name in a slot. */
export const canNameSlot = (name: string): boolean => name !== "__proto__" && !isIndexName(name);
