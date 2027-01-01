use std::collections::HashMap;

use crate::html::{
    CLS_CODE, CLS_EM, CLS_FORMULA, CLS_LINK, CLS_STRONG, CLS_TOGETHER, SafeTarget,
    decode_entities, escape_attr, escape_text, sanitize_image, sanitize_link, unescape_md,
};
use crate::mentions::{AgentIndex, emit_text_with_mentions, is_on_machine, push_agent_chip};

pub const OPT_BREAKS: u32 = 1 << 0;
pub const OPT_WRITING: u32 = 1 << 1;
pub const OPT_LINK_MENTIONS: u32 = 1 << 2;
pub const OPT_IMAGE_LINKS: u32 = 1 << 3;
pub const OPT_LOCAL_AS_SPAN: u32 = 1 << 4;
pub const OPT_LINK_AGENTS: u32 = 1 << 5;

pub type RefMap = HashMap<String, (String, Option<String>)>;

pub struct InlineCtx<'a> {
    pub opts: u32,
    pub index: &'a AgentIndex,
    pub refs: &'a RefMap,
    pub in_link: bool,
    pub depth: usize,
    pub has_chips: &'a mut bool,
}

impl<'a> InlineCtx<'a> {
    #[inline]
    pub fn breaks(&self) -> bool {
        (self.opts & OPT_BREAKS) != 0
    }
    #[inline]
    pub fn link_mentions(&self) -> bool {
        !self.in_link && (self.opts & OPT_LINK_MENTIONS) != 0
    }
    #[inline]
    pub fn link_agents(&self) -> bool {
        !self.in_link && (self.opts & OPT_LINK_AGENTS) != 0
    }
    #[inline]
    pub fn image_links(&self) -> bool {
        (self.opts & OPT_IMAGE_LINKS) != 0
    }
    #[inline]
    pub fn local_as_span(&self) -> bool {
        (self.opts & OPT_LOCAL_AS_SPAN) != 0
    }
}

pub fn normalize_ref_label(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut prev_ws = false;
    for ch in label.trim().chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_ws = false;
        }
    }
    out
}

/// Renders inline Markdown into `out`. If `keep_last_words` is true, wraps the final two words
/// of a complete paragraph in `markdown-module_together__MvZ0x` (matching Elanor).
pub fn render_inline(out: &mut String, input: &str, ctx: &mut InlineCtx<'_>, keep_last_words: bool) {
    if ctx.depth > 32 || input.len() > 100_000 {
        emit_text_with_mentions(out, input, ctx.index, ctx.link_mentions(), ctx.has_chips);
        return;
    }
    let start_len = out.len();
    render_inline_inner(out, input, ctx);
    if keep_last_words && (ctx.opts & OPT_WRITING) == 0 {
        apply_last_words_together(out, start_len);
    }
}

