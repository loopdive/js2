// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7335 (lever D) — the uses proof for #7280's dynamic-home carrier: a script
 * `var o = {}` (or, #7341, `new Object()`) on the dynamic module slot that legacy keeps as an open
 * `$Object` (`isDynamicHomeOpenCarrier` in `select.ts`, the one initializer
 * admission). #7280 lets every use read the binding through the ordinary
 * dynamic arms. Two arms here need more:
 *   - a U1 define on the binding from any unit;
 *   - `o.hasOwnProperty(k)` / `o.propertyIsEnumerable(k)` through the
 *     `dyn.own_property` provider, which ignores an own method a program
 *     installed.
 * Both stand only on a binding that holds that one object throughout, with
 * every reference a consumer that cannot hand it to code that installs one
 * (`openObjectPolicy`). An allow-list, because a deny-list of the uses that
 * escape has to anticipate every spelling of them.
 */

import type { OwnPropertyTest } from "../nodes.js";

/** The `Object.prototype` own-property tests a dynamic-home open object answers through `dyn.own_property`. */
export type OwnPropertyMethod = OwnPropertyTest;
