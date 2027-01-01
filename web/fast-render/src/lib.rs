mod diff;
mod html;
mod inline;
mod markdown;
mod mentions;

use std::cell::RefCell;

use mentions::AgentIndex;

struct State {
    index: AgentIndex,
    output: Vec<u8>,
    flags: u32,
}

impl State {
    fn new() -> Self {
        Self {
            index: AgentIndex::default(),
            output: Vec::new(),
            flags: 0,
        }
    }
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::new());
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, 0, len);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn result_ptr() -> *const u8 {
    STATE.with(|s| s.borrow().output.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn result_len() -> usize {
    STATE.with(|s| s.borrow().output.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn result_flags() -> u32 {
    STATE.with(|s| s.borrow().flags)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn set_agent_ids(ptr: *const u8, len: usize) {
    let bytes = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };
    if let Ok(text) = std::str::from_utf8(bytes) {
        STATE.with(|s| s.borrow_mut().index.set_ids(text));
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn set_origin(ptr: *const u8, len: usize) {
    let bytes = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };
    if let Ok(text) = std::str::from_utf8(bytes) {
        STATE.with(|s| s.borrow_mut().index.set_origin(text));
    }
}

/// Renders Markdown to HTML.
/// `wrap_root`: 1 wraps in `<div class="markdown-module_root__... prose-module_root__...">`, 0 emits bare blocks.
/// Sets `result_flags()` bit 0 (`1`) if any `.agent-chip` anchors were emitted.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn render_markdown(
    ptr: *const u8,
    len: usize,
    opts: u32,
    wrap_root: u32,
) -> usize {
    let bytes = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };
    let text = std::str::from_utf8(bytes).unwrap_or("");
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let (html, has_chips) = markdown::render_document(text, opts, &st.index, wrap_root != 0);
        st.flags = u32::from(has_chips);
        st.output = html.into_bytes();
        st.output.len()
    })
}

/// Returns the UTF-8 byte offset where settled blocks end (0 if nothing is settled yet).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn find_settled_split(ptr: *const u8, len: usize) -> usize {
    let bytes = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };
    let text = std::str::from_utf8(bytes).unwrap_or("");
    markdown::find_settled_split(text)
}

/// Renders unified diff rows in `[from_row..to_row)` (`to_row < 0` means to end) directly to HTML.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn render_diff(
    ptr: *const u8,
    len: usize,
    can_ask: u32,
    from_row: usize,
    to_row: isize,
) -> usize {
    let bytes = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };
    let text = std::str::from_utf8(bytes).unwrap_or("");
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let html = diff::render_diff_html(text, can_ask != 0, from_row, to_row);
        st.flags = 0;
        st.output = html.into_bytes();
        st.output.len()
    })
}
