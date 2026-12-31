# FormatJS

A changed copy of the parts of [FormatJS](https://github.com/formatjs/formatjs) that implement ECMA-402 (MIT License, `LICENSE.md`).
`scripts/build-intl-library.mjs` joins it with `src/stdlib/intl` to the library that gives a program the object `Intl` (#8873).

| Package | Version |
| --- | --- |
| `@formatjs/bigdecimal` | 0.2.0 |
| `@formatjs/ecma402-abstract` | 3.2.0 |
| `@formatjs/intl-collator` | 0.3.5 |
| `@formatjs/intl-datetimeformat` | 9.0.1 |
| `@formatjs/intl-displaynames` | 8.0.7 |
| `@formatjs/intl-durationformat` | 0.13.3 |
| `@formatjs/intl-listformat` | 9.1.4 |
| `@formatjs/intl-numberformat` | 11.0.0 |
| `@formatjs/intl-pluralrules` | 8.0.0 |
| `@formatjs/intl-relativetimeformat` | 13.0.7 |

## What is different

- Tags of languages, `Intl.Locale` and the choice of a locale come from `src/stdlib/intl`, not from `intl-locale`, `intl-localematcher` and
  `intl-getcanonicallocales`.
- The data is JSON text that a constructor parses when it first needs it: the compiler sees one string instead of thousands of
  objects. The tables of code points, time zones and sort weights are packed, and so is the text of every language but English
  (`pack-text.mjs`, `ecma402-abstract/packed.js`): 50,000 characters instead of 350,000.
- `intl-collator` is written again on the packed table, with its own decomposition of characters. The order of the ideographs outside the
  main blocks is by code point, because their ranks alone are 600 KB.
- The offsets of a time zone after the last change in the table follow its rule. FormatJS gives a few zones a wrong offset there.
- The calendars beside the Gregorian are in a file of their own, which only a program that names one gets. They are computed by
  `src/stdlib/temporal/calendars`, as in Temporal, not by the arithmetic of `intl-datetimeformat`.
- The patterns that join a date and a time are not in the data: `addCombinedFormats` makes them, as the generator of FormatJS does.
- A number that is given as text does not keep its trailing zeros. They are a proposal, not part of ECMA-402.
- The fields of a date are written without `NumberFormat`: a program with dates alone has 37 % less code.
- `DurationFormat` reads the text of a duration (`"PT1H2M"`) with the parser of `src/stdlib/temporal`, so also in a program without Temporal.
- `locale-methods` has `toLocaleString`, `localeCompare` and the other methods of the language that take a locale (#9594).
- An offset of zero (`+00:00`) has the names of Greenwich Mean Time.
- A matcher reads a format as the fields of its skeleton; only the format that it selects gets its patterns and intervals (#9390).
- No use of `parseInt`, `normalize` and regular expressions built at run time.

## New data or another language

```sh
node third_party/formatjs/import-locales.mjs <node_modules/@formatjs>
node third_party/formatjs/import-data.mjs <node_modules/@formatjs> <@formatjs_generated>
node scripts/build-intl-library.mjs
```

The first command writes the languages, whose list is in the script; the second writes the tables that belong to none. The first argument
is a directory with the published packages, the second the data packages that the sources of FormatJS generate.
