use crate::html::{escape_attr, escape_text, is_combining_mark};

/// Sorted table of unique 8-char hex prefixes mapped to their full 36-char UUIDs.
#[derive(Default)]
pub struct AgentIndex {
    /// Sorted by `prefix` (8 lowercase hex bytes).
    entries: Vec<([u8; 8], [u8; 36])>,
    /// Optional origin (e.g. `https://agents.example`) for matching same-origin `/a/<uuid>` links.
    origin: String,
}

impl AgentIndex {
    /// Loads newline-delimited 36-char UUIDs into a deduplicated unique-prefix table.
    pub fn set_ids(&mut self, data: &str) {
        self.entries.clear();
        let mut raw: Vec<([u8; 8], [u8; 36])> = Vec::new();
        for line in data.lines() {
            let b = line.as_bytes();
            if b.len() == 36 && is_uuid_bytes(b) {
                let mut prefix = [0u8; 8];
                let mut full = [0u8; 36];
                prefix.copy_from_slice(&b[..8]);
                full.copy_from_slice(b);
                raw.push((prefix, full));
            }
        }
        raw.sort_unstable_by_key(|e| e.0);
        let mut i = 0;
        while i < raw.len() {
            let p = raw[i].0;
            let mut j = i + 1;
            while j < raw.len() && raw[j].0 == p {
                j += 1;
            }
            // Keep only prefixes that uniquely identify a single agent id.
            let mut unique = true;
            for k in (i + 1)..j {
                if raw[k].1 != raw[i].1 {
                    unique = false;
                    break;
                }
            }
            if unique {
                self.entries.push(raw[i]);
            }
            i = j;
        }
    }

    pub fn set_origin(&mut self, origin: &str) {
        self.origin.clear();
        self.origin.push_str(origin.trim_end_matches('/'));
    }

    pub fn resolve_short(&self, short: &[u8]) -> Option<&str> {
        if short.len() != 8 || !short.iter().all(|&b| is_lower_hex(b)) {
            return None;
        }
        let mut key = [0u8; 8];
        key.copy_from_slice(short);
        let idx = self.entries.binary_search_by_key(&key, |e| e.0).ok()?;
        std::str::from_utf8(&self.entries[idx].1).ok()
    }

    pub fn resolve_code(&self, code: &str) -> Option<String> {
        let b = code.as_bytes();
        if b.len() == 36 && is_uuid_bytes(b) {
            return Some(code.to_owned());
        }
        if b.len() == 8 {
            return self.resolve_short(b).map(str::to_owned);
        }
        None
    }

    pub fn agent_of_local_path<'a>(&self, raw: &'a str) -> Option<&'a str> {
        extract_agent_path(raw)
    }

    pub fn agent_of_web_href<'a>(&self, href: &'a str) -> Option<&'a str> {
        if self.origin.is_empty() {
            return None;
        }
        let rest = href.strip_prefix(self.origin.as_str())?;
        if rest.contains('?') || rest.contains('#') {
            return None;
        }
        extract_agent_path(rest)
    }
}

pub fn extract_agent_path(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/a/")?;
    let trimmed = rest.strip_suffix('/').unwrap_or(rest);
    if trimmed.len() == 36 && is_uuid_bytes(trimmed.as_bytes()) {
        Some(trimmed)
    } else {
        None
    }
}

pub fn is_on_machine(address: &str) -> bool {
    address.starts_with("file:")
        || address.starts_with("/cloud/")
        || address.starts_with("/workspace/")
        || address.starts_with("/tmp/")
        || address.starts_with("/root/")
        || address.starts_with("/home/")
}

#[inline]
pub fn is_lower_hex(b: u8) -> bool {
    matches!(b, b'0'..=b'9' | b'a'..=b'f')
}

pub fn is_uuid_bytes(b: &[u8]) -> bool {
    if b.len() != 36 {
        return false;
    }
    for (i, &c) in b.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if c != b'-' {
                return false;
            }
        } else if !is_lower_hex(c) {
            return false;
        }
    }
    true
}

pub fn push_agent_chip(out: &mut String, id: &str, written: &str, has_chips: &mut bool) {
    *has_chips = true;
    out.push_str(r#"<a href="/a/"#);
    escape_attr(out, id);
    out.push_str(r#"" class="agent-chip" title=""#);
    escape_attr(out, id);
    out.push_str(r#"" data-agent-chip=""#);
    escape_attr(out, id);
    out.push_str(r#"">"#);
    escape_text(out, written);
    out.push_str("</a>");
}

fn is_disallowed_before(ch: char) -> bool {
    ch.is_alphabetic()
        || ch.is_numeric()
        || is_combining_mark(ch)
        || matches!(
            ch,
            '_' | '/' | '-' | '[' | '.' | '#' | '@' | '=' | '?' | '&' | ':'
        )
}

fn is_disallowed_after(ch: char, rest_after: &str) -> bool {
    if ch.is_alphabetic()
        || ch.is_numeric()
        || is_combining_mark(ch)
        || matches!(ch, '_' | '/' | '@' | '-' | ']')
    {
        return true;
    }
    if ch == '.' {
        if let Some(next) = rest_after.chars().next() {
            if next.is_alphabetic() || next.is_numeric() {
                return true;
            }
        }
    }
    false
}

/// Emits plain text, turning standalone UUIDs and unique 8-char hex prefixes into `.agent-chip` links.
pub fn emit_text_with_mentions(
    out: &mut String,
    text: &str,
    index: &AgentIndex,
    link_mentions: bool,
    has_chips: &mut bool,
) {
    if !link_mentions || text.len() < 8 {
        escape_text(out, text);
        return;
    }
    let bytes = text.as_bytes();
    let mut emitted = 0usize;
    let mut i = 0usize;
    while i + 8 <= bytes.len() {
        if !is_lower_hex(bytes[i]) {
            i += 1;
            continue;
        }
        // Check preceding char boundary.
        if i > 0 {
            let prev = text[..i].chars().next_back().unwrap();
            if is_disallowed_before(prev) {
                i += 1;
                continue;
            }
        }
        // Check if 8 lower-hex chars start here.
        if !bytes[i..i + 8].iter().all(|&b| is_lower_hex(b)) {
            i += 1;
            continue;
        }
        // Try full 36-char UUID first, then 8-char short prefix.
        let (matched_len, resolved_id): (usize, Option<&str>) =
            if i + 36 <= bytes.len() && is_uuid_bytes(&bytes[i..i + 36]) {
                (36, Some(&text[i..i + 36]))
            } else {
                (8, index.resolve_short(&bytes[i..i + 8]))
            };

        let end = i + matched_len;
        let after_ok = if end < bytes.len() {
            let next = text[end..].chars().next().unwrap();
            !is_disallowed_after(next, &text[end + next.len_utf8()..])
        } else {
            true
        };

        if after_ok {
            if let Some(id) = resolved_id {
                if emitted < i {
                    escape_text(out, &text[emitted..i]);
                }
                push_agent_chip(out, id, &id[..8], has_chips);
                emitted = end;
                i = end;
                continue;
            }
        }
        i += 1;
    }
    if emitted < text.len() {
        escape_text(out, &text[emitted..]);
    }
}
