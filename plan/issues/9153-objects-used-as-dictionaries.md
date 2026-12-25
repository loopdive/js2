---
id: 9153
title: "Objects used as dictionaries: writes, key lists and joined keys"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: objects
goal: performance
related: [7692, 7756, 8863, 8954, 9124]
---
# #9153 — Objects used as dictionaries: writes, key lists and joined keys

## Problem

A program that counts words in an object (`o[prefix + i] = (o[prefix + i] || 0) + 1`, then `for (const k in o)`) spent
most of its time outside the property table (profile of 2026-12-24, on main 9ac24ae03):

- a write looked the key up four times: for a member the realm left out, for `js.object.has`, whose two arms did the
  same, for a setter on the chain, and for the store itself;
- a joined string had no place for its hash, so each of these lookups hashed it again;
- `js.object.unheld` compared the key with every left-out name, though nearly no key is one;
- the key list sorted all keys by the number they were created by, and below 64 slots picked the least one per pass.

## Implementation Plan

- `js.object.try-write-own-data` stores a value where the receiver itself has a writable data property of the key, and
  answers whether it did. It is the write twin of `js.object.try-read-own-data`: one body
  (`buildOrdinaryOwnDataAccess`) and one row builder (`ownDataAccess`) serve both. Every miss goes through the access as
  before. Not used with an explicit receiver (`Reflect.set` with four arguments).
- `computedAccess` asks `js.object.has` only where its answer selects between two different arms.
- `js.object.unheld` first looks for the key's hash among those of the names (known when compiling, searched by halves).
- `buildStringConcatDefinition` makes a short result the string type that keeps its hash.
- `orderedOwnKeys` puts the entries into an array by their number and reads it in order. Array indices, Symbols and
  an object that kept few of many keys (more numbers than table slots and four per key) take the sort. The pass-per-key path is removed.

Acceptance: own, missing, read-only, frozen, accessor, inherited, Proxy, exotic and `Reflect` cases and key orders answer
as in the JS engine on both backends; no second copy of the own-data access.

## Result

Counting 5,000 different words 200 times and listing them (4-core cloud machine, 2026-12-24): 550 to 200 ms on WasmGC.
Small programs, before and after (best of 9): counting words 80 to 31 ms, `Object.keys` of 3 names 200,000 times 56 to
27, of 5,000 names 82 to 14, of 10 names left of 5,700 24 to 14. Without the kept hash, counting words takes 46 ms.

The kept hash has a price: a joined string has five more fields. A program that keeps 1.5 million short ones is 18 %
slower, one that builds strings letter by letter 10 %. Joined strings that are dropped, compared or used in a Map cost
the same. Every program with a realm changes its bytes, so the tests carry the proof.

## Review

A reviewer with fresh context compared about 53 programs and a random one per receiver shape with Node and found no wrong
answer. Fixed: the bound of the key array looked at the table's slots, so an object that had lost most keys and kept
getting new ones listed them 2.5 times slower (now 0.8 times the time before); the file budget; a misplaced comment and
stale ones in `computedAccess`; the census family. Kept and written down above: the price of the kept hash.
