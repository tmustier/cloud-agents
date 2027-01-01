/// Elanor CSS module class names (verified by unit tests against `@earendil-works/elanor-markdown`).
pub const CLS_ROOT: &str = "markdown-module_root__NUlU6 prose-module_root__6zj86";
pub const CLS_P: &str = "text-module_text__qwd2n";
pub const CLS_HEADING: &str = "heading-module_heading__CZjhE";
pub const CLS_H_LEVELS: [&str; 6] = [
    "heading-module_app1__s-BUP",
    "heading-module_app2__spn5C",
    "heading-module_app3__iuofZ",
    "heading-module_app4__pw0xy",
    "heading-module_app5__vhE7P",
    "heading-module_app6__NAJir",
];
pub const CLS_STRONG: &str = "strong-module_root__kt1aC";
pub const CLS_EM: &str = "emphasis-module_root__0qt46";
pub const CLS_CODE: &str = "inline-code-module_root__fGvLx";
pub const CLS_LINK: &str = "link-module_root__svb26";
pub const CLS_QUOTE: &str = "blockquote-module_root__P4cs1";
pub const CLS_SEP: &str = "separator-module_root__pojq5";
pub const CLS_LIST: &str = "list-module_root__FWPeS";
pub const CLS_LI: &str = "list-module_item__MwCeX";
pub const CLS_TASK_LI: &str = "list-module_item__MwCeX markdown-module_task__y-CSz";
pub const CLS_TASK_BOX: &str = "checkbox-module_root__vadAx markdown-module_checkbox__VAHs4";
pub const CLS_TASK_IND: &str = "checkbox-module_indicator__ODwXy";
pub const CLS_TABLE_WRAP: &str = "native-scroll-module_viewport__iav1A table-module_container__rHptw";
pub const CLS_TABLE: &str = "table-module_table__l4qQP";
pub const CLS_TR: &str = "table-module_row__KzOjz";
pub const CLS_TD: &str = "table-module_cell__sXC14";
pub const CLS_TH: &str = "table-module_cell__sXC14 table-module_headerCell__AUCk3";
pub const CLS_SNIPPET: &str = "code-snippet-module_root__tK5do";
pub const CLS_SNIPPET_SCROLL: &str =
    "native-scroll-module_viewport__iav1A code-snippet-module_scroller__iLdbO";
pub const CLS_SNIPPET_PRE: &str = "code-snippet-module_content__xM4-y";
pub const CLS_SNIPPET_CODE: &str = "code-snippet-module_code__a51dG";
pub const CLS_SNIPPET_ACTS: &str = "code-snippet-module_actions__UvgoN";
pub const CLS_COPY_BTN: &str = "icon-button-module_root__eSrKF copy-button-module_button__O-CK9";
pub const CLS_FORMULA: &str = "markdown-module_formula__nmucm";
pub const CLS_FORMULA_DISPLAY: &str = "markdown-module_formula__nmucm markdown-module_display__DczJx";
pub const CLS_TOGETHER: &str = "markdown-module_together__MvZ0x";

pub const COPY_SVG: &str = concat!(
    r#"<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" focusable="false"><path d="M360-240q-29.7 0-50.85-21.15Q288-282.3 288-312v-480q0-29.7 21.15-50.85Q330.3-864 360-864h384q29.7 0 50.85 21.15Q816-821.7 816-792v480q0 29.7-21.15 50.85Q773.7-240 744-240H360Zm0-72h384v-480H360v480ZM216-96q-29.7 0-50.85-21.15Q144-138.3 144-168v-552h72v552h456v72H216Zm144-216v-480 480Z"></path></svg>"#,
    r#"<svg class="copy-button-module_copiedIcon__-xEW0" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" focusable="false"><path d="M389-267 195-460l51-52 143 143 325-324 51 51-376 375Z"></path></svg>"#,
    r#"<svg class="copy-button-module_errorIcon__gGjtF" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" focusable="false"><path d="M479.79-288q15.21 0 25.71-10.29t10.5-25.5q0-15.21-10.29-25.71t-25.5-10.5q-15.21 0-25.71 10.29t-10.5 25.5q0 15.21 10.29 25.71t25.5 10.5ZM444-432h72v-240h-72v240Zm36.28 336Q401-96 331-126t-122.5-82.5Q156-261 126-330.96t-30-149.5Q96-560 126-629.5q30-69.5 82.5-122T330.96-834q69.96-30 149.5-30t149.04 30q69.5 30 122 82.5T834-629.28q30 69.73 30 149Q864-401 834-331t-82.5 122.5Q699-156 629.28-126q-69.73 30-149 30Zm-.28-72q130 0 221-91t91-221q0-130-91-221t-221-91q-130 0-221 91t-91 221q0 130 91 221t221 91Zm0-312Z"></path></svg>"#,
);

pub const CHECK_SVG: &str = r#"<svg class="checkbox-module_check__3ZnhW" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 -960 960 960" fill="currentColor" focusable="false"><path d="M389-267 195-460l51-52 143 143 325-324 51 51-376 375Z"></path></svg>"#;

