// `core/src/dead_code.rs` in C, for the question which language gives the smaller Wasm. The same steps, without checks
// of the bounds.
#include <stdint.h>

#define NONE (-1)
#define HAS_EFFECT 1
#define EXPORT __attribute__((visibility("default")))

typedef struct {
  uint32_t instrs, instr_count, operands, operand_count, firsts, first_count, blocks, block_count, targets, target_count,
      value_range, changed;
} Function;

typedef struct {
  int32_t *flags, *part, *result, *uses, *use_count, *buffers, *buffer_count, *next, *alloc, *operands, *firsts,
      *block_first, *block_uses, *block_use_count, *block_targets, *block_target_count, *block_source, *targets;
  Function *functions;
  uint32_t flag_count;
} Module;

typedef struct {
  Module m; // each column from the start of the function on
  uint8_t *live, *has_effect, *reachable;
  int32_t *unread, *pending, *queue, *places, *dropped;
  int32_t pending_count, dropped_count, block_count, changed;
} Pass;

static int find_effects(Pass *p, int32_t first) {
  int any = 0;
  for (int32_t i = first; i != NONE; i = p->m.next[i]) {
    int has = p->m.flags[p->m.part[i]] & HAS_EFFECT;
    int32_t *buffer = p->m.firsts + p->m.buffers[i];
    for (int32_t n = p->m.buffer_count[i]; n > 0; n--) has |= find_effects(p, *buffer++);
    if (has) p->has_effect[i] = 1;
    any |= has;
  }
  return any;
}

static int stays(const Pass *p, int32_t i) {
  int32_t result = p->m.result[i];
  return result == NONE || p->has_effect[i] || p->live[result];
}

static void use_all(Pass *p, int32_t start, int32_t count) {
  for (int32_t at = start; at < start + count; at++) {
    int32_t value = p->m.operands[at];
    if (p->live[value]) continue;
    p->live[value] = 1;
    p->pending[p->pending_count++] = value;
  }
}

static void keep(Pass *p, int32_t i);

static void meet(Pass *p, int32_t first) {
  for (int32_t i = first; i != NONE; i = p->m.next[i]) {
    if (stays(p, i)) keep(p, i);
    else p->unread[p->m.result[i]] = i;
  }
}

static void keep(Pass *p, int32_t i) {
  use_all(p, p->m.uses[i], p->m.use_count[i]);
  int32_t *buffer = p->m.firsts + p->m.buffers[i];
  for (int32_t n = p->m.buffer_count[i]; n > 0; n--) meet(p, *buffer++);
}

static void drop_buffer(Pass *p, int32_t first);

static void drop(Pass *p, int32_t i) {
  if (p->m.alloc[i] != NONE) p->dropped[p->dropped_count++] = p->m.alloc[i];
  p->m.part[i] = NONE;
  int32_t *buffer = p->m.firsts + p->m.buffers[i];
  for (int32_t n = p->m.buffer_count[i]; n > 0; n--) drop_buffer(p, *buffer++);
}

static void drop_buffer(Pass *p, int32_t first) {
  for (int32_t i = first; i != NONE; i = p->m.next[i]) drop(p, i);
}

static int32_t sweep(Pass *p, int32_t first) {
  int32_t head = NONE, last = NONE;
  for (int32_t i = first, next; i != NONE; i = next) {
    next = p->m.next[i];
    if (!stays(p, i)) {
      drop(p, i);
      p->changed = 1;
      continue;
    }
    int32_t *buffer = p->m.firsts + p->m.buffers[i];
    for (int32_t n = p->m.buffer_count[i]; n > 0; n--, buffer++) *buffer = sweep(p, *buffer);
    if (last == NONE) head = i;
    else p->m.next[last] = i;
    last = i;
  }
  if (last != NONE) p->m.next[last] = NONE;
  return head;
}

