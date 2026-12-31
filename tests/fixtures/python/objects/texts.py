# (#9882) Values in f-strings, texts of long numbers.
def f(x): return f"{[(a, b) for a in x for b in x]}"
print(f("ab"))
def g(a): return f"{[[y for y in x] for x in a]} {'|'.join([str(z) for z in a])}"
print(g(["ab", [1, 2]]))
def h(a): return f"""{a}
 { [ [y for y in x] for x in a ] } {a!r:>{len(a) + 9}}"""
print(h(["ab", [1, 2]]))
def long(a): return int("9" * 30) + a
def longer(a, s: str): return int(s) + a
print(long(1), longer(2, "8" * 25), longer(1, " 12 "))
