function h() {
  const undefined: any = 42;
  function g(a = 8) {
    return a + 1;
  }
  const x = 42;
  return [x === undefined, g(undefined), (undefined as any) * 2].join();
}
var out = h();
