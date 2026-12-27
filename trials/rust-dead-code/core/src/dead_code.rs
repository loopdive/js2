use crate::columns::{Column, Function, Module, NONE};

/// `Part.hasEffect` of `fixed-parts.ts`.
const HAS_EFFECT: i32 = 1;

#[repr(i32)]
pub enum Status {
    BranchToMissingBlock = -1,
}

/// Drops the dead code of the function in `row`.
///
/// # Safety
/// As for `js2_dead_code`.
pub unsafe fn run(
    module: &Module,
    row: u32,
    scratch: Column,
    dropped: *mut i32,
) -> Result<(), Status> {
    let function = unsafe { &mut *module.functions.add(row as usize) };
    let dropped = unsafe { dropped.add((function.instrs + row) as usize) };
    let mut pass = unsafe { Pass::new(module, function, scratch, dropped.add(1)) };
    pass.find_reachable();
    for block in 0..pass.block_count {
        pass.find_effects(pass.block_first.get(block));
    }
    for block in 0..pass.block_count {
        if pass.reachable.get(block) != 0 {
            pass.use_all(pass.block_uses.get(block), pass.block_use_count.get(block));
            pass.meet(pass.block_first.get(block));
        }
    }
    pass.settle();
    for block in 0..pass.block_count {
        let first = pass.block_first.get(block);
        if pass.reachable.get(block) != 0 {
            let kept = pass.sweep(first);
            pass.block_first.set(block, kept);
        } else {
            pass.drop_buffer(first);
        }
    }
    let kept = pass.keep_reachable()?;
    function.changed = (pass.changed || kept != function.block_count) as u32;
    function.block_count = kept;
    unsafe { *dropped = pass.dropped_count as i32 };
    Ok(())
}

struct Pass<'a> {
    flags: Column<'a>,
    part: Column<'a>,
    result: Column<'a>,
    uses: Column<'a>,
    use_count: Column<'a>,
    buffers: Column<'a>,
    buffer_count: Column<'a>,
    next: Column<'a>,
    alloc: Column<'a>,
    operands: Column<'a>,
    firsts: Column<'a>,
    block_first: Column<'a>,
    block_uses: Column<'a>,
    block_use_count: Column<'a>,
    block_targets: Column<'a>,
    block_target_count: Column<'a>,
    block_source: Column<'a>,
    targets: Column<'a>,
    block_count: i32,
    /// By value: whether something reads it.
    live: Column<'a, u8>,
    /// By instruction: whether it or one inside of it has an effect.
    has_effect: Column<'a, u8>,
    /// By block.
    reachable: Column<'a, u8>,
    /// What nothing has asked for yet, by its result.
    unread: Column<'a>,
    /// Values whose definition is still to be asked for its operands. Each one gets here once.
    pending: Column<'a>,
    pending_count: i32,
    /// Blocks to visit, and later where each block goes.
    queue: Column<'a>,
    places: Column<'a>,
    dropped: *mut i32,
    dropped_count: usize,
    changed: bool,
}

impl<'a> Pass<'a> {
    unsafe fn new(
        module: &'a Module,
        function: &Function,
        scratch: Column<'a>,
        dropped: *mut i32,
    ) -> Self {
        let Function {
            instr_count,
            block_count,
            value_range,
            target_count,
            ..
        } = *function;
        let column = |at: *mut i32, start: u32, len: u32| unsafe {
            Column::new(at.add(start as usize), len)
        };
        let instr = |at| column(at, function.instrs, instr_count);
        let block = |at| column(at, function.blocks, block_count);
        let (unread, rest) = scratch.split(value_range);
        let (pending, rest) = rest.split(value_range);
        let (places, rest) = rest.split(block_count);
        let (queue, rest) = rest.split(target_count + 1);
        let (live, rest) = rest.as_bytes().split(value_range);
        let (has_effect, rest) = rest.split(instr_count);
        let (reachable, _) = rest.split(block_count);
        unread.fill(NONE);
        live.fill(0);
        has_effect.fill(0);
        reachable.fill(0);
        Pass {
            flags: column(module.flags, 0, module.flag_count),
            part: instr(module.part),
            result: instr(module.result),
            uses: instr(module.uses),
            use_count: instr(module.use_count),
            buffers: instr(module.buffers),
            buffer_count: instr(module.buffer_count),
            next: instr(module.next),
            alloc: instr(module.alloc),
            operands: column(module.operands, function.operands, function.operand_count),
            firsts: column(module.firsts, function.firsts, function.first_count),
            block_first: block(module.block_first),
            block_uses: block(module.block_uses),
            block_use_count: block(module.block_use_count),
            block_targets: block(module.block_targets),
            block_target_count: block(module.block_target_count),
            block_source: block(module.block_source),
            targets: column(module.targets, function.targets, target_count),
            block_count: block_count as i32,
            live,
            has_effect,
            reachable,
            unread,
            pending,
            pending_count: 0,
            queue,
            places,
            dropped,
            dropped_count: 0,
            changed: false,
        }
    }

