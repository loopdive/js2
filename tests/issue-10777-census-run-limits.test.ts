// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the run of a program cannot show of the answers (`scripts/lib/value-census/run-check.mts`), and says
// so: a program that throws, does not end or cannot run alone, a check that throws, code that nothing calls, objects
// that the run does not see made, and code that runs more often than the analysis saw.
import { describe, expect, it } from "vitest";
import { runSaid } from "../scripts/lib/value-census/checks.mts";
import { analysed, CONSTRUCTORS, moved, SLOW } from "./helpers/value-census.js";

describe("#10777 a run that shows less than all", () => {
  const POINT = "function Point(x, y) { this.x = x; this.y = y; }\n";
  const run = (body: string): string => `${POINT}export function run(reps: number): number { ${body} }`;
  const elsewhere = moved(() => [{ in: "element", at: "String" }]);

  it(
    "fails where the program throws, is stopped at its time limit, or cannot run alone",
    async () => {
      const thrower = await analysed(
        run(`var p = new Point(reps, 2); if (p.x) throw new Error("at the end"); return p.y;`),
      );
      expect(runSaid(thrower.run())).toMatchObject({ failure: "Error: at the end" });
      const endless = await analysed(run("var p = new Point(reps, 2); while (p.x) p.y++; return p.y;"));
      const stopped = endless.run({}, { seconds: 1 });
      expect(stopped).toMatchObject({ stopped: true, thrown: undefined, wrong: [] });
      expect(runSaid(stopped).failure).toBe("the run was stopped at its time limit");
      const linked = await analysed(`${POINT}function run(reps) { return new Point(reps, 2).x; }\nexport { run };`);
      const notRun = "not run: the program imports or exports by a statement of its own";
      expect(linked.run()).toMatchObject({ thrown: notRun, probes: 0 });
      expect(runSaid(linked.run()).failure).toBe(notRun);
    },
    SLOW,
  );

  it(
    "fails where the check itself throws, which the program does not see, and where no value could break a claim",
    async () => {
      const program = await analysed(CONSTRUCTORS);
      const broken = program.run({
        accessOf() {
          throw new Error("no answer");
        },
      });
      expect(broken).toMatchObject({ thrown: undefined, wrong: [] });
      expect(broken.errors[0]).toMatch(/^program\.ts:\d+:\d+:\d+: the check threw Error: no answer$/);
      expect(runSaid(broken).failure).toBe(`the check threw at ${broken.errors.length} places`);
      // Nothing calls `run`, so the run gets to none of the values in it.
      const idle = (await analysed(run("return new Point(reps, 2).x;"))).run({}, { drive: "" });
      expect(idle).toMatchObject({ reached: 0, checked: 0, placesChecked: 0, wrong: [] });
      expect(idle.places).toBeGreaterThan(2);
      expect(runSaid(idle).failure).toBe("no value of the run could break a claim");
    },
    SLOW,
  );

  it(
    "gets to the code that runs after the program's last statement",
    async () => {
      const later = await analysed(
        run("var p = new Point(reps, 2); Promise.resolve(reps).then(function (n) { p.x += p.y + n; }); return p.x;"),
      );
      const checked = later.run();
      expect(checked).toMatchObject({ reached: checked.probes, wrong: [], errors: [] });
      // Only the function that the promise calls reads `y`.
      expect(later.run(elsewhere(later)).wrong.join("\n")).toContain("p is object with y in none of: element");
      expect(runSaid(checked).failure).toBeUndefined();
    },
    SLOW,
  );

  it(
    "counts the objects that it does not see made, and tells them by their fields alone",
    async () => {
      // No call can stand around the operand of `typeof`.
      const unseen = (await analysed(run("var kind = typeof new Point(reps, 2); return kind.length;"))).run();
      expect(unseen).toMatchObject({ byFieldsAlone: 1, wrong: [], errors: [] });
      expect(runSaid(unseen).lines[0]).toContain("1 objects were told by their fields alone");
    },
    SLOW,
  );

  it(
    "reports code that makes more objects than the analysis has, and tells nothing of them from then on",
    async () => {
      const once = await analysed(
        `${POINT}function setup() { function Inner() {} Inner.count = 1; return Inner; }
var Made = setup();
function read(f) { return f.count; }
export function run(reps: number): number { return read(Made) + reps + new Point(1, 2).x; }`,
      );
      // The program calls `setup` once, and what drives it here calls it again.
      const checked = once.run({}, { drive: "read(setup()); run(2);" });
      expect(checked.wrong).toEqual([
        expect.stringContaining("makes 2 objects, and the analysis has 1 that exist once"),
      ]);
      expect([checked.reached, checked.checked]).toEqual([checked.probes, checked.probes - 1]);
    },
    SLOW,
  );
});
