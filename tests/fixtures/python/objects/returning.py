# (#9882) A `return` in front of a `finally` that uses and sets variables.
TIMES = 50


def f(y):
    x = [y] * 100
    try:
        return len(x)
    finally:
        k = [y] * 100


def g(y):
    z = 0
    for q in (y is None, 1) if y else [[2], "a"]:
        try:
            z = [q] * 50
            return z
        finally:
            z = [z, q] * 20


for _ in range(TIMES):
    for _ in range(100):
        f("a")
        g("b")
        g("")