    fn find_reachable(&mut self) {
        let mut waiting = 0;
        if self.block_count > 0 {
            self.queue.set(0, 0);
            waiting = 1;
        }
        while waiting > 0 {
            waiting -= 1;
            let block = self.queue.get(waiting);
            if self.reachable.get(block) != 0 {
                continue;
            }
            self.reachable.set(block, 1);
            let start = self.block_targets.get(block);
            for at in start..start + self.block_target_count.get(block) {
                let target = self.targets.get(at);
                if (0..self.block_count).contains(&target) {
                    self.queue.set(waiting, target);
                    waiting += 1;
                }
            }
        }
    }

    fn nested(&self, instr: i32) -> core::ops::Range<i32> {
        let count = self.buffer_count.get(instr);
        if count == 0 {
            return 0..0;
        }
        let start = self.buffers.get(instr);
        start..start + count
    }

    fn find_effects(&mut self, first: i32) -> bool {
        let mut any = false;
        let mut instr = first;
        while instr != NONE {
            let mut has = self.flags.get(self.part.get(instr)) & HAS_EFFECT != 0;
            for buffer in self.nested(instr) {
                has |= self.find_effects(self.firsts.get(buffer));
            }
            if has {
                self.has_effect.set(instr, 1);
            }
            any |= has;
            instr = self.next.get(instr);
        }
        any
    }

    /// An instruction without a result stays even if it seems to do nothing, to be safe.
    fn stays(&self, instr: i32) -> bool {
        let result = self.result.get(instr);
        result == NONE || self.has_effect.get(instr) != 0 || self.live.get(result) != 0
    }

    fn settle(&mut self) {
        while self.pending_count > 0 {
            self.pending_count -= 1;
            let definition = self.unread.get(self.pending.get(self.pending_count));
            if definition != NONE {
                self.keep(definition);
            }
        }
    }

    fn meet(&mut self, first: i32) {
        let mut instr = first;
        while instr != NONE {
            if self.stays(instr) {
                self.keep(instr);
            } else {
                self.unread.set(self.result.get(instr), instr);
            }
            instr = self.next.get(instr);
        }
    }

    fn keep(&mut self, instr: i32) {
        self.use_all(self.uses.get(instr), self.use_count.get(instr));
        for buffer in self.nested(instr) {
            self.meet(self.firsts.get(buffer));
        }
    }

    fn use_all(&mut self, start: i32, count: i32) {
        for at in start..start + count {
            let value = self.operands.get(at);
            if self.live.get(value) == 0 {
                self.live.set(value, 1);
                self.pending.set(self.pending_count, value);
                self.pending_count += 1;
            }
        }
    }

    /// Takes the dead instructions out of a buffer and answers the first that stays.
    fn sweep(&mut self, first: i32) -> i32 {
        let mut head = NONE;
        let mut last = NONE;
        let mut instr = first;
        while instr != NONE {
            let next = self.next.get(instr);
            if self.stays(instr) {
                for buffer in self.nested(instr) {
                    let kept = self.sweep(self.firsts.get(buffer));
                    self.firsts.set(buffer, kept);
                }
                if last == NONE {
                    head = instr;
                } else {
                    self.next.set(last, instr);
                }
                last = instr;
            } else {
                self.drop_instruction(instr);
                self.changed = true;
            }
            instr = next;
        }
        if last != NONE {
            self.next.set(last, NONE);
        }
        head
    }

    fn drop_instruction(&mut self, instr: i32) {
        let alloc = self.alloc.get(instr);
        if alloc != NONE {
            unsafe { *self.dropped.add(self.dropped_count) = alloc };
            self.dropped_count += 1;
        }
        self.part.set(instr, NONE);
        for buffer in self.nested(instr) {
            self.drop_buffer(self.firsts.get(buffer));
        }
    }

    fn drop_buffer(&mut self, first: i32) {
        let mut instr = first;
        while instr != NONE {
            self.drop_instruction(instr);
            instr = self.next.get(instr);
        }
    }

    /// Closes the gaps that unreachable blocks leave, and answers how many blocks stay.
    fn keep_reachable(&mut self) -> Result<u32, Status> {
        let mut kept = 0;
        for block in 0..self.block_count {
            let stays = self.reachable.get(block) != 0;
            self.places.set(block, if stays { kept } else { NONE });
            kept += stays as i32;
        }
        if kept == self.block_count {
            return Ok(kept as u32);
        }
        let mut target_count = 0;
        for block in 0..self.block_count {
            let place = self.places.get(block);
            if place == NONE {
                continue;
            }
            for column in [
                self.block_first,
                self.block_uses,
                self.block_use_count,
                self.block_source,
            ] {
                column.set(place, column.get(block));
            }
            let start = self.block_targets.get(block);
            let count = self.block_target_count.get(block);
            self.block_targets.set(place, target_count);
            self.block_target_count.set(place, count);
            for at in start..start + count {
                let target = self.targets.get(at);
                if !(0..self.block_count).contains(&target) {
                    return Err(Status::BranchToMissingBlock);
                }
                self.targets.set(target_count, self.places.get(target));
                target_count += 1;
            }
        }
        Ok(kept as u32)
    }
}
