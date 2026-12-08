# Prepared census, ES5 + 2,000-file sample (2026-12-07)

- **Tree:** main `2f3b1b62` (2026-12-07 12:11 UTC).
- **Population:** the 9,174 ES5 files (`scripts/ir-census/es5-files.mts`, seed 7106) plus 2,000 non-ES5 files: every
  non-`_FIXTURE` `test262/test/**.js` minus the ES5 list (44,401), shuffled with the same seeded mulberry32 Fisher-Yates
  (seed 7106), first 2,000.
- **Method:** `npx tsx scripts/ir-census/prepared-census.mts --files <list> --out <fresh jsonl> --harness real --jobs 4
  --tree .`, which compiles through `src/test262/test262-prepared-entry.ts` (prepared-program-required) and runs
  `__module_init`. The out file must not exist beforehand: the tool resumes from one.
- **Counting:**
  - The Prepared path stops at its first gap, so each failing file is counted once, under that gap: the refusal for a
    compile error, and the fired abort or trap frame for a run-time failure.
  - "Single" applies only to run-time aborts: the fired abort is the file's only compiled abort site
    (`requiredPreparedAbortBodies`). The harness's assert-message `JSON` site is ignored, since it fires only after an
    assertion has already failed.
  - Single is not measurable for compile refusals.

## Totals

| | pass | fail | compile error | crash | skip (negative) |
|---|---|---|---|---|---|
| ES5 (9,174) | 5,919 (67.9 % of 8,717) | 1,167 | 1,573 | 58 | 457 |
| sample (2,000) | 138 | 216 | 1,428 | 15 | 203 |

## Top 15 first-gap buckets (ES5 + 2,000 sample)

