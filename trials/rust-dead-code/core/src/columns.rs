use core::marker::PhantomData;

pub const NONE: i32 = -1;

/// The words of one function in one column. `Column` is as large as a slice; it exists so that the check of the bounds
/// stands in one place and several columns can be changed at once.
#[derive(Clone, Copy)]
pub struct Column<'a, Word = i32> {
    at: *mut Word,
    len: u32,
    module: PhantomData<&'a Module>,
}

impl<Word: Copy> Column<'_, Word> {
    /// # Safety
    /// `at` points to `len` words that live as long as the column.
    pub unsafe fn new(at: *mut Word, len: u32) -> Self {
        Column {
            at,
            len,
            module: PhantomData,
        }
    }

    #[inline(always)]
    fn place(&self, index: i32) -> *mut Word {
        if cfg!(not(feature = "unchecked")) {
            assert!((index as u32) < self.len);
        }
        unsafe { self.at.offset(index as isize) }
    }

    #[inline(always)]
    pub fn get(&self, index: i32) -> Word {
        unsafe { *self.place(index) }
    }

    #[inline(always)]
    pub fn set(&self, index: i32, word: Word) {
        unsafe { *self.place(index) = word }
    }

    pub fn fill(&self, word: Word) {
        unsafe { core::slice::from_raw_parts_mut(self.at, self.len as usize) }.fill(word);
    }

    /// The first `len` words, and the rest.
    pub fn split(self, len: u32) -> (Self, Self) {
        assert!(len <= self.len);
        let rest = Column {
            at: unsafe { self.at.add(len as usize) },
            len: self.len - len,
            module: PhantomData,
        };
        (Column { len, ..self }, rest)
    }
}

impl<'a> Column<'a> {
    pub fn as_bytes(self) -> Column<'a, u8> {
        Column {
            at: self.at.cast(),
            len: self.len * 4,
            module: PhantomData,
        }
    }
}

/// Where the columns of a module start, in the order of `harness/layout.ts`.
#[repr(C)]
pub struct Module {
    pub flags: *mut i32,
    pub part: *mut i32,
    pub result: *mut i32,
    pub uses: *mut i32,
    pub use_count: *mut i32,
    pub buffers: *mut i32,
    pub buffer_count: *mut i32,
    pub next: *mut i32,
    pub alloc: *mut i32,
    pub operands: *mut i32,
    pub firsts: *mut i32,
    pub block_first: *mut i32,
    pub block_uses: *mut i32,
    pub block_use_count: *mut i32,
    pub block_targets: *mut i32,
    pub block_target_count: *mut i32,
    pub block_source: *mut i32,
    pub targets: *mut i32,
    pub functions: *mut Function,
    pub flag_count: u32,
}

/// Where the words of a function start in the columns, and how many there are.
#[repr(C)]
pub struct Function {
    pub instrs: u32,
    pub instr_count: u32,
    pub operands: u32,
    pub operand_count: u32,
    pub firsts: u32,
    pub first_count: u32,
    pub blocks: u32,
    pub block_count: u32,
    pub targets: u32,
    pub target_count: u32,
    pub value_range: u32,
    pub changed: u32,
}
