// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { INTL_IMPORTS } from "../shared/contracts/direct-intl.js";

// Construct in the host realm at the original declaration, once per instance.
// The only serialized data is the static configuration, never a method argument.
function formatter<T>(ctor: new (locales?: string | string[], options?: object) => T) {
  return (config: string) => {
    const [locales, options] = JSON.parse(config);
    return new ctor(locales, options);
  };
}
export function intlImports() {
  return {
    Intl_NumberFormat: formatter(Intl.NumberFormat),
    Intl_DateTimeFormat: formatter(Intl.DateTimeFormat),
    Intl_Collator: formatter(Intl.Collator),
    Intl_NumberFormat_format: (f: Intl.NumberFormat, n: number) => f.format(n),
    Intl_DateTimeFormat_format: (f: Intl.DateTimeFormat, n: number) => f.format(n),
    Intl_Collator_compare: (f: Intl.Collator, a: string, b: string) => f.compare(a, b),
  } satisfies Record<keyof typeof INTL_IMPORTS, Function>;
}