fn render_inline_inner(out: &mut String, s: &str, ctx: &mut InlineCtx<'_>) {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut text_start = 0usize;

    let flush_text = |out: &mut String, from: usize, to: usize, ctx: &mut InlineCtx<'_>| {
        if from < to {
            emit_text_with_mentions(out, &s[from..to], ctx.index, ctx.link_mentions(), ctx.has_chips);
        }
    };

    while i < len {
        let b = bytes[i];
        match b {
            // Backslash escape or hard break (`\\\n`) or `\(math\)`
            b'\\' => {
                if i + 1 < len {
                    let next = bytes[i + 1];
                    if next == b'\n' {
                        flush_text(out, text_start, i, ctx);
                        out.push_str("<br>");
                        i += 2;
                        while i < len && bytes[i] == b' ' {
                            i += 1;
                        }
                        text_start = i;
                        continue;
                    }
                    if next == b'(' {
                        if let Some((tex, end)) = match_paren_math(s, i) {
                            flush_text(out, text_start, i, ctx);
                            push_inline_math(out, &s[i..end], tex);
                            i = end;
                            text_start = i;
                            continue;
                        }
                    }
                    if next.is_ascii_punctuation() {
                        flush_text(out, text_start, i, ctx);
                        emit_text_with_mentions(
                            out,
                            &s[i + 1..i + 2],
                            ctx.index,
                            false,
                            ctx.has_chips,
                        );
                        i += 2;
                        text_start = i;
                        continue;
                    }
                }
                i += 1;
            }

            // Line break (`  \n` hard break or `breaks: true` soft break)
            b'\n' => {
                let mut back = i;
                while back > text_start && bytes[back - 1] == b' ' {
                    back -= 1;
                }
                let spaces = i - back;
                if spaces >= 2 || ctx.breaks() {
                    flush_text(out, text_start, back, ctx);
                    out.push_str("<br>");
                    i += 1;
                    while i < len && bytes[i] == b' ' {
                        i += 1;
                    }
                    text_start = i;
                } else {
                    flush_text(out, text_start, back, ctx);
                    out.push('\n');
                    i += 1;
                    while i < len && bytes[i] == b' ' {
                        i += 1;
                    }
                    text_start = i;
                }
            }

            // Code span `` `...` ``
            b'`' => {
                if let Some((code, end)) = match_code_span(s, i) {
                    flush_text(out, text_start, i, ctx);
                    emit_inline_code(out, &code, ctx);
                    i = end;
                    text_start = i;
                    continue;
                }
                // Advance past entire run of backticks so we don't match inner slice.
                while i < len && bytes[i] == b'`' {
                    i += 1;
                }
            }

            // Inline math `$...$`
            b'$' => {
                if let Some((tex, end)) = match_dollar_math(s, i) {
                    flush_text(out, text_start, i, ctx);
                    push_inline_math(out, &s[i..end], tex);
                    i = end;
                    text_start = i;
                    continue;
                }
                while i < len && bytes[i] == b'$' {
                    i += 1;
                }
            }

            // Emphasis / Strong (`*` or `_`)
            b'*' | b'_' => {
                if let Some((tag_strong, inner, end)) = match_emphasis(s, i, b) {
                    flush_text(out, text_start, i, ctx);
                    ctx.depth += 1;
                    if tag_strong == 3 {
                        out.push_str(r#"<em class=""#);
                        out.push_str(CLS_EM);
                        out.push_str(r#""><strong class=""#);
                        out.push_str(CLS_STRONG);
                        out.push_str(r#"">"#);
                        render_inline_inner(out, inner, ctx);
                        out.push_str("</strong></em>");
                    } else if tag_strong == 2 {
                        out.push_str(r#"<strong class=""#);
                        out.push_str(CLS_STRONG);
                        out.push_str(r#"">"#);
                        render_inline_inner(out, inner, ctx);
                        out.push_str("</strong>");
                    } else {
                        out.push_str(r#"<em class=""#);
                        out.push_str(CLS_EM);
                        out.push_str(r#"">"#);
                        render_inline_inner(out, inner, ctx);
                        out.push_str("</em>");
                    }
                    ctx.depth -= 1;
                    i = end;
                    text_start = i;
                    continue;
                }
                i += 1;
            }

            // Strict GFM strikethrough `~~...~~`
            b'~' if i + 1 < len && bytes[i + 1] == b'~' => {
                if let Some((inner, end)) = match_strikethrough(s, i) {
                    flush_text(out, text_start, i, ctx);
                    out.push_str(r#"<del data-reveal="with-next">"#);
                    ctx.depth += 1;
                    render_inline_inner(out, inner, ctx);
                    ctx.depth -= 1;
                    out.push_str("</del>");
                    i = end;
                    text_start = i;
                    continue;
                }
                while i < len && bytes[i] == b'~' {
                    i += 1;
                }
            }

            // Image `![alt](src)` or `![alt][ref]`
            b'!' if i + 1 < len && bytes[i + 1] == b'[' => {
                if let Some((alt, raw_url, title, end)) = match_link_or_image(s, i + 1, ctx.refs) {
                    flush_text(out, text_start, i, ctx);
                    emit_image(out, alt, &raw_url, title.as_deref(), ctx);
                    i = end;
                    text_start = i;
                    continue;
                }
                i += 1;
            }

            // Link `[label](url)` or `[label][ref]`
            b'[' if !ctx.in_link => {
                if let Some((label, raw_url, title, end)) = match_link_or_image(s, i, ctx.refs) {
                    flush_text(out, text_start, i, ctx);
                    emit_link(out, label, &raw_url, title.as_deref(), ctx);
                    i = end;
                    text_start = i;
                    continue;
                }
                i += 1;
            }

            // Autolink `<https://...>` / `<email>` OR allowed inline HTML tag (`<b>`, `<mark>`, `<br>`, etc.)
            b'<' => {
                if !ctx.in_link {
                    if let Some((href, is_mailto, label, end)) = match_angle_autolink(s, i) {
                        flush_text(out, text_start, i, ctx);
                        emit_web_link(out, &href, is_mailto, None, |out, ctx| {
                            emit_text_with_mentions(out, label, ctx.index, false, ctx.has_chips);
                        }, ctx);
                        i = end;
                        text_start = i;
                        continue;
                    }
                }
                if let Some((consumed, rendered)) = try_inline_html(s, i, ctx) {
                    flush_text(out, text_start, i, ctx);
                    out.push_str(&rendered);
                    i = consumed;
                    text_start = i;
                    continue;
                }
                i += 1;
            }

            // HTML entity `&...;`
            b'&' => {
                if let Some(semi_rel) = s[i + 1..].find(';') {
                    let semi = i + 1 + semi_rel;
                    if semi - i <= 32 {
                        let entity = &s[i..=semi];
                        let decoded = decode_entities(entity);
                        if decoded != entity {
                            flush_text(out, text_start, i, ctx);
                            escape_text(out, &decoded);
                            i = semi + 1;
                            text_start = i;
                            continue;
                        }
                    }
                }
                i += 1;
            }

            // GFM bare URL autolink (`http://`, `https://`, `www.`)
            b'h' | b'H' | b'w' | b'W' if !ctx.in_link => {
                if let Some((href, label, end)) = match_bare_url(s, i) {
                    flush_text(out, text_start, i, ctx);
                    emit_web_link(out, &href, false, None, |out, ctx| {
                        emit_text_with_mentions(out, label, ctx.index, false, ctx.has_chips);
                    }, ctx);
                    i = end;
                    text_start = i;
                    continue;
                }
                i += 1;
            }

            // GFM bare email autolink (`local@domain.tld`)
            b'@' if !ctx.in_link && i > text_start => {
                if let Some((start, end)) = match_bare_email(s, i, text_start) {
                    let email = &s[start..end];
                    let href = format!("mailto:{email}");
                    flush_text(out, text_start, start, ctx);
                    emit_web_link(out, &href, true, None, |out, ctx| {
                        emit_text_with_mentions(out, email, ctx.index, false, ctx.has_chips);
                    }, ctx);
                    i = end;
                    text_start = i;
                    continue;
                }
                i += 1;
            }

            _ => {
                let ch = s[i..].chars().next().unwrap();
                i += ch.len_utf8();
            }
        }
    }
    flush_text(out, text_start, len, ctx);
}

fn emit_inline_code(out: &mut String, code: &str, ctx: &mut InlineCtx<'_>) {
    if ctx.link_agents() {
        if let Some(id) = ctx.index.resolve_code(code) {
            push_agent_chip(out, &id, code, ctx.has_chips);
            return;
        }
    }
    out.push_str(r#"<code class=""#);
    out.push_str(CLS_CODE);
    out.push_str(r#"" data-reveal="with-next" data-variant="soft">"#);
    escape_text(out, code);
    out.push_str("</code>");
}

fn emit_image(
    out: &mut String,
    alt: &str,
    raw_url: &str,
    title: Option<&str>,
    ctx: &mut InlineCtx<'_>,
) {
    let label = if alt.is_empty() { raw_url } else { alt };
    if ctx.image_links() {
        if let Some(href) = sanitize_image(raw_url) {
            if ctx.in_link {
                escape_text(out, label);
                return;
            }
            emit_web_link(out, &href, false, title, |out, _| {
                escape_text(out, label);
            }, ctx);
            return;
        }
    }
    escape_text(out, alt);
}

fn emit_link(
    out: &mut String,
    label: &str,
    raw_url: &str,
    title: Option<&str>,
    ctx: &mut InlineCtx<'_>,
) {
    let unescaped_url = unescape_md(raw_url);
    let target = sanitize_link(&unescaped_url);
    let link_agents = ctx.link_agents();
    let local_as_span = ctx.local_as_span();
    let prev_in_link = ctx.in_link;
    ctx.in_link = true;
    ctx.depth += 1;

    match target {
        None => {
            render_inline_inner(out, label, ctx);
        }
        Some(SafeTarget::Local { raw }) => {
            if link_agents && is_on_machine(&raw) {
                out.push_str(r#"<span title="A file on the agent’s own machine">"#);
                render_inline_inner(out, label, ctx);
                out.push_str("</span>");
            } else if link_agents {
                if let Some(id) = ctx.index.agent_of_local_path(&raw) {
                    push_agent_chip(out, id, &id[..8], ctx.has_chips);
                } else if local_as_span {
                    out.push_str(r#"<span title=""#);
                    escape_attr(out, &raw);
                    out.push_str(r#"">"#);
                    render_inline_inner(out, label, ctx);
                    out.push_str("</span>");
                } else {
                    out.push_str(r#"<a href=""#);
                    escape_attr(out, &raw);
                    out.push_str(r#"" data-reveal="whole" data-variant="default" class=""#);
                    out.push_str(CLS_LINK);
                    out.push_str(r#"">"#);
                    render_inline_inner(out, label, ctx);
                    out.push_str("</a>");
                }
            } else if local_as_span {
                out.push_str(r#"<span title=""#);
                escape_attr(out, &raw);
                out.push_str(r#"">"#);
                render_inline_inner(out, label, ctx);
                out.push_str("</span>");
            } else {
                out.push_str(r#"<a href=""#);
                escape_attr(out, &raw);
                out.push_str(r#"" data-reveal="whole" data-variant="default" class=""#);
                out.push_str(CLS_LINK);
                out.push_str(r#"">"#);
                render_inline_inner(out, label, ctx);
                out.push_str("</a>");
            }
        }
        Some(SafeTarget::Web { href, is_mailto }) => {
            if link_agents && is_on_machine(&href) {
                out.push_str(r#"<span title="A file on the agent’s own machine">"#);
                render_inline_inner(out, label, ctx);
                out.push_str("</span>");
            } else if link_agents {
                if let Some(id) = ctx.index.agent_of_web_href(&href) {
                    push_agent_chip(out, id, &id[..8], ctx.has_chips);
                } else {
                    emit_web_link(out, &href, is_mailto, title, |out, ctx| {
                        render_inline_inner(out, label, ctx);
                    }, ctx);
                }
            } else {
                emit_web_link(out, &href, is_mailto, title, |out, ctx| {
                    render_inline_inner(out, label, ctx);
                }, ctx);
            }
        }
    }

    ctx.depth -= 1;
    ctx.in_link = prev_in_link;
}

fn emit_web_link<F>(
    out: &mut String,
    href: &str,
    is_mailto: bool,
    title: Option<&str>,
    body: F,
    ctx: &mut InlineCtx<'_>,
) where
    F: FnOnce(&mut String, &mut InlineCtx<'_>),
{
    out.push_str(r#"<a href=""#);
    escape_attr(out, href);
    out.push_str(r#"" data-reveal="whole""#);
    if !is_mailto {
        out.push_str(r#" target="_blank" rel="noreferrer noopener""#);
    }
    if let Some(t) = title {
        if !t.is_empty() {
            out.push_str(r#" title=""#);
            escape_attr(out, &unescape_md(t));
            out.push('"');
        }
    }
    out.push_str(r#" data-variant="default" class=""#);
    out.push_str(CLS_LINK);
    out.push_str(r#"">"#);
    let prev = ctx.in_link;
    ctx.in_link = true;
    body(out, ctx);
    ctx.in_link = prev;
    out.push_str("</a>");
}

fn match_code_span(s: &str, start: usize) -> Option<(String, usize)> {
    let bytes = s.as_bytes();
    let mut ticks = 0usize;
    while start + ticks < bytes.len() && bytes[start + ticks] == b'`' {
        ticks += 1;
    }
    let mut i = start + ticks;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let mut close = 0usize;
            while i + close < bytes.len() && bytes[i + close] == b'`' {
                close += 1;
            }
            if close == ticks {
                let raw = &s[start + ticks..i];
                let normalized = raw.replace('\n', " ");
                let trimmed = if normalized.len() >= 2
                    && normalized.starts_with(' ')
                    && normalized.ends_with(' ')
                    && normalized.bytes().any(|b| b != b' ')
                {
                    normalized[1..normalized.len() - 1].to_owned()
                } else {
                    normalized
                };
                return Some((trimmed, i + close));
            }
            i += close;
        } else {
            i += 1;
        }
    }
    None
}

fn match_paren_math(s: &str, start: usize) -> Option<(&str, usize)> {
    let rest = &s[start + 2..];
    let mut i = 0;
    let bytes = rest.as_bytes();
    while i + 1 < bytes.len() {
        if bytes[i] == b'\\' && bytes[i + 1] == b')' {
            let tex = rest[..i].trim();
            if !tex.is_empty() && !tex.contains('`') {
                return Some((tex, start + 2 + i + 2));
            }
            return None;
        }
        i += 1;
    }
    None
}

fn match_dollar_math(s: &str, start: usize) -> Option<(&str, usize)> {
    let bytes = s.as_bytes();
    if start + 1 >= bytes.len() || bytes[start + 1] == b'$' {
        return None;
    }
    if start > 0 && bytes[start - 1] == b'\\' {
        return None;
    }
    if bytes[start + 1].is_ascii_whitespace() {
        return None;
    }
    let mut i = start + 1;
    while i < bytes.len() {
        if bytes[i] == b'`' || bytes[i] == b'\n' {
            return None;
        }
        if bytes[i] == b'\\' {
            i += 2;
            continue;
        }
        if bytes[i] == b'$' {
            if i == start + 1 || bytes[i - 1].is_ascii_whitespace() {
                return None;
            }
            if i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit() {
                return None;
            }
            let inner = &s[start + 1..i];
            // Reject `$5` or `$HOME/$USER` style currency/env vars.
            if inner.bytes().all(|b| b.is_ascii_digit() || matches!(b, b',' | b'.')) {
                return None;
            }
            return Some((inner, i + 1));
        }
        i += 1;
    }
    None
}

fn push_inline_math(out: &mut String, source: &str, tex: &str) {
    out.push_str(r#"<span class=""#);
    out.push_str(CLS_FORMULA);
    out.push_str(r#"" data-tex=""#);
    escape_attr(out, source);
    out.push_str(r#"" data-state="source" data-reveal="whole"><code class=""#);
    out.push_str(CLS_CODE);
    out.push_str(r#"" data-variant="soft">"#);
    escape_text(out, tex);
    out.push_str("</code></span>");
}

fn is_cjk(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x3000..=0x30FF | 0x3400..=0x9FFF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF | 0xAC00..=0xD7AF
    )
}

fn match_emphasis(s: &str, start: usize, marker: u8) -> Option<(u8, &str, usize)> {
    let bytes = s.as_bytes();
    let mut run = 0usize;
    while start + run < bytes.len() && bytes[start + run] == marker {
        run += 1;
    }
    if run > 3 || start + run >= bytes.len() {
        return None;
    }
    let next_ch = s[start + run..].chars().next()?;
    if next_ch.is_whitespace() {
        return None;
    }
    // For `_`, don't open mid-word (ASCII alphanumeric before `_`).
    if marker == b'_' && start > 0 {
        let prev = s[..start].chars().next_back()?;
        if prev.is_alphanumeric() && !is_cjk(prev) {
            return None;
        }
    }
    let max_end = (start + run + 2000).min(bytes.len());
    let mut i = start + run;
    let mut backticks = 0usize;
    while i < max_end {
        let b = bytes[i];
        if b == b'\\' && i + 1 < max_end {
            i += 2;
            continue;
        }
        if b == b'`' {
            let mut n = 0;
            while i + n < max_end && bytes[i + n] == b'`' {
                n += 1;
            }
            if backticks == 0 {
                backticks = n;
            } else if backticks == n {
                backticks = 0;
            }
            i += n;
            continue;
        }
        if backticks == 0 && b == marker {
            let mut close = 0;
            while i + close < bytes.len() && bytes[i + close] == marker {
                close += 1;
            }
            if close >= run && i > start + run {
                let prev = s[..i].chars().next_back()?;
                let after_ok = if marker == b'_' && i + run < bytes.len() {
                    let after = s[i + run..].chars().next().unwrap();
                    !after.is_alphanumeric() || is_cjk(after)
                } else {
                    true
                };
                if !prev.is_whitespace() && after_ok {
                    return Some((run as u8, &s[start + run..i], i + run));
                }
            }
            i += close;
            continue;
        }
        i += 1;
    }
    None
}

fn match_strikethrough(s: &str, start: usize) -> Option<(&str, usize)> {
    let bytes = s.as_bytes();
    // Strict `~~`: exactly 2 tildes, no leading whitespace or tilde.
    if start + 2 >= bytes.len() || bytes[start + 2] == b'~' || bytes[start + 2].is_ascii_whitespace()
    {
        return None;
    }
    if start > 0 && bytes[start - 1] == b'~' {
        return None;
    }
    let max_end = (start + 2 + 2000).min(bytes.len());
    let mut i = start + 2;
    while i + 1 < max_end {
        if bytes[i] == b'\\' {
            i += 2;
            continue;
        }
        if bytes[i] == b'~' && bytes[i + 1] == b'~' {
            let extra = i + 2 < bytes.len() && bytes[i + 2] == b'~';
            if !extra && i > start + 2 && !bytes[i - 1].is_ascii_whitespace() {
                return Some((&s[start + 2..i], i + 2));
            }
            while i < max_end && bytes[i] == b'~' {
                i += 1;
            }
            continue;
        }
        i += 1;
    }
    None
}

fn match_link_or_image<'a>(
    s: &'a str,
    open_bracket: usize,
    refs: &RefMap,
) -> Option<(&'a str, String, Option<String>, usize)> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut depth = 0usize;
    let mut i = open_bracket + 1;
    let mut close_bracket = None;
    while i < len {
        match bytes[i] {
            b'\\' => i += 2,
            b'`' => {
                if let Some((_, end)) = match_code_span(s, i) {
                    i = end;
                } else {
                    while i < len && bytes[i] == b'`' {
                        i += 1;
                    }
                }
            }
            b'[' => {
                depth += 1;
                i += 1;
            }
            b']' => {
                if depth == 0 {
                    close_bracket = Some(i);
                    break;
                }
                depth -= 1;
                i += 1;
            }
            _ => i += 1,
        }
    }
    let close = close_bracket?;
    let label = &s[open_bracket + 1..close];
    let after = close + 1;

    // Inline link: `[label](dest "title")`
    if after < len && bytes[after] == b'(' {
        if let Some((dest, title, end)) = parse_inline_dest(s, after + 1) {
            return Some((label, dest, title, end));
        }
    }

    // Reference link: `[label][ref]` or `[label][]` or `[label]`
    if after < len && bytes[after] == b'[' {
        if let Some(ref_close_rel) = s[after + 1..].find(']') {
            let ref_close = after + 1 + ref_close_rel;
            let ref_raw = &s[after + 1..ref_close];
            let key = normalize_ref_label(if ref_raw.is_empty() { label } else { ref_raw });
            if let Some((url, title)) = refs.get(&key) {
                return Some((label, url.clone(), title.clone(), ref_close + 1));
            }
        }
    }
    // Shortcut reference link `[label]`
    if !label.is_empty() && label.len() <= 1024 {
        let key = normalize_ref_label(label);
        if let Some((url, title)) = refs.get(&key) {
            return Some((label, url.clone(), title.clone(), after));
        }
    }
    None
}

fn parse_inline_dest(s: &str, start: usize) -> Option<(String, Option<String>, usize)> {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut i = start;
    while i < len && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= len {
        return None;
    }
    if bytes[i] == b')' {
        return Some((String::new(), None, i + 1));
    }
    let dest = if bytes[i] == b'<' {
        i += 1;
        let from = i;
        while i < len && bytes[i] != b'>' && bytes[i] != b'\n' {
            if bytes[i] == b'\\' && i + 1 < len {
                i += 2;
            } else {
                i += 1;
            }
        }
        if i >= len || bytes[i] != b'>' {
            return None;
        }
        let d = s[from..i].to_owned();
        i += 1;
        d
    } else {
        let from = i;
        let mut parens = 0usize;
        while i < len && !bytes[i].is_ascii_whitespace() {
            match bytes[i] {
                b'\\' if i + 1 < len => i += 2,
                b'(' => {
                    parens += 1;
                    i += 1;
                }
                b')' => {
                    if parens == 0 {
                        break;
                    }
                    parens -= 1;
                    i += 1;
                }
                _ => i += 1,
            }
        }
        s[from..i].to_owned()
    };

    while i < len && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let mut title = None;
    if i < len && matches!(bytes[i], b'"' | b'\'' | b'(') {
        let close_q = if bytes[i] == b'(' { b')' } else { bytes[i] };
        i += 1;
        let t_start = i;
        while i < len && bytes[i] != close_q {
            if bytes[i] == b'\\' && i + 1 < len {
                i += 2;
            } else {
                i += 1;
            }
        }
        if i >= len {
            return None;
        }
        title = Some(s[t_start..i].to_owned());
        i += 1;
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
    }
    if i < len && bytes[i] == b')' {
        Some((dest, title, i + 1))
    } else {
        None
    }
}

fn match_angle_autolink(s: &str, start: usize) -> Option<(String, bool, &str, usize)> {
    let close_rel = s[start + 1..].find('>')?;
    let close = start + 1 + close_rel;
    if close - start > 2048 {
        return None;
    }
    let inner = &s[start + 1..close];
    if inner.bytes().any(|b| b <= 0x20 || b == b'<') {
        return None;
    }
    if inner.starts_with("http://") || inner.starts_with("https://") {
        if let Some(SafeTarget::Web { href, is_mailto }) = sanitize_link(inner) {
            return Some((href, is_mailto, inner, close + 1));
        }
    } else if inner.starts_with("mailto:") {
        if let Some(SafeTarget::Web { href, is_mailto }) = sanitize_link(inner) {
            return Some((href, is_mailto, inner, close + 1));
        }
    } else if let Some(at) = inner.find('@') {
        let local = &inner[..at];
        let domain = &inner[at + 1..];
        if !local.is_empty() && local.len() <= 64 && domain.contains('.') && !domain.contains('@') {
            return Some((format!("mailto:{inner}"), true, inner, close + 1));
        }
    }
    None
}

fn match_bare_url(s: &str, start: usize) -> Option<(String, &str, usize)> {
    if start > 0 {
        let prev = s[..start].chars().next_back()?;
        if prev.is_alphanumeric() || matches!(prev, '_' | '/' | '@') {
            return None;
        }
    }
    let rest = &s[start..];
    let prefix_len = if rest.starts_with("https://") {
        8
    } else if rest.starts_with("http://") {
        7
    } else if rest.starts_with("www.") {
        4
    } else {
        return None;
    };
    let mut end = start + prefix_len;
    let bytes = s.as_bytes();
    while end < bytes.len() && end - start < 2048 {
        let ch = s[end..].chars().next().unwrap();
        if ch.is_whitespace() || matches!(ch, '<' | '>' | '"') || is_cjk_punct(ch) {
            break;
        }
        end += ch.len_utf8();
    }
    // Trim trailing GFM punctuation.
    while end > start + prefix_len {
        let last = s[..end].chars().next_back().unwrap();
        if matches!(last, '?' | '!' | '.' | ',' | ':' | '*' | '_' | '~' | '\'' | ';') {
            end -= last.len_utf8();
        } else if last == ')' {
            let slice = &s[start..end];
            let opens = slice.bytes().filter(|&b| b == b'(').count();
            let closes = slice.bytes().filter(|&b| b == b')').count();
            if closes > opens {
                end -= 1;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    let raw = &s[start..end];
    if raw.len() <= prefix_len || !raw[prefix_len..].contains('.') {
        return None;
    }
    let candidate = if prefix_len == 4 {
        format!("http://{raw}")
    } else {
        raw.to_owned()
    };
    match sanitize_link(&candidate) {
        Some(SafeTarget::Web { href, is_mailto: false }) => Some((href, raw, end)),
        _ => None,
    }
}

fn is_cjk_punct(ch: char) -> bool {
    matches!(
        ch,
        '。' | '，' | '、' | '；' | '：' | '？' | '！' | '（' | '）' | '【' | '】' | '《' | '》'
            | '「' | '」' | '『' | '』'
    )
}

fn match_bare_email(s: &str, at: usize, floor: usize) -> Option<(usize, usize)> {
    let bytes = s.as_bytes();
    let mut start = at;
    while start > floor && is_email_local(bytes[start - 1]) {
        start -= 1;
    }
    let local_len = at - start;
    if local_len == 0 || local_len > 64 {
        return None;
    }
    if start > 0 {
        let prev = s[..start].chars().next_back()?;
        if prev.is_alphanumeric() || matches!(prev, '_' | '/' | ':') {
            return None;
        }
    }
    let mut end = at + 1;
    while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'.' | b'-' | b'_')) {
        end += 1;
    }
    while end > at + 1 && bytes[end - 1] == b'.' {
        end -= 1;
    }
    let domain = &s[at + 1..end];
    if !domain.contains('.') || domain.starts_with('.') || domain.contains('_') {
        return None;
    }
    Some((start, end))
}

fn is_email_local(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'+' | b'-')
}

/// Handles Elanor's 14 default inline HTML formatting tags (`b strong i em s del kbd sub sup u mark small code br`).
fn try_inline_html(s: &str, start: usize, ctx: &mut InlineCtx<'_>) -> Option<(usize, String)> {
    let bytes = s.as_bytes();
    if start + 2 >= bytes.len() {
        return None;
    }
    if bytes[start + 1] == b'/' {
        return None;
    }
    let close_gt_rel = s[start + 1..].find('>')?;
    let close_gt = start + 1 + close_gt_rel;
    if close_gt - start > 128 {
        return None;
    }
    let inside = s[start + 1..close_gt].trim();
    if inside.is_empty() {
        return None;
    }
    let self_closing = inside.ends_with('/');
    let tag_part = inside.trim_end_matches('/').trim();
    let tag_name = tag_part
        .split(|c: char| c.is_ascii_whitespace())
        .next()?
        .to_ascii_lowercase();

    if tag_name == "br" {
        return Some((close_gt + 1, "<br>".to_owned()));
    }
    if self_closing {
        return None;
    }
    let mapped = match tag_name.as_str() {
        "b" | "strong" => Some(("strong", r#" class="strong-module_root__kt1aC""#, false)),
        "i" | "em" => Some(("em", r#" class="emphasis-module_root__0qt46""#, false)),
        "s" | "del" => Some(("del", r#" data-reveal="with-next""#, false)),
        "kbd" => Some((
            "kbd",
            r#" data-reveal="whole" class="keyboard-shortcut-module_key__iEH6U""#,
            false,
        )),
        "sub" => Some(("sub", "", false)),
        "sup" => Some(("sup", "", false)),
        "u" => Some(("u", r#" data-reveal="with-next""#, false)),
        "mark" => Some(("mark", r#" data-reveal="with-next""#, false)),
        "small" => Some(("small", "", false)),
        "code" => Some(("code", "", true)),
        _ => None,
    }?;

    // Find matching closing tag `</tag_name>`.
    let close_pat = format!("</{tag_name}>");
    let open_prefix = format!("<{tag_name}");
    let rest = &s[close_gt + 1..];
    let mut depth = 1usize;
    let mut i = 0usize;
    let rest_lower = rest.to_ascii_lowercase();
    let mut close_pos = None;
    while i < rest_lower.len() {
        if rest_lower[i..].starts_with(&close_pat) {
            depth -= 1;
            if depth == 0 {
                close_pos = Some(i);
                break;
            }
            i += close_pat.len();
            continue;
        }
        if rest_lower[i..].starts_with(&open_prefix) {
            let after_name = rest_lower.as_bytes().get(i + open_prefix.len()).copied();
            if matches!(after_name, Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\n')) {
                depth += 1;
            }
        }
        let ch = rest_lower[i..].chars().next().unwrap();
        i += ch.len_utf8();
    }
    let body_end = close_pos?;
    let body = &rest[..body_end];
    let total_end = close_gt + 1 + body_end + close_pat.len();

    let mut out = String::with_capacity(body.len() + 64);
    if mapped.2 {
        // `<code>`: inner text kept literal with entities decoded.
        let decoded = decode_entities(body);
        emit_inline_code(&mut out, &decoded, ctx);
    } else {
        out.push('<');
        out.push_str(mapped.0);
        out.push_str(mapped.1);
        out.push('>');
        ctx.depth += 1;
        render_inline_inner(&mut out, body, ctx);
        ctx.depth -= 1;
        out.push_str("</");
        out.push_str(mapped.0);
        out.push('>');
    }
    Some((total_end, out))
}

/// Wraps the final two words of a trailing plain-text segment inside `<span class="markdown-module_together__MvZ0x">`.
fn apply_last_words_together(out: &mut String, start_len: usize) {
    let slice = &out[start_len..];
    if slice.is_empty() || slice.ends_with('>') {
        return;
    }
    // Find the last plain-text tail (after the last `>`).
    let tail_offset = slice.rfind('>').map(|p| start_len + p + 1).unwrap_or(start_len);
    let tail = &out[tail_offset..];
    let trimmed = tail.trim_end_matches(' ');
    if trimmed.is_empty() {
        return;
    }
    let last_space = match trimmed.rfind(' ') {
        Some(pos) => pos,
        None => return,
    };
    let last_word = &trimmed[last_space + 1..];
    let before_last = &trimmed[..last_space];
    let prev_space = before_last.rfind(' ').map(|p| p + 1).unwrap_or(0);
    let prev_word = &before_last[prev_space..];
    if prev_word.is_empty() || last_word.is_empty() {
        return;
    }
    let last_chars = last_word.chars().count();
    let pair_chars = prev_word.chars().count() + 1 + last_chars;
    if last_chars <= 12 && pair_chars <= 24 {
        let insert_at = tail_offset + prev_space;
        let suffix = out[insert_at..].to_owned();
        out.truncate(insert_at);
        out.push_str(r#"<span class=""#);
        out.push_str(CLS_TOGETHER);
        out.push_str(r#"">"#);
        out.push_str(&suffix);
        out.push_str("</span>");
    }
}

/// Streaming repair for an open tail block: trims incomplete trailing syntax and auto-closes unclosed inline formatting.
pub fn repair_open_tail(raw: &str) -> (String, bool) {
    let mut s = raw.to_owned();
    let mut held = false;

    // Trim incomplete trailing link/image `[text](...` or trailing `[text`
    if let Some(open_sq) = s.rfind('[') {
        let tail = &s[open_sq..];
        let has_close = tail.contains(']');
        if !has_close && tail.len() <= 200 && !tail.contains('\n') {
            s.truncate(open_sq);
            held = true;
        } else if let Some(mid) = tail.find("](") {
            if !tail[mid + 2..].contains(')') && !tail[mid + 2..].contains('\n') {
                s.truncate(open_sq);
                held = true;
            }
        }
    }

    // Trim trailing unfinished `<tag`
    if let Some(lt) = s.rfind('<') {
        let tail = &s[lt..];
        if !tail.contains('>') && !tail.contains('\n') && tail.len() <= 64 {
            s.truncate(lt);
            held = true;
        }
    }

    // Auto-close unclosed inline code span
    let mut in_code = 0usize;
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let mut n = 0;
            while i + n < bytes.len() && bytes[i + n] == b'`' {
                n += 1;
            }
            if in_code == 0 {
                in_code = n;
            } else if in_code == n {
                in_code = 0;
            }
            i += n;
        } else {
            i += 1;
        }
    }
    if in_code > 0 {
        for _ in 0..in_code {
            s.push('`');
        }
        return (s, held);
    }

    // Auto-close unclosed `**`, `*`, `~~`
    let mut bold = false;
    let mut italic = false;
    let mut strike = false;
    let b = s.as_bytes();
    let mut k = 0;
    while k < b.len() {
        if b[k] == b'\\' {
            k += 2;
            continue;
        }
        if b[k] == b'`' {
            if let Some((_, end)) = match_code_span(&s, k) {
                k = end;
                continue;
            }
            k += 1;
            continue;
        }
        if k + 1 < b.len() && b[k] == b'*' && b[k + 1] == b'*' {
            bold = !bold;
            k += 2;
            continue;
        }
        if b[k] == b'*' {
            if (k == 0 || b[k - 1] != b' ') || (k + 1 < b.len() && b[k + 1] != b' ') {
                italic = !italic;
            }
            k += 1;
            continue;
        }
        if k + 1 < b.len() && b[k] == b'~' && b[k + 1] == b'~' {
            strike = !strike;
            k += 2;
            continue;
        }
        k += 1;
    }
    if strike {
        s.push_str("~~");
    }
    if italic {
        s.push('*');
    }
    if bold {
        s.push_str("**");
    }
    (s, held)
}
