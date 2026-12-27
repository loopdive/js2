// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy.random`: `SeedSequence`, and the generators of random bits. */
export const SEEDS = `
# Seeds and generators of bits

class SeedSequence:
    def __init__(self, entropy=None, *, spawn_key=(), pool_size=4, n_children_spawned=0):
        assert pool_size == 4, "only a pool size of 4 is supported"
        self.entropy, self.spawn_key, self.pool_size = entropy, spawn_key, pool_size
        self.n_children_spawned = n_children_spawned
        most = 4 if entropy is None else _most_words(entropy)
        self._words = _k.allocate(max(most, 4) + _most_words(spawn_key) + 1)
        if entropy is None:
            _k.np_random_entropy(self._words)
            self._count = 4
        else:
            self._count = _add_words(self._words, 0, entropy)
        if len(spawn_key):
            self._count = _add_words(self._words, _k.np_random_padded(self._words, self._count), spawn_key)

    def spawn(self, n_children):
        assert self.entropy is not None, "to spawn from a seed of the system is not supported"
        first = self.n_children_spawned
        self.n_children_spawned = first + n_children
        return [SeedSequence(self.entropy, spawn_key=self.spawn_key + (first + index,)) for index in range(n_children)]

    generate_state = _staged.absent("generate_state")


def _most_words(seed):
    if isinstance(seed, mu.ndarray):
        return seed.size * 2
    if isinstance(seed, (list, tuple, range)):
        return sum([_most_words(one) for one in seed])
    return 2


def _add_words(words, count, seed):
    """Write the seed as words of 32 bits behind the first \`count\` of them."""
    if isinstance(seed, mu.ndarray) and seed.ndim:
        assert seed.ndim == 1 and seed.dtype._code == "q", "a seed is an integer or a row of them"
        if (seed < 0).any():
            raise ValueError("expected non-negative integer")
        row = seed.contiguous()
        return _k.np_random_add_all(words, count, row._address, row.size)
    if isinstance(seed, (list, tuple, range)):
        for one in seed:
            if isinstance(one, (list, tuple, range)):
                raise TypeError("SeedSequence does not accept nested sequences.")
            count = _add_words(words, count, one)
        return count
    seed = nt._plain(seed)
    if isinstance(seed, float):
        raise TypeError(f"SeedSequence expects int or sequence of ints for entropy not {seed}")
    assert isinstance(seed, int), "a seed is an integer or a row of them"
    if seed < 0:
        raise ValueError("expected non-negative integer")
    return _k.np_random_add(words, count, seed)


class BitGenerator:
    state = _staged.absent("state")
    random_raw = _staged.absent("random_raw")
    jumped = _staged.absent("jumped")

    def __init__(self, seed=None, _state=None):
        if _state is not None:
            self._state = _state
            return
        self.seed_seq = seed if isinstance(seed, SeedSequence) else SeedSequence(seed)
        self._state = _new_state()
        self._start(self._state, self.seed_seq._words, self.seed_seq._count)

    def spawn(self, n_children):
        return [type(self)(seed) for seed in self.seed_seq.spawn(n_children)]


def _new_state():
    return _k.allocate(_k.np_random_state_size())


class PCG64(BitGenerator):
    def _start(self, *seed):
        _k.np_random_pcg64(*seed)


class MT19937(BitGenerator):
    def _start(self, *seed):
        _k.np_random_mt19937(*seed)


def _seed_as_before(state, seed):
    if seed is None:
        fresh = SeedSequence()
        _k.np_random_mt19937(state, fresh._words, fresh._count)
        return
    seed = mu.asarray(seed) if isinstance(seed, (list, tuple, range)) else seed
    if not isinstance(seed, mu.ndarray) or seed.size is 1:
        seed = nt._plain(seed)
        if isinstance(seed, float):
            raise TypeError("Cannot cast scalar from dtype('float64') to dtype('int64') according to the rule 'safe'")
        assert isinstance(seed, int), "a seed is an integer or a row of them"
        if seed > 4294967295 or seed < 0:
            raise ValueError("Seed must be between 0 and 2**32 - 1")
        _k.np_random_seed(state, seed)
        return
    if seed.size == 0:
        raise ValueError("Seed must be non-empty")
    if seed.dtype._code == "d":
        raise TypeError("Cannot cast array data from dtype('float64') to dtype('int64') according to the rule 'safe'")
    if seed.ndim != 1:
        raise ValueError("Seed array must be 1-d")
    if ((seed > 4294967295) | (seed < 0)).any():
        raise ValueError("Seed must be between 0 and 2**32 - 1")
    row = seed._as("q").contiguous()
    words = _k.allocate(row.size * 2)
    _k.np_random_seeds(state, words, _k.np_random_add_all(words, 0, row._address, row.size))
`;
