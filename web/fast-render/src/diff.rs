use crate::html::escape_text;

/// Renders unified diff rows in `[from_row..to_row)` directly to `<div data-kind=...>` HTML.
/// Pass `to_row < 0` to render through the end of the patch.
/// When `can_ask` is true, each commentable line emits `data-asks=""`, `data-row-index="<idx>"`,
/// and `<button type="button" class="number" aria-label="Comment on [removed ]line N">`.
pub fn render_diff_html(patch: &str, can_ask: bool, from_row: usize, to_row: isize) -> String {
    let mut out = String::with_capacity(patch.len() * 2 + 64);
    let mut old_line: Option<u32> = None;
    let mut new_line: Option<u32> = None;
    let mut row_index: usize = 0;
    let limit = if to_row < 0 { usize::MAX } else { to_row as usize };

    for raw in patch.split('\n') {
        if row_index >= limit {
            break;
        }
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let (kind, text, old_num, new_num) = if let Some((o, n, rest)) = parse_hunk_header(line) {
            old_line = Some(o);
            new_line = Some(n);
            ("hunk", rest.trim(), None, None)
        } else if old_line.is_some() && new_line.is_some() {
            if let Some(rest) = line.strip_prefix('-') {
                let n = old_line.unwrap();
                old_line = Some(n + 1);
                ("remove", rest, Some(n), None)
            } else if let Some(rest) = line.strip_prefix('+') {
                let n = new_line.unwrap();
                new_line = Some(n + 1);
                ("add", rest, None, Some(n))
            } else if line.starts_with('\\') {
                ("note", line, None, None)
            } else {
                let o = old_line.unwrap();
                let n = new_line.unwrap();
                old_line = Some(o + 1);
                new_line = Some(n + 1);
                ("same", line.strip_prefix(' ').unwrap_or(line), Some(o), Some(n))
            }
        } else {
            // Skip git header lines before first hunk (`diff --git`, `index`, `---`, `+++`).
            continue;
        };

        if row_index >= from_row {
            let num = if kind == "remove" { old_num } else { new_num };
            let askable = can_ask && num.is_some();
            out.push_str(r#"<div data-kind=""#);
            out.push_str(kind);
            out.push('"');
            if askable {
                out.push_str(r#" data-asks="" data-row-index=""#);
                push_usize(&mut out, row_index);
                out.push('"');
            }
            out.push('>');

            if let Some(n) = num {
                if askable {
                    out.push_str(r#"<button type="button" class="number" aria-label="Comment on "#);
                    if kind == "remove" {
                        out.push_str("removed ");
                    }
                    out.push_str("line ");
                    push_u32(&mut out, n);
                    out.push_str(r#"">"#);
                    push_u32(&mut out, n);
                    out.push_str("</button>");
                } else {
                    out.push_str(r#"<span class="number">"#);
                    push_u32(&mut out, n);
                    out.push_str("</span>");
                }
            } else {
                out.push_str(r#"<span class="number"></span>"#);
            }

            out.push_str(r#"<span class="sign">"#);
            match kind {
                "add" => out.push('+'),
                "remove" => out.push('−'), // U+2212
                _ => {}
            }
            out.push_str(r#"</span><span class="line">"#);
            escape_text(&mut out, text);
            out.push_str("</span></div>");
        }

        row_index += 1;
    }

    out
}

/// Parses `@@ -<old>(,<len>)? +<new>(,<len>)? @@<rest>` matching `clients/pi-roam/shared/patch-model.ts`.
fn parse_hunk_header(line: &str) -> Option<(u32, u32, &str)> {
    let rest = line.strip_prefix("@@ -")?;
    let space = rest.find(' ')?;
    let old_part = &rest[..space];
    let old_num_str = old_part.split(',').next()?;
    let old_num = old_num_str.parse::<u32>().ok()?;
    let after_space = rest[space + 1..].strip_prefix('+')?;
    let end_at = after_space.find(" @@")?;
    let new_part = &after_space[..end_at];
    let new_num_str = new_part.split(',').next()?;
    let new_num = new_num_str.parse::<u32>().ok()?;
    let trailing = &after_space[end_at + 3..];
    Some((old_num, new_num, trailing))
}

fn push_u64(out: &mut String, mut value: u64) {
    let mut buf = [0u8; 20];
    let mut i = buf.len();
    loop {
        i -= 1;
        buf[i] = b'0' + (value % 10) as u8;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    if let Ok(digits) = std::str::from_utf8(&buf[i..]) {
        out.push_str(digits);
    }
}

#[inline]
fn push_u32(out: &mut String, value: u32) {
    push_u64(out, value as u64);
}

#[inline]
fn push_usize(out: &mut String, value: usize) {
    push_u64(out, value as u64);
}