| # | label | files (ES5) | single-blocker | example | owner |
|---|---|---|---|---|---|
| 1 | refuse `body-shape-rejected`: identifier "X" not in scope, X a built-in global (Temporal 156, Intl 79, JSON 75, Symbol 47) | 489 (158) | n/a | intl402/NumberFormat/prototype/format/builtin.js | #7350 |
| 2 | trap `native-realm:…:builtins:unmodelled:%X%` (Date.prototype 112, GlobalObject 77, RegExp.prototype 68, Math 36, Object 16) | 322 (282) | n/a (trap, no recorded site) | built-ins/Boolean/prototype/toString/S15.6.4.2_A2_T3.js | #7739 for %RegExp.prototype% only; rest none |
| 3 | refuse `type-resolution-unsupported`: dynamic operation Object.X has no Prepared intrinsic (#7350 B3bc) (isExtensible 68, preventExtensions 58, getPrototypeOf 46, freeze 44) | 289 (275) | n/a | built-ins/Object/isExtensible/15.2.3.13-2-26.js | #7350 |
| 4 | abort "call through a value of a built-in the realm cannot call" (`__realm_builtin_caller`; by test directory Array.prototype 135, String.prototype 76; by callee 150 / 78, see below) | 241 (153) | 241 | built-ins/Array/prototype/filter/15.4.4.20-9-c-i-10.js | none (#7739 only records the site) |
| 5 | refuse `call-resolution-unsupported`: eval statement has no eval provider | 231 (229) | n/a | annexB/language/eval-code/indirect/global-block-decl-eval-global-existing-fn-no-init.js | #7363 |
| 6 | refuse `body-shape-rejected`: identifier "X" not in scope, X local or harness (f 91, x 26, p1 18) | 178 (167) | n/a | annexB/language/eval-code/indirect/global-block-decl-eval-global-skip-early-err-for-of.js | #7372 |
| 7 | abort "eval statement has no eval provider" | 157 (154) | 105 | annexB/language/eval-code/direct/func-if-decl-else-stmt-eval-func-skip-early-err.js | #7363 |
| 8 | refuse `literal-eval-site-unsupported`: Function literal, the global Function is not pristine (#7487) | 107 (105) | n/a | annexB/language/eval-code/indirect/global-if-decl-else-decl-a-eval-global-existing-non-enumerable-global-init.js | #7363 |
| 9 | refuse `call-graph-closure`: direct call to "X" has no exact AST-site plan (eval 60, Symbol 26) | 107 (64) | n/a | built-ins/Number/POSITIVE_INFINITY/S15.7.3.6_A2.js | #7363 (eval) / #7350 (Symbol) |
| 10 | refuse `class-definition-evaluation`: extends clause evaluated at definition | 106 (0) | n/a | intl402/Temporal/PlainDateTime/prototype/add/leap-months-chinese.js | #7838 |
| 11 | refuse `presentation-unsupported`: complete synchronous numeric or Boolean function declarations are required (async harness) | 95 (3) | n/a | harness/asyncHelpers-throwsAsync-invalid-func.js | none |
| 12 | refuse `type-resolution-unsupported`: a direct call of Test262Error installs no receiver for its 'this' | 82 (0) | n/a | built-ins/TypedArrayConstructors/prototype/keys/inherited.js | #7609 |
| 13 | refuse `body-shape-rejected`: with target/body outside the closed-object IR slice | 81 (80) | n/a | language/expressions/postfix-decrement/S11.3.2_A5_T2.js | none (named only in #7354) |
| 14 | refuse `module-init-legacy-coupling`: module-init unit contains a nested var declaration | 77 (61) | n/a | language/statements/with/S12.10_A1.9_T2.js | #7372 |
| 15 | abort identifier "X" not in scope, X a built-in global (JSON 36, Intl 16, Set 7) | 74 (55) | 36 | intl402/String/prototype/localeCompare/throws-same-exceptions-as-Collator.js | #7350 |

Next five: crash "binding pattern is not flat" 73 (58), #7838/#7844; refuse Function(…) dynamic code 68 (67), #7363; abort sloppy-mode non-object this 68 (68, single 68), #7609; class static method (#7841) 66+57 (0); unknown class "X" 65 (5).

## Bucket #4 by callee ([#7914](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7914-realm-builtin-method-algorithms))

The abort "call through a value of a built-in the realm cannot call" does not name its callee. The probe was a local edit
on `2f3b1b62`, never committed. It extended the fallback of `builtinMethodChain` in `dynamicBuiltinCall`
(`src/ir/program/dynamic-builtin-call.ts`) with one `identityTest` per id of `NATIVE_VALUE_INTRINSICS` matching
`%X.y%`, excluding accessor ids and capitalised `Math.` / `Number.` constants. Each test aborts with `PROBE <id>`. The
probe then re-ran the census over the bucket's 241 files. "unidentified" means the callee is none of those ids. The ES5
column is 1 for an ES5-edition file.

| file | ES5 | callee |
|---|---|---|
| built-ins/Array/prototype/concat/15.4.4.4-5-c-i-1.js | 0 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A1_T1.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A1_T2.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A1_T3.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A2_T1.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A2_T2.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A3_T1.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A3_T2.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/concat/S15.4.4.4_A3_T3.js | 1 | %Array.prototype.concat% |
| built-ins/Function/prototype/bind/S15.3.4.5_A5.js | 1 | %Array.prototype.concat% |
| language/statements/throw/S12.13_A3_T4.js | 1 | %Array.prototype.concat% |
| language/statements/try/S12.14_A18_T7.js | 1 | %Array.prototype.concat% |
| built-ins/Array/prototype/copyWithin/return-abrupt-from-end.js | 0 | %Array.prototype.copyWithin% |
| built-ins/Array/prototype/filter/15.4.4.20-1-2.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-2-12.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-3-15.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-3-16.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-3-7.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-5-15.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-5-27.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-5-4.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-5-5.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-5-6.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-5-9.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-1.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-2.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-3.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-4.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-5.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-6.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-7.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-6-8.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-1.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-2.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-3.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-4.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-5.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-6.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-7.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-8.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-9.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-1.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-10.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-11.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-12.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-13.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-14.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-15.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-16.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-2.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-3.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-4.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-5.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-7.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-8.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-b-9.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-i-1.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-i-10.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-i-11.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-i-12.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-i-13.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-i-14.js | 1 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-i-16.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-ii-23.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-ii-5.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-iii-11.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-iii-12.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/15.4.4.20-9-c-iii-7.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/filter/call-with-boolean.js | 0 | %Array.prototype.filter% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-1-4.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-1-7.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-5-14.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-5-16.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-5-27.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-5-30.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-5-8.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-8-3.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-8-4.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-8-b-i-13.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-8-b-i-28.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-8-b-ii-3.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-8-b-ii-4.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/lastIndexOf/15.4.4.15-8-b-iii-2.js | 0 | %Array.prototype.lastIndexOf% |
| built-ins/String/prototype/lastIndexOf/S15.5.4.8_A1_T12.js | 1 | %Array.prototype.lastIndexOf% |
| built-ins/Array/prototype/map/15.4.4.19-2-10.js | 0 | %Array.prototype.map% |
| built-ins/Array/prototype/map/15.4.4.19-5-13.js | 0 | %Array.prototype.map% |
| built-ins/Array/prototype/map/15.4.4.19-5-5.js | 0 | %Array.prototype.map% |
| built-ins/Array/prototype/map/15.4.4.19-8-b-8.js | 0 | %Array.prototype.map% |
| built-ins/Array/prototype/map/15.4.4.19-8-c-i-1.js | 0 | %Array.prototype.map% |
| built-ins/Array/prototype/map/15.4.4.19-8-c-i-8.js | 0 | %Array.prototype.map% |
| built-ins/Array/prototype/map/15.4.4.19-8-c-iii-5.js | 0 | %Array.prototype.map% |
| built-ins/Array/prototype/map/15.4.4.19-9-8.js | 0 | %Array.prototype.map% |
| harness/compare-array-different-elements.js | 1 | %Array.prototype.map% |
| harness/compare-array-different-length.js | 1 | %Array.prototype.map% |
| harness/compare-array-same-elements-different-order.js | 1 | %Array.prototype.map% |
| harness/compare-array-samevalue.js | 1 | %Array.prototype.map% |
| harness/compare-array-sparse.js | 1 | %Array.prototype.map% |
| built-ins/Array/prototype/reduce/15.4.4.21-2-2.js | 0 | %Array.prototype.reduce% |
| built-ins/Array/prototype/reduce/15.4.4.21-4-1.js | 0 | %Array.prototype.reduce% |
| built-ins/Array/prototype/reduce/15.4.4.21-8-b-ii-1.js | 0 | %Array.prototype.reduce% |
| built-ins/Array/prototype/reduce/15.4.4.21-9-9.js | 0 | %Array.prototype.reduce% |
| built-ins/Array/prototype/reduce/15.4.4.21-9-b-15.js | 0 | %Array.prototype.reduce% |
| built-ins/Array/prototype/reduce/15.4.4.21-9-c-ii-11.js | 0 | %Array.prototype.reduce% |
| built-ins/Array/prototype/reduce/15.4.4.21-9-c-ii-7.js | 0 | %Array.prototype.reduce% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-1-8.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-10-4.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-2-14.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-4-9.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-7-7.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-9-4.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-9-b-16.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-9-b-21.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-9-b-26.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-9-c-i-9.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reduceRight/15.4.4.22-9-c-ii-16.js | 0 | %Array.prototype.reduceRight% |
| built-ins/Array/prototype/reverse/S15.4.4.8_A4_T2.js | 0 | %Array.prototype.reverse% |
| built-ins/Array/prototype/shift/call-with-boolean.js | 0 | %Array.prototype.shift% |
| built-ins/Array/prototype/slice/S15.4.4.10_A1.3_T1.js | 0 | %Array.prototype.slice% |
| built-ins/Array/prototype/slice/S15.4.4.10_A1.4_T1.js | 0 | %Array.prototype.slice% |
| built-ins/Array/prototype/slice/S15.4.4.10_A2.1_T1.js | 0 | %Array.prototype.slice% |
| built-ins/Array/prototype/some/15.4.4.17-4-7.js | 0 | %Array.prototype.some% |
| built-ins/Array/prototype/some/15.4.4.17-7-3.js | 0 | %Array.prototype.some% |
| built-ins/Array/prototype/some/15.4.4.17-7-8.js | 0 | %Array.prototype.some% |
| built-ins/Array/prototype/some/15.4.4.17-7-b-3.js | 0 | %Array.prototype.some% |
| built-ins/Array/prototype/some/15.4.4.17-7-b-8.js | 0 | %Array.prototype.some% |
| built-ins/Array/prototype/some/15.4.4.17-7-c-i-9.js | 0 | %Array.prototype.some% |
| built-ins/Array/prototype/some/15.4.4.17-7-c-iii-13.js | 0 | %Array.prototype.some% |
| language/statements/function/S13.2.1_A5_T1.js | 1 | %Array.prototype.sort% |
| staging/sm/Array/length-truncate-nonconfigurable-sparse.js | 0 | %Array.prototype.sort% |
| built-ins/Array/prototype/splice/15.4.4.12-9-c-ii-1.js | 0 | %Array.prototype.splice% |
| built-ins/Array/prototype/splice/call-with-boolean.js | 0 | %Array.prototype.splice% |
| built-ins/Array/prototype/splice/create-non-array-invalid-len.js | 0 | %Array.prototype.splice% |
| built-ins/Array/prototype/splice/S15.4.4.12_A1.2_T2.js | 0 | %Array.prototype.splice% |
| built-ins/Array/prototype/splice/S15.4.4.12_A1.2_T4.js | 0 | %Array.prototype.splice% |
| built-ins/Array/prototype/toLocaleString/primitive_this_value.js | 0 | %Array.prototype.toLocaleString% |
| built-ins/Array/prototype/toLocaleString/S15.4.4.3_A1_T1.js | 1 | %Array.prototype.toLocaleString% |
| built-ins/Array/prototype/toLocaleString/S15.4.4.3_A3_T1.js | 1 | %Array.prototype.toLocaleString% |
| built-ins/Array/prototype/toSorted/length-decreased-while-iterating.js | 0 | %Array.prototype.toSorted% |
| built-ins/Array/prototype/toSorted/length-exceeding-array-length-limit.js | 0 | %Array.prototype.toSorted% |
| built-ins/Array/prototype/toSpliced/length-decreased-while-iterating.js | 0 | %Array.prototype.toSpliced% |
| built-ins/Array/prototype/toString/S15.4.4.2_A1_T1.js | 1 | %Array.prototype.toString% |
| built-ins/Array/prototype/toString/S15.4.4.2_A1_T2.js | 1 | %Array.prototype.toString% |
| built-ins/Array/prototype/toString/S15.4.4.2_A1_T3.js | 1 | %Array.prototype.toString% |
| built-ins/Array/prototype/toString/S15.4.4.2_A1_T4.js | 1 | %Array.prototype.toString% |
| built-ins/Array/prototype/toString/S15.4.4.2_A3_T1.js | 1 | %Array.prototype.toString% |
| built-ins/RegExp/prototype/exec/15.10.6.2-9-e-1.js | 1 | %Array.prototype.toString% |
| built-ins/Iterator/prototype/includes/samevaluezero-nan.js | 0 | %Array.prototype.values% |
| built-ins/Iterator/prototype/join/results-nonempty-separator.js | 0 | %Array.prototype.values% |
| staging/sm/Iterator/prototype/some/return-false-if-none-match.js | 0 | %Array.prototype.values% |
| built-ins/Array/prototype/with/length-exceeding-array-length-limit.js | 0 | %Array.prototype.with% |
| intl402/Number/prototype/toLocaleString/this-number-value.js | 1 | %Number.prototype.toLocaleString% |
| built-ins/Object/prototype/toLocaleString/S15.2.4.3_A12.js | 1 | %Object.prototype.toLocaleString% |
| built-ins/Object/prototype/toLocaleString/S15.2.4.3_A13.js | 1 | %Object.prototype.toLocaleString% |
| built-ins/Object/S15.2.1.1_A1_T1.js | 1 | %Object.prototype.toLocaleString% |
| built-ins/Object/S15.2.1.1_A1_T2.js | 1 | %Object.prototype.toLocaleString% |
| built-ins/Object/S15.2.1.1_A1_T3.js | 1 | %Object.prototype.toLocaleString% |
| built-ins/Object/S15.2.1.1_A1_T4.js | 1 | %Object.prototype.toLocaleString% |
| built-ins/Object/S15.2.1.1_A1_T5.js | 1 | %Object.prototype.toLocaleString% |
| annexB/built-ins/String/prototype/bold/this-val-tostring-err.js | 0 | %String.prototype.bold% |
| built-ins/String/prototype/codePointAt/return-abrupt-from-this.js | 0 | %String.prototype.codePointAt% |
| built-ins/String/prototype/concat/S15.5.4.6_A1_T1.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A1_T2.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A1_T6.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A1_T9.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A2.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A3.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A4_T1.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A4_T2.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/concat/S15.5.4.6_A7.js | 1 | %String.prototype.concat% |
| built-ins/String/prototype/localeCompare/S15.5.4.9_A1_T1.js | 1 | %String.prototype.localeCompare% |
| built-ins/String/prototype/localeCompare/S15.5.4.9_A7.js | 1 | %String.prototype.localeCompare% |
| intl402/String/prototype/localeCompare/return-abrupt-this-value.js | 1 | %String.prototype.localeCompare% |
| intl402/String/prototype/localeCompare/that-arg-coerced-to-string.js | 1 | %String.prototype.localeCompare% |
| intl402/String/prototype/localeCompare/this-value-coerced-to-string.js | 1 | %String.prototype.localeCompare% |
| built-ins/String/prototype/match/S15.5.4.10_A1_T12.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A1_T6.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A1_T9.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A2_T10.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A2_T11.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A2_T15.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A2_T16.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A2_T8.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A2_T9.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/S15.5.4.10_A7.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/this-val-bool.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/match/this-val-obj.js | 1 | %String.prototype.match% |
| built-ins/String/prototype/normalize/this-is-null-throws.js | 0 | %String.prototype.normalize% |
| built-ins/String/prototype/search/S15.5.4.12_A1_T1.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A1_T12.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A1_T2.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A1_T6.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A1_T9.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A2_T1.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A2_T2.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A2_T3.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A2_T4.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A2_T5.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A2_T6.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A2_T7.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A3_T1.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A3_T2.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/S15.5.4.12_A7.js | 1 | %String.prototype.search% |
| built-ins/String/prototype/search/this-value-not-obj-coercible.js | 0 | %String.prototype.search% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A1_T1.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A1_T10.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A1_T11.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A1_T12.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A1_T13.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A1_T2.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A1_T9.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleLowerCase/S15.5.4.17_A7.js | 1 | %String.prototype.toLocaleLowerCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A1_T1.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A1_T10.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A1_T11.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A1_T12.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A1_T13.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A1_T2.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A1_T9.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLocaleUpperCase/S15.5.4.19_A7.js | 1 | %String.prototype.toLocaleUpperCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A1_T1.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A1_T10.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A1_T11.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A1_T12.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A1_T13.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A1_T2.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A1_T9.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toLowerCase/S15.5.4.16_A7.js | 1 | %String.prototype.toLowerCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A1_T1.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A1_T10.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A1_T11.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A1_T12.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A1_T13.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A1_T2.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A1_T9.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/toUpperCase/S15.5.4.18_A7.js | 1 | %String.prototype.toUpperCase% |
| built-ins/String/prototype/trimStart/this-value-number.js | 0 | %String.prototype.trimStart% |
| built-ins/Error/prototype/constructor/S15.11.4.1_A1_T2.js | 1 | unidentified |
| built-ins/Object/prototype/constructor/S15.2.4.1_A1_T2.js | 1 | unidentified |
| built-ins/RegExp/prototype/multiline/this-val-regexp-prototype.js | 0 | unidentified |
| built-ins/RegExp/prototype/S15.10.6.1_A1_T2.js | 1 | unidentified |
| built-ins/String/prototype/constructor/S15.5.4.1_A1_T2.js | 1 | unidentified |
