var out = "";
{
  const C = class {
    m(): number {
      return 9;
    }
  };
  out += new C().m();
}
{
  let s = 99;
  class C2 {
    m(s: number): number {
      return s;
    }
  }
  out += new C2().m(5) + s;
}
