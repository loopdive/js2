// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! The functions and the data a program reaches from its start, each with a number, and the queues that find them.
use std::collections::HashMap;

use rustc_abi::HasDataLayout;
use rustc_hir::attrs::lang_items::LangItem;
use rustc_middle::middle::codegen_fn_attrs::CodegenFnAttrFlags;
use rustc_middle::middle::exported_symbols::ExportedSymbol;
use rustc_middle::ty::layout::{HasTyCtxt, HasTypingEnv, LayoutError, LayoutOfHelpers};
use rustc_middle::ty::{self, Instance, InstanceKind, Ty, TyCtxt, TypingEnv, Unnormalized};
use rustc_span::def_id::{DefId, LOCAL_CRATE};
use rustc_span::{DUMMY_SP, Span};
use serde_json::{Value, json};

use crate::constants::Data;

pub struct Program<'tcx> {
    pub tcx: TyCtxt<'tcx>,
    pub types: Vec<Value>,
    pub type_indexes: HashMap<Ty<'tcx>, usize>,
    pub data_indexes: HashMap<Data, usize>,
    pub data_queue: Vec<Data>,
    function_indexes: HashMap<Instance<'tcx>, usize>,
    function_queue: Vec<Instance<'tcx>>,
    /// The functions and variables with a fixed name, which `extern` blocks of other crates declare.
    by_symbol: HashMap<String, DefId>,
}

pub fn whole_program(tcx: TyCtxt<'_>) -> Value {
    let mut program = Program {
        tcx,
        types: vec![],
        type_indexes: HashMap::new(),
        data_indexes: HashMap::new(),
        data_queue: vec![],
        function_indexes: HashMap::new(),
        function_queue: vec![],
        by_symbol: symbols(tcx),
    };
    let start = program.start();
    let exports: Vec<Value> = exported(tcx)
        .map(|(name, def)| json!({ "name": name, "function": program.function(Instance::mono(tcx, def)) }))
        .collect();
    let (mut functions, mut data) = (vec![], vec![]);
    while functions.len() < program.function_queue.len() || data.len() < program.data_queue.len() {
        if let Some(&instance) = program.function_queue.get(functions.len()) {
            functions.push(program.function_row(instance));
        } else {
            data.push(program.data_row(program.data_queue[data.len()]));
        }
    }
    json!({
        "version": 1, "start": start, "exports": exports, "types": program.types, "functions": functions, "data": data,
    })
}

/// What the crate itself exports under a fixed name.
fn exported(tcx: TyCtxt<'_>) -> impl Iterator<Item = (String, DefId)> {
    tcx.hir_body_owners().map(|def| def.to_def_id()).filter(move |&def| {
        tcx.def_kind(def).is_fn_like()
            && !tcx.is_closure_like(def)
            && tcx.codegen_fn_attrs(def).flags.contains(CodegenFnAttrFlags::NO_MANGLE)
    })
    .map(move |def| (tcx.symbol_name(Instance::mono(tcx, def)).name.to_owned(), def))
}

fn symbols(tcx: TyCtxt<'_>) -> HashMap<String, DefId> {
    let mut found: HashMap<String, DefId> = HashMap::new();
    for &krate in tcx.crates(()) {
        for (symbol, _) in tcx.exported_non_generic_symbols(krate) {
            if let &ExportedSymbol::NonGeneric(def) = symbol
                && !tcx.is_foreign_item(def)
            {
                found.insert(symbol.symbol_name_for_local_instance(tcx).name.to_owned(), def);
                // The allocator of the standard library: its calls go to `__rust_alloc`, its code is `__rdl_alloc`.
                if let Some(name) = tcx.item_name(def).as_str().strip_prefix("__rdl_") {
                    found.insert(format!("__rust_{name}"), def);
                }
            }
        }
    }
    found.extend(exported(tcx));
    // The function for panics that a program without the standard library has.
    if let Some(handler) = tcx.lang_items().panic_impl().filter(|handler| handler.is_local()) {
        found.insert(tcx.symbol_name(Instance::mono(tcx, handler)).name.to_owned(), handler);
    }
    found
}

impl<'tcx> Program<'tcx> {
    pub fn function(&mut self, instance: Instance<'tcx>) -> usize {
        let instance = self.definition(instance);
        let next = self.function_queue.len();
        let index = *self.function_indexes.entry(instance).or_insert(next);
        if index == next {
            self.function_queue.push(instance);
        }
        index
    }

