// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The ES base sub-libs shared by BOTH the web (DOM) and node (DOM-free)
 * composites. We list the sub-files (e.g. lib.es2015.collection.d.ts) rather
 * than the umbrella files (lib.es2015.d.ts) because umbrella files only contain
 * /// <reference lib="..."> directives which are NOT resolved when the content
 * is concatenated into a single source file.
 */
export const ES_BASE_LIB_NAMES = [
  // ES5 base
  "lib.es5.d.ts",
  // ES2015 sub-libs (from lib.es2015.d.ts references)
  "lib.es2015.core.d.ts",
  "lib.es2015.collection.d.ts",
  "lib.es2015.generator.d.ts",
  "lib.es2015.iterable.d.ts",
  "lib.es2015.promise.d.ts",
  "lib.es2015.proxy.d.ts",
  "lib.es2015.reflect.d.ts",
  "lib.es2015.symbol.d.ts",
  "lib.es2015.symbol.wellknown.d.ts",
  // ES2016
  "lib.es2016.array.include.d.ts",
  "lib.es2016.intl.d.ts",
  // ES2017
  "lib.es2017.object.d.ts",
  "lib.es2017.string.d.ts",
  "lib.es2017.intl.d.ts",
  "lib.es2017.typedarrays.d.ts",
  "lib.es2017.date.d.ts",
  "lib.es2017.sharedmemory.d.ts",
  // ES2018
  "lib.es2018.asyncgenerator.d.ts",
  "lib.es2018.asynciterable.d.ts",
  "lib.es2018.intl.d.ts",
  "lib.es2018.promise.d.ts",
  "lib.es2018.regexp.d.ts",
  // ES2019
  "lib.es2019.array.d.ts",
  "lib.es2019.intl.d.ts",
  "lib.es2019.object.d.ts",
  "lib.es2019.string.d.ts",
  "lib.es2019.symbol.d.ts",
  // ES2020
  "lib.es2020.bigint.d.ts",
  "lib.es2020.date.d.ts",
  "lib.es2020.intl.d.ts",
  "lib.es2020.number.d.ts",
  "lib.es2020.promise.d.ts",
  "lib.es2020.sharedmemory.d.ts",
  "lib.es2020.string.d.ts",
  "lib.es2020.symbol.wellknown.d.ts",
  // ES2021
  "lib.es2021.intl.d.ts",
  "lib.es2021.promise.d.ts",
  "lib.es2021.string.d.ts",
  "lib.es2021.weakref.d.ts",
  // ES2022
  "lib.es2022.array.d.ts",
  "lib.es2022.error.d.ts",
  "lib.es2022.intl.d.ts",
  "lib.es2022.object.d.ts",
  "lib.es2022.regexp.d.ts",
  "lib.es2022.string.d.ts",
  // ES2023
  "lib.es2023.array.d.ts",
  "lib.es2023.collection.d.ts",
  "lib.es2023.intl.d.ts",
  // ES2024
  // ArrayBuffer resize/transfer + maxByteLength/resizable/detached. Keeping the
  // checker aware of these built-ins is semantic, not merely diagnostic: the
  // return type of `buffer.transfer()` must remain ArrayBuffer so downstream
  // native buffer getters and TypedArray-on-buffer construction stay on their
  // canonical typed paths instead of widening to the generic `any` MOP.
  "lib.es2024.arraybuffer.d.ts",
  "lib.es2024.collection.d.ts",
  // ES2024 String.prototype.isWellFormed / toWellFormed (#3068) — required so
  // the checker types these methods' results as boolean/string (else `X === y`
  // on an `any` result silently picks reference equality).
  "lib.es2024.string.d.ts",
  // ESNext — Set methods (union, intersection, difference, etc.)
  "lib.esnext.collection.d.ts",
  // ESNext — DisposableStack / AsyncDisposableStack (#1036)
  "lib.esnext.disposable.d.ts",
];
