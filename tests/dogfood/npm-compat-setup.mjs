// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Installs any package of the npm compatibility report.
import { setupNpmCompatCatalogPackage } from "./npm-compat-catalog.mjs";
import { hasPopularEntry, setupPopular } from "./popular/setup.mjs";
import { setupAcorn } from "./setup-acorn.mjs";
import { setupClsx } from "./setup-clsx.mjs";
import { setupCookie } from "./setup-cookie.mjs";
import { setupEslint } from "./setup-eslint.mjs";
import { setupMarked } from "./setup-marked.mjs";
import { setupPrettier } from "./setup-prettier.mjs";
import { setupReact } from "./setup-react.mjs";

const OWN_SETUP = {
  acorn: setupAcorn,
  clsx: setupClsx,
  cookie: setupCookie,
  eslint: setupEslint,
  marked: setupMarked,
  prettier: setupPrettier,
  react: setupReact,
};

export function setupNpmCompatPackage(name) {
  if (Object.hasOwn(OWN_SETUP, name)) return OWN_SETUP[name]();
  return hasPopularEntry(name) ? setupPopular(name) : setupNpmCompatCatalogPackage(name);
}
