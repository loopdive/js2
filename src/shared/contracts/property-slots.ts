// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#9698) The name of the field that holds a property in the struct of a class of the program. The fields of all other
 * structs, such as a header's or an entry's of a property table, have names without a dot at the start.
 */
export const propertySlot = (key: string): string => `.${key}`;
export const isPropertySlot = (field: string): boolean => field.startsWith(".");
