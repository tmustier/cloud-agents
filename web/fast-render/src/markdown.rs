use std::collections::HashMap;

use crate::html::{
    CLS_CODE, CLS_FORMULA_DISPLAY, CLS_H_LEVELS, CLS_HEADING, CLS_LI, CLS_LIST, CLS_P, CLS_QUOTE,
    CLS_ROOT, CLS_SEP, CLS_TABLE, CLS_TABLE_WRAP, CLS_TASK_BOX, CLS_TASK_IND, CLS_TASK_LI, CLS_TD,
    CLS_TH, CLS_TR, CHECK_SVG, display_width, escape_attr, escape_text, push_code_block,
};
use crate::inline::{
    InlineCtx, OPT_WRITING, RefMap, normalize_ref_label, render_inline, repair_open_tail,
};
use crate::mentions::AgentIndex;

const MAX_NESTING: usize = 32;
const MAX_TABLE_COLS: usize = 64;
const MAX_TABLE_CELLS: usize = 20_000;

/// Normalizes CRLF/CR to LF.
pub fn normalize_newlines(s: &str) -> std::borrow::Cow<'_, str> {
    if !s.contains('\r') {
        std::borrow::Cow::Borrowed(s)
    } else {
        std::borrow::Cow::Owned(s.replace("\r\n", "\n").replace('\r', "\n"))
    }
}