static void find_reachable(Pass *p) {
  int32_t waiting = 0;
  if (p->block_count > 0) p->queue[waiting++] = 0;
  while (waiting > 0) {
    int32_t block = p->queue[--waiting];
    if (p->reachable[block]) continue;
    p->reachable[block] = 1;
    int32_t *target = p->m.targets + p->m.block_targets[block];
    for (int32_t n = p->m.block_target_count[block]; n > 0; n--, target++)
      if (*target >= 0 && *target < p->block_count) p->queue[waiting++] = *target;
  }
}

static int32_t keep_reachable(Pass *p) {
  int32_t kept = 0, target_count = 0;
  for (int32_t b = 0; b < p->block_count; b++) p->places[b] = p->reachable[b] ? kept++ : NONE;
  if (kept == p->block_count) return kept;
  for (int32_t b = 0; b < p->block_count; b++) {
    int32_t to = p->places[b];
    if (to == NONE) continue;
    p->m.block_first[to] = p->m.block_first[b];
    p->m.block_uses[to] = p->m.block_uses[b];
    p->m.block_use_count[to] = p->m.block_use_count[b];
    p->m.block_source[to] = p->m.block_source[b];
    int32_t start = p->m.block_targets[b], count = p->m.block_target_count[b];
    p->m.block_targets[to] = target_count;
    p->m.block_target_count[to] = count;
    for (int32_t at = start; at < start + count; at++) {
      int32_t target = p->m.targets[at];
      if (target < 0 || target >= p->block_count) return -1;
      p->m.targets[target_count++] = p->places[target];
    }
  }
  return kept;
}

static int run(const Module *module, uint32_t row, int32_t *scratch, int32_t *dropped) {
  Function *f = module->functions + row;
  Pass pass = {.m = *module, .block_count = f->block_count}, *p = &pass;
  int32_t **instr = &p->m.part, **block = &p->m.block_first;
  for (int c = 0; c < 8; c++) instr[c] += f->instrs;
  for (int c = 0; c < 6; c++) block[c] += f->blocks;
  p->m.operands += f->operands;
  p->m.firsts += f->firsts;
  p->m.targets += f->targets;
  p->unread = scratch;
  p->pending = p->unread + f->value_range;
  p->places = p->pending + f->value_range;
  p->queue = p->places + f->block_count;
  p->live = (uint8_t *)(p->queue + f->target_count + 1);
  p->has_effect = p->live + f->value_range;
  p->reachable = p->has_effect + f->instr_count;
  p->dropped = dropped + f->instrs + row + 1;
  __builtin_memset(p->unread, 0xff, 4 * f->value_range);
  __builtin_memset(p->live, 0, f->value_range + f->instr_count + f->block_count);

  find_reachable(p);
  for (int32_t b = 0; b < p->block_count; b++) find_effects(p, p->m.block_first[b]);
  for (int32_t b = 0; b < p->block_count; b++) {
    if (!p->reachable[b]) continue;
    use_all(p, p->m.block_uses[b], p->m.block_use_count[b]);
    meet(p, p->m.block_first[b]);
  }
  while (p->pending_count > 0) {
    int32_t definition = p->unread[p->pending[--p->pending_count]];
    if (definition != NONE) keep(p, definition);
  }
  for (int32_t b = 0; b < p->block_count; b++) {
    if (p->reachable[b]) p->m.block_first[b] = sweep(p, p->m.block_first[b]);
    else drop_buffer(p, p->m.block_first[b]);
  }
  int32_t kept = keep_reachable(p);
  if (kept < 0) return kept;
  f->changed = p->changed || kept != p->block_count;
  f->block_count = kept;
  p->dropped[-1] = p->dropped_count;
  return 0;
}

EXPORT int32_t js2_dead_code(const Module *module, uint32_t first, uint32_t count, int32_t *scratch,
                             uint32_t scratch_words, int32_t *dropped) {
  (void)scratch_words;
  for (uint32_t row = first; row < first + count; row++) {
    int status = run(module, row, scratch, dropped);
    if (status) return status;
  }
  return 0;
}
