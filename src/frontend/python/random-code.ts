// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The Mersenne Twister of CPython's `Modules/_randommodule.c` in Python, with the names that it has there. Its state is a
 * list: the 624 words and the place of the next one. Products of two words are made in halves, which stay exact.
 */
export const RANDOM = `
def new_state() -> list[int]:
    return [0 for _ in range(625)]

def genrand_uint32(state) -> int:
    if state[624] >= 624:
        _next_words(state)
    index = state[624]
    y = state[index]
    state[624] = index + 1
    y ^= y >> 11
    y ^= (y << 7) & 0x9d2c5680
    y ^= (y << 15) & 0xefc60000
    return y ^ (y >> 18)

def _next_words(mt) -> None:
    for kk in range(624):
        y = (mt[kk] & 0x80000000) | (mt[(kk + 1) % 624] & 0x7fffffff)
        mt[kk] = mt[(kk + 397) % 624] ^ (y >> 1) ^ (0x9908b0df if y & 1 else 0)
    mt[624] = 0

def random_random(state) -> float:
    a = genrand_uint32(state) >> 5
    b = genrand_uint32(state) >> 6
    return (a * 67108864.0 + b) * (1.0 / 9007199254740992.0)

def getrandbits(state, k) -> int:
    if k < 0:
        raise ValueError("number of bits must be non-negative")
    if k == 0:
        return 0
    if k <= 32:
        return genrand_uint32(state) >> (32 - k)
    if k > 64:
        raise OverflowError("an int beyond 2**53 - 1 is not supported")
    low = genrand_uint32(state)
    return low + (genrand_uint32(state) >> (64 - k)) * 4294967296

def _product(left, right) -> int:
    return (((left >> 16) * right & 0xffff) * 65536 + (left & 0xffff) * right) & 0xffffffff

def _init_genrand(mt, s) -> None:
    mt[0] = s
    for mti in range(1, 624):
        mt[mti] = (_product(mt[mti - 1] ^ (mt[mti - 1] >> 30), 1812433253) + mti) & 0xffffffff
    mt[624] = 624

def _init_by_array(mt, init_key) -> None:
    _init_genrand(mt, 19650218)
    key_length = len(init_key)
    i = 1
    j = 0
    for _ in range(max(624, key_length)):
        mt[i] = ((mt[i] ^ _product(mt[i - 1] ^ (mt[i - 1] >> 30), 1664525)) + init_key[j] + j) & 0xffffffff
        i += 1
        j += 1
        if i >= 624:
            mt[0] = mt[623]
            i = 1
        if j >= key_length:
            j = 0
    for _ in range(623):
        mt[i] = ((mt[i] ^ _product(mt[i - 1] ^ (mt[i - 1] >> 30), 1566083941)) - i) & 0xffffffff
        i += 1
        if i >= 624:
            mt[0] = mt[623]
            i = 1
    mt[0] = 0x80000000

def seed_with(state, number) -> None:
    n = abs(number)
    _init_by_array(state, [n] if n < 4294967296 else [n % 4294967296, n // 4294967296])

def seed_from_host(state) -> None:
    _init_by_array(state, [_host_bits() for _ in range(624)])

def _host_bits() -> int:
    bits = _random_bits()
    if bits != bits:
        raise NotImplementedError("/dev/urandom (or equivalent) not found")
    return int(bits)

def bit_length(number) -> int:
    n = abs(number)
    length = 0
    while n >= 1:
        n //= 2
        length += 1
    return length
`;
