---
id: 11056
title: "A package that lists one of its own folders finds it in a program with private files"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
task_type: bugfix
area: node
goal: npm-library-support
parent: 11027
related: [10926, 11042]
test: tests/issue-11056-folders-of-packages.test.ts
---

# Folders of packages in the private filesystem

`postcss-parser-tests`, which two test files of postcss use, runs `readdirSync(join(__dirname, "cases"))`. Compiled by js2
with `privateFs` that ends the program (2027-01-01): `ENOENT: no such file or directory, scandir
'/.dependencies/4/node_modules/postcss-parser-tests/cases'`. #10926 takes a package's text file into the private
filesystem where its code names it by a constant path from its own folder. A folder is not taken.

## Implementation Plan

- `filesAt` in `src/resolve/package-data.ts` answers the files that a constant path stands for: the file, or all files
  below a folder where the path is what `readdir`, `readdirSync`, `opendir` or `opendirSync` reads.
  `CjsLoaderGraph.takeData` takes each, by the same rules as before (same package, text, not hidden).
- A folder that is only named, and not listed by that call, stays out. Otherwise a mere `join(__dirname, "lib")` would put
  all sources of a package into the program.

- Only the package's own folders are read at all, and nothing hidden is taken, also not below a hidden folder (`.git`).

Limits: private files hold text, so a file that is no text is missing from the list, too. The path has to stand in the
call itself: `const folder = join(__dirname, "cases"); readdirSync(folder)` is not followed.

Quality: no second way to a package's files; `takeData` keeps its one rule for the name and the text.