/// Renders a full Markdown document into Elanor-classed HTML.
/// Returns `(html, has_chips)`.
pub fn render_document(
    input: &str,
    opts: u32,
    index: &AgentIndex,
    wrap_root: bool,
) -> (String, bool) {
    let norm = normalize_newlines(input);
    let lines: Vec<&str> = norm.split('\n').collect();
    let (refs, ref_lines) = collect_references(&lines);

    let mut out = String::with_capacity(norm.len() + norm.len() / 2 + 128);
    let mut has_chips = false;
    if wrap_root {
        out.push_str(r#"<div class=""#);
        out.push_str(CLS_ROOT);
        out.push_str(r#"" data-text-context="prose">"#);
    }

    render_blocks(&mut out, &lines, Some(&ref_lines), &refs, opts, index, 0, &mut has_chips);

    if wrap_root {
        out.push_str("</div>");
    }
    (out, has_chips)
}

/// Splits a streaming markdown text into a settled byte boundary (at a top-level `\n\n` outside fences)
/// so settled blocks can be cached in React without re-parsing on every streamed chunk.
/// Returns the byte offset of the split (0 if no settled prefix yet).
pub fn find_settled_split(input: &str) -> usize {
    let bytes = input.as_bytes();
    let mut fence_char: u8 = 0;
    let mut fence_len: usize = 0;
    let mut breaks: Vec<usize> = Vec::new();
    let mut i = 0usize;
    let mut prev_blank = false;

    while i < bytes.len() {
        let line_start = i;
        while i < bytes.len() && bytes[i] != b'\n' {
            i += 1;
        }
        let line_end = i;
        if i < bytes.len() && bytes[i] == b'\n' {
            i += 1;
        }
        let line = &input[line_start..line_end].trim_end_matches('\r');
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();

        if fence_char == 0 {
            if indent <= 3 {
                if let Some((ch, flen)) = fence_open(trimmed) {
                    fence_char = ch;
                    fence_len = flen;
                    prev_blank = false;
                    continue;
                }
            }
            let is_blank = trimmed.is_empty();
            if is_blank && !prev_blank && line_start > 0 {
                breaks.push(i);
            }
            prev_blank = is_blank;
        } else {
            if indent <= 3 && is_fence_close(trimmed, fence_char, fence_len) {
                fence_char = 0;
                fence_len = 0;
            }
            prev_blank = false;
        }
    }

    // Keep the last 2 blocks open so reference definitions / setext / list continuations settle safely.
    if breaks.len() >= 2 {
        breaks[breaks.len() - 2]
    } else {
        0
    }
}

fn collect_references(lines: &[&str]) -> (RefMap, Vec<bool>) {
    let mut refs = HashMap::new();
    let mut skip = vec![false; lines.len()];
    let mut fence_char = 0u8;
    let mut fence_len = 0usize;

    for (idx, &line) in lines.iter().enumerate() {
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();
        if fence_char != 0 {
            if indent <= 3 && is_fence_close(trimmed, fence_char, fence_len) {
                fence_char = 0;
                fence_len = 0;
            }
            continue;
        }
        if indent <= 3 {
            if let Some((ch, flen)) = fence_open(trimmed) {
                fence_char = ch;
                fence_len = flen;
                continue;
            }
            if let Some((label, url, title)) = parse_ref_def(trimmed) {
                refs.entry(label).or_insert((url, title));
                skip[idx] = true;
            }
        }
    }
    (refs, skip)
}

fn parse_ref_def(trimmed: &str) -> Option<(String, String, Option<String>)> {
    if !trimmed.starts_with('[') {
        return None;
    }
    let close = trimmed.find("]:")?;
    let raw_label = &trimmed[1..close];
    if raw_label.is_empty() || raw_label.len() > 1024 || raw_label.contains('[') {
        return None;
    }
    let rest = trimmed[close + 2..].trim();
    if rest.is_empty() {
        return None;
    }
    let (url, after_url) = if let Some(r) = rest.strip_prefix('<') {
        let end = r.find('>')?;
        (&r[..end], r[end + 1..].trim())
    } else {
        let end = rest.find(|c: char| c.is_ascii_whitespace()).unwrap_or(rest.len());
        (&rest[..end], rest[end..].trim())
    };
    if url.is_empty() {
        return None;
    }
    let title = if !after_url.is_empty() {
        let bytes = after_url.as_bytes();
        let close_q = match bytes[0] {
            b'"' => b'"',
            b'\'' => b'\'',
            b'(' => b')',
            _ => return None,
        };
        if bytes.len() >= 2 && bytes[bytes.len() - 1] == close_q {
            Some(after_url[1..bytes.len() - 1].to_owned())
        } else {
            return None;
        }
    } else {
        None
    };
    Some((normalize_ref_label(raw_label), url.to_owned(), title))
}

#[allow(clippy::too_many_arguments)]
fn render_blocks(
    out: &mut String,
    lines: &[&str],
    skip: Option<&[bool]>,
    refs: &RefMap,
    opts: u32,
    index: &AgentIndex,
    depth: usize,
    has_chips: &mut bool,
) {
    if depth > MAX_NESTING {
        return;
    }
    let writing = (opts & OPT_WRITING) != 0;
    let n = lines.len();
    let mut i = 0usize;

    while i < n {
        if skip.is_some_and(|s| s[i]) {
            i += 1;
            continue;
        }
        let line = lines[i];
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();

        // Blank line
        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        // Standalone `<br>` / `<br/>` line
        if indent <= 3 && is_standalone_br(trimmed) {
            out.push_str("<br>");
            i += 1;
            continue;
        }

        // Fenced code block (``` or ~~~)
        if indent <= 3 {
            if let Some((fch, flen)) = fence_open(trimmed) {
                let info = trimmed[flen..].trim();
                let lang = info.split_ascii_whitespace().next().unwrap_or("").to_ascii_lowercase();
                i += 1;
                let mut code = String::new();
                let mut closed = false;
                while i < n {
                    let cl = lines[i];
                    let ct = cl.trim_start_matches(' ');
                    if cl.len() - ct.len() <= 3 && is_fence_close(ct, fch, flen) {
                        closed = true;
                        i += 1;
                        break;
                    }
                    if !code.is_empty() {
                        code.push('\n');
                    }
                    // Strip up to `indent` leading spaces per CommonMark.
                    let strip = indent.min(cl.len() - cl.trim_start_matches(' ').len());
                    code.push_str(&cl[strip..]);
                    i += 1;
                }
                if !closed && writing && code.trim().is_empty() {
                    out.push_str(r#"<span data-reveal="hold"></span>"#);
                    continue;
                }
                if closed && lang == "math" {
                    let source = format!("$$\n{code}\n$$");
                    push_display_math(out, &source, code.trim());
                } else {
                    push_code_block(out, &code, if lang.is_empty() { None } else { Some(&lang) });
                }
                continue;
            }
        }

        // Display math `$$...$$` or `\[...\]`
        if indent <= 3 && (trimmed.starts_with("$$") || trimmed.starts_with(r"\[")) {
            if let Some((source, tex, next_i)) = parse_display_math(lines, i) {
                push_display_math(out, &source, &tex);
                i = next_i;
                continue;
            }
            if writing && i + 1 >= n {
                out.push_str(r#"<span data-reveal="hold"></span>"#);
                i += 1;
                continue;
            }
        }

        // Indented code block (4+ spaces or leading tab)
        if indent >= 4 || line.starts_with('\t') {
            let mut code_lines: Vec<&str> = Vec::new();
            while i < n {
                let l = lines[i];
                if l.trim().is_empty() {
                    code_lines.push("");
                    i += 1;
                } else if let Some(rest) = strip_four_spaces(l) {
                    code_lines.push(rest);
                    i += 1;
                } else {
                    break;
                }
            }
            while code_lines.last().is_some_and(|l| l.is_empty()) {
                code_lines.pop();
            }
            let code = code_lines.join("\n");
            push_code_block(out, &code, None);
            continue;
        }

        // ATX Heading `#`..`######`
        if indent <= 3 {
            if let Some((level, content)) = parse_atx_heading(trimmed) {
                let is_tail = writing && i + 1 >= n;
                if is_tail && content.is_empty() {
                    out.push_str(r#"<span data-reveal="hold"></span>"#);
                    i += 1;
                    continue;
                }
                emit_heading(out, level, content, refs, opts, index, is_tail, has_chips);
                i += 1;
                continue;
            }
        }

        // Thematic break (`---`, `***`, `___`)
        if indent <= 3 && is_thematic_break(trimmed) {
            out.push_str(r#"<div data-orientation="horizontal" role="separator" aria-orientation="horizontal" data-reveal="with-next" class=""#);
            out.push_str(CLS_SEP);
            out.push_str(r#""></div>"#);
            i += 1;
            continue;
        }

        // Blockquote `>`
        if indent <= 3 && trimmed.starts_with('>') {
            let mut inner: Vec<&str> = Vec::new();
            while i < n {
                let l = lines[i];
                let t = l.trim_start_matches(' ');
                if l.len() - t.len() <= 3 && t.starts_with('>') {
                    let after = &t[1..];
                    inner.push(after.strip_prefix(' ').unwrap_or(after));
                    i += 1;
                } else {
                    break;
                }
            }
            let inner_opts = if writing && i < n {
                opts & !OPT_WRITING
            } else {
                opts
            };
            out.push_str(r#"<blockquote data-reveal="with-next" class=""#);
            out.push_str(CLS_QUOTE);
            out.push_str(r#"">"#);
            render_blocks(out, &inner, None, refs, inner_opts, index, depth + 1, has_chips);
            out.push_str("</blockquote>");
            continue;
        }

        // GFM Table (header row + delimiter row)
        if indent <= 3 && i + 1 < n && trimmed.contains('|') {
            if let Some(aligns) = parse_table_delim(lines[i + 1]) {
                let header_cells = split_table_row(trimmed);
                if header_cells.len() == aligns.len() && !aligns.is_empty() && aligns.len() <= MAX_TABLE_COLS {
                    let mut body_rows: Vec<Vec<String>> = Vec::new();
                    let mut j = i + 2;
                    let mut total_cells = header_cells.len();
                    while j < n && total_cells < MAX_TABLE_CELLS {
                        let rl = lines[j];
                        let rt = rl.trim_start_matches(' ');
                        if rt.is_empty() || !rt.contains('|') || is_block_starter(rt) {
                            break;
                        }
                        let mut cells = split_table_row(rt);
                        cells.truncate(aligns.len());
                        while cells.len() < aligns.len() {
                            cells.push(String::new());
                        }
                        total_cells += cells.len();
                        body_rows.push(cells);
                        j += 1;
                    }
                    let is_tail = writing && j >= n;
                    if is_tail && body_rows.is_empty() {
                        out.push_str(r#"<span data-reveal="hold"></span>"#);
                    } else {
                        emit_table(out, &header_cells, &aligns, &body_rows, refs, opts, index, has_chips);
                    }
                    i = j;
                    continue;
                }
            }
        }

        // Ordered or Unordered List
        if indent <= 3 {
            if let Some(first_marker) = parse_list_marker(line) {
                let next_i = parse_and_emit_list(
                    out,
                    lines,
                    i,
                    first_marker,
                    refs,
                    opts,
                    index,
                    depth,
                    has_chips,
                );
                i = next_i;
                continue;
            }
        }

        // Paragraph (or Setext heading)
        let mut para_lines: Vec<&str> = Vec::new();
        let mut setext_level: Option<u8> = None;
        while i < n {
            if skip.is_some_and(|s| s[i]) {
                break;
            }
            let l = lines[i];
            let t = l.trim_start_matches(' ');
            let ind = l.len() - t.len();
            if t.is_empty() {
                break;
            }
            if !para_lines.is_empty() && ind <= 3 {
                if let Some(lvl) = parse_setext_underline(t) {
                    setext_level = Some(lvl);
                    i += 1;
                    break;
                }
                if is_paragraph_interrupt(t, lines, i) {
                    break;
                }
            }
            para_lines.push(t);
            i += 1;
        }

        let is_tail = writing && i >= n;
        let joined = para_lines.join("\n");
        if let Some(level) = setext_level {
            emit_heading(out, level, &joined, refs, opts, index, is_tail, has_chips);
        } else {
            emit_paragraph(out, &joined, refs, opts, index, is_tail, has_chips);
        }
    }
}

fn emit_heading(
    out: &mut String,
    level: u8,
    content: &str,
    refs: &RefMap,
    opts: u32,
    index: &AgentIndex,
    is_tail: bool,
    has_chips: &mut bool,
) {
    let idx = (level as usize).saturating_sub(1).min(5);
    out.push('<');
    out.push('h');
    out.push((b'1' + idx as u8) as char);
    out.push_str(r#" dir="auto" class=""#);
    out.push_str(CLS_HEADING);
    out.push(' ');
    out.push_str(CLS_H_LEVELS[idx]);
    out.push_str(r#"">"#);

    let (repaired, held) = if is_tail {
        repair_open_tail(content)
    } else {
        (content.to_owned(), false)
    };
    let mut ictx = InlineCtx {
        opts: if is_tail { opts } else { opts & !OPT_WRITING },
        index,
        refs,
        in_link: false,
        depth: 0,
        has_chips,
    };
    render_inline(out, &repaired, &mut ictx, false);
    if held {
        out.push_str(r#"<span data-reveal="hold"></span>"#);
    }
    out.push_str("</h");
    out.push((b'1' + idx as u8) as char);
    out.push('>');
}

fn emit_paragraph(
    out: &mut String,
    content: &str,
    refs: &RefMap,
    opts: u32,
    index: &AgentIndex,
    is_tail: bool,
    has_chips: &mut bool,
) {
    if is_tail && matches!(content.trim(), "-" | "--" | "*" | "+" | ">" | "#" | "##" | "###") {
        out.push_str(r#"<span data-reveal="hold"></span>"#);
        return;
    }
    out.push_str(r#"<p class=""#);
    out.push_str(CLS_P);
    out.push_str(r#"" dir="auto">"#);

    let (repaired, held) = if is_tail {
        repair_open_tail(content)
    } else {
        (content.to_owned(), false)
    };
    let mut ictx = InlineCtx {
        opts: if is_tail { opts } else { opts & !OPT_WRITING },
        index,
        refs,
        in_link: false,
        depth: 0,
        has_chips,
    };
    render_inline(out, &repaired, &mut ictx, !is_tail);
    if held {
        out.push_str(r#"<span data-reveal="hold"></span>"#);
    }
    out.push_str("</p>");
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ListKind {
    Unordered(u8),
    Ordered(u8), // delimiter `.` or `)`
}

#[derive(Clone, Copy)]
struct ListMarker {
    kind: ListKind,
    start: u32,
    content_col: usize,
    indent: usize,
}

fn parse_list_marker(line: &str) -> Option<ListMarker> {
    let bytes = line.as_bytes();
    let mut indent = 0usize;
    while indent < bytes.len() && bytes[indent] == b' ' {
        indent += 1;
    }
    if indent >= bytes.len() {
        return None;
    }
    let b = bytes[indent];
    if matches!(b, b'-' | b'*' | b'+') {
        // Must not be a thematic break.
        if is_thematic_break(&line[indent..]) {
            return None;
        }
        let after = indent + 1;
        if after == bytes.len() || bytes[after] == b' ' || bytes[after] == b'\t' {
            let mut col = after;
            if col < bytes.len() && (bytes[col] == b' ' || bytes[col] == b'\t') {
                col += 1;
            }
            return Some(ListMarker {
                kind: ListKind::Unordered(b),
                start: 1,
                content_col: col,
                indent,
            });
        }
        return None;
    }
    if b.is_ascii_digit() {
        let mut d = indent;
        while d < bytes.len() && bytes[d].is_ascii_digit() && d - indent < 9 {
            d += 1;
        }
        if d < bytes.len() && matches!(bytes[d], b'.' | b')') {
            let delim = bytes[d];
            let after = d + 1;
            if after == bytes.len() || bytes[after] == b' ' || bytes[after] == b'\t' {
                let start = line[indent..d].parse::<u32>().ok()?;
                let mut col = after;
                if col < bytes.len() && (bytes[col] == b' ' || bytes[col] == b'\t') {
                    col += 1;
                }
                return Some(ListMarker {
                    kind: ListKind::Ordered(delim),
                    start,
                    content_col: col,
                    indent,
                });
            }
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn parse_and_emit_list(
    out: &mut String,
    lines: &[&str],
    start_i: usize,
    first: ListMarker,
    refs: &RefMap,
    opts: u32,
    index: &AgentIndex,
    depth: usize,
    has_chips: &mut bool,
) -> usize {
    let n = lines.len();
    let mut items: Vec<Vec<&str>> = Vec::new();
    let mut loose = false;
    let mut i = start_i;

    while i < n {
        let marker = match parse_list_marker(lines[i]) {
            Some(m) if m.kind == first.kind && m.indent == first.indent => m,
            _ => break,
        };
        let mut item_lines: Vec<&str> = Vec::new();
        let first_rest = if marker.content_col <= lines[i].len() {
            &lines[i][marker.content_col..]
        } else {
            ""
        };
        item_lines.push(first_rest);
        i += 1;

        let mut saw_blank = false;
        while i < n {
            let l = lines[i];
            let t = l.trim_start_matches(' ');
            let ind = l.len() - t.len();
            if t.is_empty() {
                saw_blank = true;
                item_lines.push("");
                i += 1;
                continue;
            }
            if ind >= marker.content_col {
                if saw_blank {
                    loose = true;
                }
                item_lines.push(&l[marker.content_col.min(l.len())..]);
                saw_blank = false;
                i += 1;
                continue;
            }
            if !saw_blank
                && ind <= 3
                && parse_list_marker(l).is_none()
                && !is_block_starter(t)
            {
                item_lines.push(t);
                i += 1;
                continue;
            }
            break;
        }
        while item_lines.last().is_some_and(|l| l.is_empty()) {
            item_lines.pop();
        }
        if saw_blank && i < n {
            if let Some(m) = parse_list_marker(lines[i]) {
                if m.kind == first.kind && m.indent == first.indent {
                    loose = true;
                }
            }
        }
        items.push(item_lines);
    }

    let ordered = matches!(first.kind, ListKind::Ordered(_));
    if ordered {
        out.push_str(r#"<ol class=""#);
        out.push_str(CLS_LIST);
        out.push('"');
        if first.start != 1 {
            out.push_str(r#" start=""#);
            out.push_str(&first.start.to_string());
            out.push('"');
        }
        let max_num = first.start as usize + items.len().saturating_sub(1);
        if max_num >= 100 {
            out.push_str(r#" data-digits="3+""#);
        }
        out.push('>');
    } else {
        out.push_str(r#"<ul class=""#);
        out.push_str(CLS_LIST);
        out.push_str(r#"">"#);
    }

    let writing = (opts & OPT_WRITING) != 0;
    let last_item = items.len().saturating_sub(1);
    for (idx, mut item_lines) in items.into_iter().enumerate() {
        let is_tail = writing && i >= n && idx == last_item;
        let item_opts = if is_tail { opts } else { opts & !OPT_WRITING };

        // Check GFM task checkbox (`[ ] ` or `[x] ` / `[X] `)
        let task = item_lines.first().and_then(|first_line| {
            let b = first_line.as_bytes();
            if b.len() >= 4 && b[0] == b'[' && b[2] == b']' && (b[3] == b' ' || b[3] == b'\t') {
                match b[1] {
                    b' ' => Some((false, &first_line[4..])),
                    b'x' | b'X' => Some((true, &first_line[4..])),
                    _ => None,
                }
            } else {
                None
            }
        });
        if let Some((_, rest)) = task {
            item_lines[0] = rest;
        }

        if let Some((checked, _)) = task {
            out.push_str(r#"<li dir="auto" class=""#);
            out.push_str(CLS_TASK_LI);
            out.push_str(r#"">"#);
            emit_list_item_body(out, &item_lines, loose, refs, item_opts, index, depth, is_tail, has_chips);
            let state_attr = if checked { "data-checked=\"\"" } else { "data-unchecked=\"\"" };
            let aria_checked = if checked { "true" } else { "false" };
            out.push_str("<span ");
            out.push_str(state_attr);
            out.push_str(r#" role="checkbox" tabindex="0" aria-checked=""#);
            out.push_str(aria_checked);
            out.push_str(r#"" data-reveal="with-next" class=""#);
            out.push_str(CLS_TASK_BOX);
            out.push_str(r#""><span "#);
            out.push_str(state_attr);
            out.push_str(r#" class=""#);
            out.push_str(CLS_TASK_IND);
            out.push_str(r#"">"#);
            out.push_str(CHECK_SVG);
            out.push_str("</span></span></li>");
        } else {
            out.push_str(r#"<li dir="auto" data-reveal="with-next" class=""#);
            out.push_str(CLS_LI);
            out.push_str(r#"">"#);
            emit_list_item_body(out, &item_lines, loose, refs, item_opts, index, depth, is_tail, has_chips);
            out.push_str("</li>");
        }
    }

    out.push_str(if ordered { "</ol>" } else { "</ul>" });
    i
}

#[allow(clippy::too_many_arguments)]
fn emit_list_item_body(
    out: &mut String,
    item_lines: &[&str],
    loose: bool,
    refs: &RefMap,
    opts: u32,
    index: &AgentIndex,
    depth: usize,
    is_tail: bool,
    has_chips: &mut bool,
) {
    // Tight simple list item (no blank lines, no nested block starters): render inline directly without `<p>`.
    let has_nested_block = item_lines.iter().any(|l| {
        let t = l.trim_start_matches(' ');
        t.is_empty()
            || parse_list_marker(l).is_some()
            || is_block_starter(t)
    });
    if !loose && !has_nested_block {
        let joined = item_lines.join("\n");
        let (repaired, held) = if is_tail {
            repair_open_tail(&joined)
        } else {
            (joined, false)
        };
        let mut ictx = InlineCtx {
            opts,
            index,
            refs,
            in_link: false,
            depth: 0,
            has_chips,
        };
        render_inline(out, &repaired, &mut ictx, false);
        if held {
            out.push_str(r#"<span data-reveal="hold"></span>"#);
        }
    } else if !loose {
        // Tight list item with nested list/code: unwrap leading paragraph before nested blocks.
        let mut first_block_end = 0;
        while first_block_end < item_lines.len() {
            let l = item_lines[first_block_end];
            let t = l.trim_start_matches(' ');
            if t.is_empty() || parse_list_marker(l).is_some() || is_block_starter(t) {
                break;
            }
            first_block_end += 1;
        }
        if first_block_end > 0 {
            let joined = item_lines[..first_block_end].join("\n");
            let mut ictx = InlineCtx {
                opts: opts & !OPT_WRITING,
                index,
                refs,
                in_link: false,
                depth: 0,
                has_chips,
            };
            render_inline(out, &joined, &mut ictx, false);
        }
        if first_block_end < item_lines.len() {
            render_blocks(
                out,
                &item_lines[first_block_end..],
                None,
                refs,
                opts,
                index,
                depth + 1,
                has_chips,
            );
        }
    } else {
        render_blocks(out, item_lines, None, refs, opts, index, depth + 1, has_chips);
    }
}

#[derive(Clone, Copy)]
enum Align {
    None,
    Start,
    Center,
    End,
}

impl Align {
    fn attr(self) -> Option<&'static str> {
        match self {
            Align::None => None,
            Align::Start => Some("start"),
            Align::Center => Some("center"),
            Align::End => Some("end"),
        }
    }
}

fn parse_table_delim(line: &str) -> Option<Vec<Align>> {
    let trimmed = line.trim();
    if !trimmed.contains('-') || !trimmed.contains('|') {
        return None;
    }
    let cells = split_table_row(trimmed);
    if cells.is_empty() {
        return None;
    }
    let mut aligns = Vec::with_capacity(cells.len());
    for cell in cells {
        let c = cell.trim();
        if c.is_empty() {
            return None;
        }
        let left = c.starts_with(':');
        let right = c.ends_with(':');
        let mid = c.trim_start_matches(':').trim_end_matches(':');
        if mid.is_empty() || !mid.bytes().all(|b| b == b'-') {
            return None;
        }
        aligns.push(match (left, right) {
            (true, true) => Align::Center,
            (true, false) => Align::Start,
            (false, true) => Align::End,
            (false, false) => Align::None,
        });
    }
    Some(aligns)
}

fn split_table_row(line: &str) -> Vec<String> {
    let trimmed = line.trim();
    let trimmed = trimmed.strip_prefix('|').unwrap_or(trimmed);
    let trimmed = if trimmed.ends_with('|') && !trimmed.ends_with(r"\|") {
        &trimmed[..trimmed.len() - 1]
    } else {
        trimmed
    };
    let mut cells = Vec::new();
    let mut cur = String::new();
    let bytes = trimmed.as_bytes();
    let mut i = 0;
    let mut in_code = false;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            in_code = !in_code;
            cur.push('`');
            i += 1;
        } else if !in_code && bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1] == b'|' {
            cur.push('|');
            i += 2;
        } else if !in_code && bytes[i] == b'|' {
            cells.push(cur.trim().to_owned());
            cur.clear();
            i += 1;
        } else {
            let ch = trimmed[i..].chars().next().unwrap();
            cur.push(ch);
            i += ch.len_utf8();
        }
    }
    cells.push(cur.trim().to_owned());
    cells
}

#[allow(clippy::too_many_arguments)]
fn emit_table(
    out: &mut String,
    header: &[String],
    aligns: &[Align],
    rows: &[Vec<String>],
    refs: &RefMap,
    opts: u32,
    index: &AgentIndex,
    has_chips: &mut bool,
) {
    let cols = aligns.len();
    let mut widths = vec![0usize; cols];
    for (c, cell) in header.iter().enumerate().take(cols) {
        widths[c] = widths[c].max(display_width(cell));
    }
    for row in rows {
        for (c, cell) in row.iter().enumerate().take(cols) {
            widths[c] = widths[c].max(display_width(cell));
        }
    }
    let measures: Vec<&'static str> = widths
        .iter()
        .map(|&w| {
            if w <= 16 {
                "nowrap"
            } else if w <= 24 {
                "24"
            } else {
                "16"
            }
        })
        .collect();

    out.push_str(r#"<div data-fade="" class=""#);
    out.push_str(CLS_TABLE_WRAP);
    out.push_str(r#""><table data-reveal="with-next" class=""#);
    out.push_str(CLS_TABLE);
    out.push_str(r#""><thead><tr data-reveal="whole" class=""#);
    out.push_str(CLS_TR);
    out.push_str(r#"">"#);

    let cell_opts = opts & !OPT_WRITING;
    for c in 0..cols {
        out.push_str(r#"<th scope="col" data-measure=""#);
        out.push_str(measures[c]);
        out.push('"');
        if let Some(a) = aligns[c].attr() {
            out.push_str(r#" data-align=""#);
            out.push_str(a);
            out.push('"');
        }
        out.push_str(r#" class=""#);
        out.push_str(CLS_TH);
        out.push_str(r#"">"#);
        let mut ictx = InlineCtx {
            opts: cell_opts,
            index,
            refs,
            in_link: false,
            depth: 0,
            has_chips,
        };
        render_inline(out, &header[c], &mut ictx, false);
        out.push_str("</th>");
    }
    out.push_str("</tr></thead><tbody>");
    for row in rows {
        out.push_str(r#"<tr data-reveal="whole" class=""#);
        out.push_str(CLS_TR);
        out.push_str(r#"">"#);
        for c in 0..cols {
            out.push_str(r#"<td data-measure=""#);
            out.push_str(measures[c]);
            out.push('"');
            if let Some(a) = aligns[c].attr() {
                out.push_str(r#" data-align=""#);
                out.push_str(a);
                out.push('"');
            }
            out.push_str(r#" class=""#);
            out.push_str(CLS_TD);
            out.push_str(r#"">"#);
            let mut ictx = InlineCtx {
                opts: cell_opts,
                index,
                refs,
                in_link: false,
                depth: 0,
                has_chips,
            };
            render_inline(out, &row[c], &mut ictx, false);
            out.push_str("</td>");
        }
        out.push_str("</tr>");
    }
    out.push_str("</tbody></table></div>");
}

fn push_display_math(out: &mut String, source: &str, tex: &str) {
    out.push_str(r#"<span class=""#);
    out.push_str(CLS_FORMULA_DISPLAY);
    out.push_str(r#"" data-tex=""#);
    escape_attr(out, source);
    out.push_str(r#"" data-state="source" data-reveal="whole"><code class=""#);
    out.push_str(CLS_CODE);
    out.push_str(r#"" data-variant="soft">"#);
    escape_text(out, tex);
    out.push_str("</code></span>");
}

fn parse_display_math(lines: &[&str], start: usize) -> Option<(String, String, usize)> {
    let first = lines[start].trim();
    let (open, close) = if first.starts_with("$$") {
        ("$$", "$$")
    } else if first.starts_with(r"\[") {
        (r"\[", r"\]")
    } else {
        return None;
    };
    let rest = &first[open.len()..];
    if rest.ends_with(close) && rest.len() >= close.len() {
        let tex = rest[..rest.len() - close.len()].trim();
        if !tex.is_empty() {
            return Some((first.to_owned(), tex.to_owned(), start + 1));
        }
    }
    let mut body = Vec::new();
    if !rest.trim().is_empty() {
        body.push(rest);
    }
    let mut j = start + 1;
    while j < lines.len() {
        let t = lines[j].trim();
        if let Some(before) = t.strip_suffix(close) {
            if !before.trim().is_empty() {
                body.push(before);
            }
            let tex = body.join("\n").trim().to_owned();
            let source = lines[start..=j].join("\n");
            return Some((source, tex, j + 1));
        }
        body.push(lines[j]);
        j += 1;
    }
    None
}

fn fence_open(trimmed: &str) -> Option<(u8, usize)> {
    let b = trimmed.as_bytes();
    let ch = *b.first()?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let mut n = 0;
    while n < b.len() && b[n] == ch {
        n += 1;
    }
    if n < 3 {
        return None;
    }
    if ch == b'`' && trimmed[n..].contains('`') {
        return None;
    }
    Some((ch, n))
}

fn is_fence_close(trimmed: &str, ch: u8, min_len: usize) -> bool {
    let b = trimmed.as_bytes();
    let mut n = 0;
    while n < b.len() && b[n] == ch {
        n += 1;
    }
    n >= min_len && trimmed[n..].trim().is_empty()
}

fn strip_four_spaces(line: &str) -> Option<&str> {
    if let Some(rest) = line.strip_prefix("    ") {
        Some(rest)
    } else if let Some(rest) = line.strip_prefix('\t') {
        Some(rest)
    } else {
        None
    }
}

fn parse_atx_heading(trimmed: &str) -> Option<(u8, &str)> {
    let b = trimmed.as_bytes();
    let mut n = 0;
    while n < b.len() && b[n] == b'#' && n < 7 {
        n += 1;
    }
    if n == 0 || n > 6 {
        return None;
    }
    if n < b.len() && b[n] != b' ' && b[n] != b'\t' {
        return None;
    }
    let mut content = trimmed[n..].trim();
    // Strip optional closing `#` sequence preceded by space.
    let no_hash = content.trim_end_matches('#');
    if no_hash.len() < content.len() && (no_hash.is_empty() || no_hash.ends_with(' ') || no_hash.ends_with('\t')) {
        content = no_hash.trim_end();
    }
    Some((n as u8, content))
}

fn parse_setext_underline(trimmed: &str) -> Option<u8> {
    let t = trimmed.trim_end();
    if t.is_empty() {
        return None;
    }
    if t.bytes().all(|b| b == b'=') {
        Some(1)
    } else if t.bytes().all(|b| b == b'-') {
        Some(2)
    } else {
        None
    }
}

fn is_thematic_break(trimmed: &str) -> bool {
    let mut marker: Option<u8> = None;
    let mut count = 0usize;
    for b in trimmed.bytes() {
        if b == b' ' || b == b'\t' {
            continue;
        }
        if matches!(b, b'-' | b'*' | b'_') {
            match marker {
                None => marker = Some(b),
                Some(m) if m != b => return false,
                _ => {}
            }
            count += 1;
        } else {
            return false;
        }
    }
    count >= 3
}

fn is_standalone_br(trimmed: &str) -> bool {
    matches!(
        trimmed.to_ascii_lowercase().as_str(),
        "<br>" | "<br/>" | "<br />"
    )
}

fn is_block_starter(trimmed: &str) -> bool {
    fence_open(trimmed).is_some()
        || parse_atx_heading(trimmed).is_some()
        || is_thematic_break(trimmed)
        || trimmed.starts_with('>')
        || is_standalone_br(trimmed)
        || trimmed.starts_with("$$")
        || trimmed.starts_with(r"\[")
}

fn is_paragraph_interrupt(trimmed: &str, lines: &[&str], idx: usize) -> bool {
    if is_block_starter(trimmed) {
        return true;
    }
    if let Some(m) = parse_list_marker(lines[idx]) {
        // CommonMark: ordered list can interrupt paragraph only if starting at 1, and item is non-empty.
        let rest = &lines[idx][m.content_col.min(lines[idx].len())..];
        if !rest.trim().is_empty() && (matches!(m.kind, ListKind::Unordered(_)) || m.start == 1) {
            return true;
        }
    }
    if idx + 1 < lines.len() && trimmed.contains('|') && parse_table_delim(lines[idx + 1]).is_some()
    {
        return true;
    }
    false
}