    /// The function that an `extern` declaration means, if some crate of the program defines it.
    fn definition(&self, instance: Instance<'tcx>) -> Instance<'tcx> {
        let tcx = self.tcx;
        let InstanceKind::Item(def) = instance.def else { return instance };
        if !tcx.is_foreign_item(def) {
            return instance;
        }
        self.with_name_of(def).map_or(instance, |def| Instance::mono(tcx, def))
    }

    /// What some crate defines under the name of an `extern` declaration.
    pub fn with_name_of(&self, declaration: DefId) -> Option<DefId> {
        let tcx = self.tcx;
        let name = tcx.symbol_name(Instance::mono(tcx, declaration)).name;
        self.by_symbol.get(name).or_else(|| self.by_symbol.get(tcx.item_name(declaration).as_str())).copied()
    }

    /// The function of the C or compiler library with that name, if a crate of the program has it.
    pub fn library_function(&mut self, name: &str) -> Option<usize> {
        let def = *self.by_symbol.get(name)?;
        Some(self.function(Instance::mono(self.tcx, def)))
    }

    /// `main`, called by the standard library's start.
    fn start(&mut self) -> Value {
        let tcx = self.tcx;
        let Some((main, _)) = tcx.entry_fn(()) else { return Value::Null };
        let result = tcx.fn_sig(main).no_bound_vars().unwrap().output();
        let result = self.normal(result.no_bound_vars().unwrap());
        let start = tcx.require_lang_item(LangItem::Start, DUMMY_SP);
        let start = Instance::expect_resolve(tcx, self.typing_env(), start, tcx.mk_args(&[result.into()]), DUMMY_SP);
        json!({ "function": self.function(start), "main": self.function(Instance::mono(tcx, main)) })
    }

    pub fn normal(&self, ty: Ty<'tcx>) -> Ty<'tcx> {
        self.tcx.normalize_erasing_regions(self.typing_env(), Unnormalized::new_wip(ty))
    }

    fn function_row(&mut self, instance: Instance<'tcx>) -> Value {
        let tcx = self.tcx;
        let name = tcx.symbol_name(instance).name;
        let mut row = json!({ "symbol": name, "name": ty::print::with_no_trimmed_paths!(instance.to_string()) });
        let own = matches!(instance.def, InstanceKind::Item(_));
        if own && tcx.is_foreign_item(instance.def_id()) {
            let module = tcx.wasm_import_module_map(instance.def_id().krate).get(&instance.def_id());
            let given = tcx.codegen_fn_attrs(instance.def_id()).symbol_name;
            let name = given.unwrap_or_else(|| tcx.item_name(instance.def_id()));
            row["extern"] = json!({ "name": name.as_str(), "module": module });
            row["signature"] = self.foreign_signature(instance);
        } else if own && !tcx.is_mir_available(instance.def_id()) {
            row["extern"] = json!({ "name": name });
        } else {
            row["body"] = self.body(instance);
            row["local"] = json!(instance.def_id().krate == LOCAL_CRATE);
        }
        row
    }

    fn foreign_signature(&mut self, instance: Instance<'tcx>) -> Value {
        let signature = instance.ty(self.tcx, self.typing_env()).fn_sig(self.tcx);
        let signature = self.tcx.instantiate_bound_regions_with_erased(signature);
        json!({
            "parameters": signature.inputs().iter().map(|&ty| self.type_index(ty)).collect::<Vec<_>>(),
            "result": self.type_index(signature.output()),
        })
    }
}

impl<'tcx> HasTyCtxt<'tcx> for Program<'tcx> {
    fn tcx(&self) -> TyCtxt<'tcx> {
        self.tcx
    }
}
impl<'tcx> HasTypingEnv<'tcx> for Program<'tcx> {
    fn typing_env(&self) -> TypingEnv<'tcx> {
        TypingEnv::fully_monomorphized()
    }
}
impl HasDataLayout for Program<'_> {
    fn data_layout(&self) -> &rustc_abi::TargetDataLayout {
        &self.tcx.data_layout
    }
}
impl<'tcx> LayoutOfHelpers<'tcx> for Program<'tcx> {
    fn handle_layout_err(&self, error: LayoutError<'tcx>, _: Span, ty: Ty<'tcx>) -> ! {
        panic!("no layout for {ty}: {error}")
    }
}
