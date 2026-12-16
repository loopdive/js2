// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

it("checks each constructor field against the live prototype after earlier setters run", async () => {
  await agreesWithNode(`
    var trace = "";
    function FieldRow() {
      this.first = 1;
      this.next = 2;
      this.last = 3;
    }
    var proto = FieldRow.prototype;
    Object.defineProperty(proto, "first", {
      set: function(value) {
        this.seen = value;
        trace += "A";
        Object.defineProperty(proto, "next", {
          configurable: true,
          set: function(next) { this.seen += next; trace += "B"; }
        });
      }
    });
    var a = new FieldRow();
    var out = trace + "/" + a.seen + "/" + a.last + "/" + Object.keys(a).join(",");
  `);
}, 180000);

it("creates own fields in order only when the inherited descriptor allows the write", async () => {
  await agreesWithNode(`
    var parent = { writable: 8 };
    Object.defineProperty(parent, "locked", { value: 7 });
    var child = Object.create(Object.create(parent));
    function write(o) { o.first = 1; o.locked = 9; o.writable = 3; o.last = 4; }
    write(child);
    var out = Object.keys(child).join(",") + "/" + child.locked + "/" + child.writable + "/" + parent.writable;
  `);
}, 180000);

it("rechecks colliding prototype keys and a deleted then redefined setter", async () => {
  // Both distinct strings have the full FNV-1a hash 0x4bcf2a12.
  await agreesWithNode(`
    var parent = { kieypwpnhr: 10 }, calls = 0;
    Object.defineProperty(parent, "kmprwwewde", {
      configurable: true, set: function(value) { this.received = value; calls++; }
    });
    function write(o, value) { o.kmprwwewde = value; }
    var a = Object.create(parent);
    write(a, 2);
    delete parent.kmprwwewde;
    var b = Object.create(parent);
    write(b, 3);
    Object.defineProperty(parent, "kmprwwewde", { value: 4 });
    var c = Object.create(parent);
    write(c, 5);
    var out = calls + "/" + a.received + "/" + Object.keys(a).join(",") + "/"
      + b.kmprwwewde + "/" + Object.keys(b).join(",") + "/" + c.kmprwwewde + "/" + Object.keys(c).join(",");
  `);
}, 180000);