#[inline]
pub fn escape_text(out: &mut String, s: &str) {
    let bytes = s.as_bytes();
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        let rep = match b {
            b'&' => "&amp;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            _ => continue,
        };
        if start < i {
            out.push_str(&s[start..i]);
        }
        out.push_str(rep);
        start = i + 1;
    }
    if start < s.len() {
        out.push_str(&s[start..]);
    }
}

#[inline]
pub fn escape_attr(out: &mut String, s: &str) {
    let bytes = s.as_bytes();
    let mut start = 0;
    for (i, &b) in bytes.iter().enumerate() {
        let rep = match b {
            b'&' => "&amp;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            b'"' => "&quot;",
            _ => continue,
        };
        if start < i {
            out.push_str(&s[start..i]);
        }
        out.push_str(rep);
        start = i + 1;
    }
    if start < s.len() {
        out.push_str(&s[start..]);
    }
}

pub fn push_code_block(out: &mut String, code: &str, language: Option<&str>) {
    out.push_str(r#"<div data-reveal="with-next" data-code-snippet="" data-variant="block" class=""#);
    out.push_str(CLS_SNIPPET);
    out.push_str(r#""><div dir="ltr" data-fade="" class=""#);
    out.push_str(CLS_SNIPPET_SCROLL);
    out.push_str(r#""><pre class=""#);
    out.push_str(CLS_SNIPPET_PRE);
    out.push_str(r#""><code class=""#);
    out.push_str(CLS_SNIPPET_CODE);
    if let Some(lang) = language {
        if !lang.is_empty() {
            out.push_str(r#"" data-language=""#);
            escape_attr(out, lang);
        }
    }
    out.push_str(r#"">"#);
    escape_text(out, code);
    out.push_str(r#"</code></pre></div><span class=""#);
    out.push_str(CLS_SNIPPET_ACTS);
    out.push_str(r#""><button type="button" tabindex="0" aria-label="Copy" title="Copy" data-copy-state="idle" data-elanor="copy-button" data-elanor-copy-value=""#);
    escape_attr(out, code);
    out.push_str(r#"" data-elanor-copied-label="Copied." data-elanor-error-label="Could not copy. Try again or copy manually." data-icon-button="" data-density="compact" data-hierarchy="tertiary" data-semantic="neutral" class=""#);
    out.push_str(CLS_COPY_BTN);
    out.push_str(r#"">"#);
    out.push_str(COPY_SVG);
    out.push_str("</button></span></div>");
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SafeTarget {
    Web { href: String, is_mailto: bool },
    Local { raw: String },
}

pub fn sanitize_link(raw: &str) -> Option<SafeTarget> {
    let cleaned = clean_url(raw);
    if cleaned.is_empty() || cleaned.len() > 2048 {
        return None;
    }
    if cleaned.starts_with("//") {
        return None;
    }
    if let Some(colon) = cleaned.find(':') {
        let scheme = &cleaned[..colon];
        if scheme.len() == 1
            && scheme.as_bytes()[0].is_ascii_alphabetic()
            && cleaned.as_bytes().get(2).is_some_and(|&b| b == b'\\' || b == b'/')
        {
            return Some(SafeTarget::Local { raw: cleaned });
        }
        if is_valid_scheme(scheme) {
            if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
                return Some(SafeTarget::Web {
                    href: encode_url(&cleaned),
                    is_mailto: false,
                });
            }
            if scheme.eq_ignore_ascii_case("mailto") {
                return Some(SafeTarget::Web {
                    href: encode_url(&cleaned),
                    is_mailto: true,
                });
            }
            return None;
        }
    }
    Some(SafeTarget::Local { raw: cleaned })
}

pub fn sanitize_image(raw: &str) -> Option<String> {
    match sanitize_link(raw)? {
        SafeTarget::Web { href, is_mailto: false } => Some(href),
        _ => None,
    }
}

fn clean_url(raw: &str) -> String {
    let trimmed = raw.trim_matches(|c: char| (c as u32) <= 0x20);
    let mut out = String::with_capacity(trimmed.len());
    for b in trimmed.chars() {
        if !matches!(b, '\t' | '\n' | '\r') {
            out.push(b);
        }
    }
    out
}

fn is_valid_scheme(s: &str) -> bool {
    let mut chars = s.bytes();
    match chars.next() {
        Some(b) if b.is_ascii_alphabetic() => {}
        _ => return false,
    }
    chars.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

fn encode_url(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b <= 0x20 || b == 0x7f || matches!(b, b'"' | b'<' | b'>' | b'\\' | b'^' | b'`' | b'{' | b'|' | b'}') {
            const HEX: &[u8; 16] = b"0123456789ABCDEF";
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0xf) as usize] as char);
        } else {
            out.push(b as char);
        }
    }
    out
}

/// Decodes common HTML entities and numeric character references (`&#...;` / `&#x...;`).
pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_owned();
    }
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi_rel) = s[i + 1..].find(';') {
                let semi = i + 1 + semi_rel;
                if semi - i <= 32 {
                    let body = &s[i + 1..semi];
                    if let Some(decoded) = decode_entity_body(body) {
                        out.push_str(decoded);
                        i = semi + 1;
                        continue;
                    }
                    if let Some(ch) = decode_numeric_entity(body) {
                        out.push(ch);
                        i = semi + 1;
                        continue;
                    }
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn decode_numeric_entity(body: &str) -> Option<char> {
    let rest = body.strip_prefix('#')?;
    let cp = if let Some(hex) = rest.strip_prefix('x').or_else(|| rest.strip_prefix('X')) {
        if hex.is_empty() || hex.len() > 6 {
            return None;
        }
        u32::from_str_radix(hex, 16).ok()?
    } else {
        if rest.is_empty() || rest.len() > 7 {
            return None;
        }
        rest.parse::<u32>().ok()?
    };
    if cp == 0 {
        return Some('\u{FFFD}');
    }
    char::from_u32(cp).or(Some('\u{FFFD}'))
}

fn decode_entity_body(body: &str) -> Option<&'static str> {
    Some(match body {
        "amp" | "AMP" => "&",
        "lt" | "LT" => "<",
        "gt" | "GT" => ">",
        "quot" | "QUOT" => "\"",
        "apos" => "'",
        "nbsp" => "\u{00A0}",
        "ndash" => "\u{2013}",
        "mdash" => "\u{2014}",
        "lsquo" => "\u{2018}",
        "rsquo" => "\u{2019}",
        "ldquo" => "\u{201C}",
        "rdquo" => "\u{201D}",
        "hellip" => "\u{2026}",
        "bull" => "\u{2022}",
        "middot" => "\u{00B7}",
        "copy" | "COPY" => "\u{00A9}",
        "reg" | "REG" => "\u{00AE}",
        "trade" => "\u{2122}",
        "times" => "\u{00D7}",
        "divide" => "\u{00F7}",
        "plusmn" => "\u{00B1}",
        "minus" => "\u{2212}",
        "ne" => "\u{2260}",
        "le" => "\u{2264}",
        "ge" => "\u{2265}",
        "larr" => "\u{2190}",
        "uarr" => "\u{2191}",
        "rarr" => "\u{2192}",
        "darr" => "\u{2193}",
        "harr" => "\u{2194}",
        "deg" => "\u{00B0}",
        "euro" => "\u{20AC}",
        "pound" => "\u{00A3}",
        "yen" => "\u{00A5}",
        "cent" => "\u{00A2}",
        "sect" => "\u{00A7}",
        "para" => "\u{00B6}",
        "laquo" => "\u{00AB}",
        "raquo" => "\u{00BB}",
        _ => return None,
    })
}

/// Unescapes CommonMark backslash-escaped ASCII punctuation.
pub fn unescape_md(s: &str) -> String {
    if !s.contains('\\') && !s.contains('&') {
        return s.to_owned();
    }
    let bytes = s.as_bytes();
    let mut tmp = String::with_capacity(s.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_punctuation() {
            tmp.push(bytes[i + 1] as char);
            i += 2;
        } else {
            let ch = s[i..].chars().next().unwrap();
            tmp.push(ch);
            i += ch.len_utf8();
        }
    }
    decode_entities(&tmp)
}

/// Approximate monospace cell width (ASCII = 1, wide/CJK/emoji = 2) for table `data-measure`.
pub fn display_width(s: &str) -> usize {
    let mut width = 0;
    for ch in s.chars() {
        let cp = ch as u32;
        if cp < 0x20 || (0x7f..0xa0).contains(&cp) {
            continue;
        }
        if is_combining_mark(ch) {
            continue;
        }
        width += if is_wide_char(cp) { 2 } else { 1 };
    }
    width
}

pub fn is_combining_mark(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x0300..=0x036F
            | 0x0483..=0x0489
            | 0x0591..=0x05BD
            | 0x05BF
            | 0x05C1..=0x05C2
            | 0x05C4..=0x05C5
            | 0x05C7
            | 0x0610..=0x061A
            | 0x064B..=0x065F
            | 0x0670
            | 0x06D6..=0x06DC
            | 0x06DF..=0x06E4
            | 0x06E7..=0x06E8
            | 0x06EA..=0x06ED
            | 0x0900..=0x0903
            | 0x093A..=0x094F
            | 0x0951..=0x0957
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x20D0..=0x20FF
            | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F
    )
}

fn is_wide_char(cp: u32) -> bool {
    matches!(
        cp,
        0x1100..=0x115F
            | 0x2329..=0x232A
            | 0x2E80..=0x303E
            | 0x3040..=0xA4CF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0xFE10..=0xFE19
            | 0xFE30..=0xFE6F
            | 0xFF00..=0xFF60
            | 0xFFE0..=0xFFE6
            | 0x1F300..=0x1FAFF
            | 0x20000..=0x3FFFD
    )
}
