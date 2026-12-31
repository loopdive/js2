// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the data in FormatJS's published packages, the folder `packages` (`node_modules/@formatjs`). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

/** The argument with which a published data file registers itself. */
export function registered(file) {
  const context = createContext({});
  runInContext(
    `var got; const take = (data) => { got = data; };
     globalThis.Intl = new Proxy({}, { has: () => true, get: () => ({ __addLocaleData: take, __addCalendarLocaleData: take, __addTZData: take }) });`,
    context,
  );
  runInContext(readFileSync(file, "utf8"), context);
  return context.got;
}

/** The names and patterns that `locale` has for `calendar`: `{ data, formats }`. */
export const calendarLocaleData = (packages, calendar, locale) =>
  registered(join(packages, `intl-datetimeformat-calendar-${calendar}/locale-data/${locale}.js`));

export const localeData = (packages, name, locale) =>
  registered(join(packages, `intl-${name}/locale-data/${locale}.js`)).data;

/** The constant `name` of a generated table that the bundle of the package `owner` has in it. */
export function bundledTable(packages, owner, name) {
  const text = readFileSync(join(packages, owner, "index.js"), "utf8");
  const start = text.indexOf(`const ${name} = {`);
  const end = text.indexOf("\n};\n", start);
  if (start < 0 || end < 0) throw new Error(`${owner} has no table ${name}`);
  return runInContext(`(${text.slice(text.indexOf("{", start), end)}\n})`, createContext({}));
}
