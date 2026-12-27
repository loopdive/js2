MASK = 0xFFFFFFFFFFFFFFFF
BIG = 123456789012345678901234567890123456789012345678901234567890
def rng(s, n):
    out = []
    for _ in range(n):
        s = (s * 6364136223846793005 + 1442695040888963407) & MASK
        out.append(s >> 33)
    return s, out
print(rng(42, 3), BIG, -BIG, MASK, [BIG, 1], BIG % 97, 9007199254740992, 18_446_744_073_709_551_616)
def fnv(t):
    h = 0xcbf29ce484222325
    for c in t:
        h ^= ord(c)
        h = h * 0x100000001b3 % 2 ** 64
    return h
print(fnv("hello"), hex(fnv("a")))
def o(x): return [x, "a", 0o7777777777777777777777]
print(o(1))
