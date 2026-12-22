var t = new Temporal.PlainTime(1, 2, 3);
if (t.hour !== 1) throw new Error("h");
class A {
  #x = 4;
  get x() {
    return this.#x;
  }
  static make() {
    return new A();
  }
}
class B extends A {
  y() {
    return super.x + t.second;
  }
}
if (new B().y() !== 7) throw new Error("c");
