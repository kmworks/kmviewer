//! EPUB package parsing and classification.
//!
//! Follows the same dependency-light approach as kmrs (`zip` + `roxmltree`):
//! read `META-INF/container.xml` → OPF package → metadata, manifest, spine,
//! table of contents (EPUB 3 `nav` or EPUB 2 NCX) and landmarks. Image-based
//! comic EPUBs are recognized with YACReader's spine rules so they can be read
//! in the paged image reader; everything else goes to the WebView book reader.

use std::collections::HashMap;

pub const CONTAINER_XML: &str = "META-INF/container.xml";
const OPF_MEDIA_TYPE: &str = "application/oebps-package+xml";
const NCX_MEDIA_TYPE: &str = "application/x-dtbncx+xml";

/// A spine XHTML wrapper may carry a few incidental characters (page number,
/// chapter marker); more than that is real text.
const MAX_WRAPPER_TEXT_CHARS: usize = 32;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EpubMetadata {
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub description: Option<String>,
    pub date: Option<String>,
    pub identifier: Option<String>,
    pub series: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManifestItem {
    /// Archive path resolved against the OPF directory.
    pub path: String,
    pub media_type: String,
    pub properties: Vec<String>,
}

impl ManifestItem {
    pub fn has_property(&self, name: &str) -> bool {
        self.properties
            .iter()
            .any(|p| p == name || p.ends_with(&format!(":{name}")))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpineItem {
    pub idref: String,
    pub linear: bool,
    pub properties: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TocEntry {
    pub label: String,
    /// Archive path of the target document (`""` for grouping entries).
    pub path: String,
    pub fragment: Option<String>,
    pub children: Vec<TocEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EpubLayout {
    Reflowable,
    PrePaginated,
}

#[derive(Debug, Clone)]
pub struct EpubPackage {
    pub metadata: EpubMetadata,
    pub manifest: HashMap<String, ManifestItem>,
    pub spine: Vec<SpineItem>,
    /// `Some(true)` for right-to-left, `Some(false)` for left-to-right.
    pub rtl: Option<bool>,
    pub layout: EpubLayout,
    /// Archive path of the declared cover image.
    pub cover: Option<String>,
    pub toc: Vec<TocEntry>,
    pub landmarks: Vec<TocEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EpubKind {
    /// Every (or nearly every) spine item is a single page image: read in the image reader.
    ImageComic { pages: Vec<String> },
    /// Fixed-layout EPUB with rich XHTML pages: read in the WebView reader.
    FixedLayout,
    /// Reflowable text EPUB: read in the WebView reader.
    Reflowable,
}

/// One linear spine document resolved to its archive path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpineDoc {
    pub path: String,
    pub media_type: String,
}

/// Entry reader by normalized archive path.
pub type EntryReader<'a> = dyn FnMut(&str) -> Option<Vec<u8>> + 'a;

/// Normalizes an archive path: forward slashes, no leading `/`, resolved `.` / `..`.
/// Returns `None` if the path escapes the archive root.
pub fn normalize_path(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    let unified = path.replace('\\', "/");
    for part in unified.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2]))
        {
            out.push((h << 4) | l);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Splits an href into `(path, fragment)`, dropping any query string.
pub fn split_href(href: &str) -> (String, Option<String>) {
    let (before_frag, fragment) = match href.split_once('#') {
        Some((p, f)) => (p, Some(percent_decode(f)).filter(|s| !s.is_empty())),
        None => (href, None),
    };
    let path = before_frag.split('?').next().unwrap_or(before_frag);
    (percent_decode(path), fragment)
}

/// Resolves `reference` relative to `document_path` inside the archive.
pub fn resolve_path(document_path: &str, reference: &str) -> Option<String> {
    if reference.contains("://")
        || reference.starts_with("data:")
        || reference.starts_with("mailto:")
    {
        return None;
    }
    let (path, _) = split_href(reference);
    if path.is_empty() {
        return normalize_path(document_path);
    }
    if let Some(rooted) = path.strip_prefix('/') {
        return normalize_path(rooted);
    }
    let base = match document_path.rfind('/') {
        Some(i) => &document_path[..i],
        None => "",
    };
    normalize_path(&format!("{base}/{path}"))
}

fn collapse_ws(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Strips tags from an HTML fragment and collapses whitespace.
pub fn strip_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    collapse_ws(&out)
}

fn read_text(read: &mut EntryReader<'_>, path: &str) -> Option<String> {
    let bytes = read(path)?;
    let text = String::from_utf8_lossy(&bytes);
    Some(text.trim_start_matches('\u{feff}').to_owned())
}

fn find_opf_path(read: &mut EntryReader<'_>) -> Result<String, String> {
    let xml = read_text(read, CONTAINER_XML)
        .ok_or_else(|| "Missing META-INF/container.xml".to_owned())?;
    let doc = roxmltree::Document::parse(&xml)
        .map_err(|e| format!("Invalid META-INF/container.xml: {e}"))?;
    let mut first: Option<String> = None;
    let mut preferred: Option<String> = None;
    for node in doc.descendants().filter(|n| n.has_tag_name("rootfile")) {
        let Some(full_path) = node.attribute("full-path") else {
            continue;
        };
        if first.is_none() {
            first = Some(full_path.to_owned());
        }
        if preferred.is_none() && node.attribute("media-type") == Some(OPF_MEDIA_TYPE) {
            preferred = Some(full_path.to_owned());
        }
    }
    let chosen = preferred
        .or(first)
        .ok_or_else(|| "container.xml names no package document".to_owned())?;
    normalize_path(&chosen).ok_or_else(|| format!("Invalid package path: {chosen}"))
}

fn parse_opf(opf_path: &str, xml: &str) -> Result<(EpubPackage, Option<String>), String> {
    let doc = roxmltree::Document::parse(xml).map_err(|e| format!("Invalid OPF package: {e}"))?;
    let mut pkg = EpubPackage {
        metadata: EpubMetadata::default(),
        manifest: HashMap::new(),
        spine: Vec::new(),
        rtl: None,
        layout: EpubLayout::Reflowable,
        cover: None,
        toc: Vec::new(),
        landmarks: Vec::new(),
    };
    let mut cover_id: Option<String> = None;
    let mut ncx_id: Option<String> = None;

    if let Some(metadata) = doc.descendants().find(|n| n.has_tag_name("metadata")) {
        for node in metadata.children().filter(|n| n.is_element()) {
            let name = node.tag_name().name();
            let text = || {
                collapse_ws(
                    &node
                        .descendants()
                        .filter(|n| n.is_text())
                        .filter_map(|n| n.text())
                        .collect::<String>(),
                )
            };
            if name == "meta" {
                match (node.attribute("property"), node.attribute("name")) {
                    (Some("rendition:layout"), _) => {
                        if text() == "pre-paginated" {
                            pkg.layout = EpubLayout::PrePaginated;
                        }
                    }
                    (_, Some("fixed-layout")) => {
                        if node.attribute("content") == Some("true") {
                            pkg.layout = EpubLayout::PrePaginated;
                        }
                    }
                    (_, Some("cover")) => {
                        cover_id = node.attribute("content").map(str::to_owned);
                    }
                    (_, Some("calibre:series")) => {
                        pkg.metadata.series = node.attribute("content").map(str::to_owned);
                    }
                    (Some("belongs-to-collection"), _)
                        if node.attribute("refines").is_none() && pkg.metadata.series.is_none() =>
                    {
                        let t = text();
                        if !t.is_empty() {
                            pkg.metadata.series = Some(t);
                        }
                    }
                    _ => {}
                }
                continue;
            }
            let value = text();
            if value.is_empty() {
                continue;
            }
            match name {
                "title" => {
                    if pkg.metadata.title.is_none() {
                        pkg.metadata.title = Some(value);
                    }
                }
                "creator" => pkg.metadata.authors.push(value),
                "language" => {
                    if pkg.metadata.language.is_none() {
                        pkg.metadata.language = Some(value);
                    }
                }
                "publisher" => {
                    if pkg.metadata.publisher.is_none() {
                        pkg.metadata.publisher = Some(value);
                    }
                }
                "description" => {
                    if pkg.metadata.description.is_none() {
                        let raw: String = node
                            .descendants()
                            .filter(|n| n.is_text())
                            .filter_map(|n| n.text())
                            .collect();
                        let clean = strip_tags(&raw);
                        if !clean.is_empty() {
                            pkg.metadata.description = Some(clean);
                        }
                    }
                }
                "date" => {
                    if pkg.metadata.date.is_none() {
                        pkg.metadata.date = Some(value);
                    }
                }
                "identifier" => {
                    let upper = value.to_ascii_uppercase();
                    if upper.contains("ISBN") || pkg.metadata.identifier.is_none() {
                        pkg.metadata.identifier = Some(value);
                    }
                }
                _ => {}
            }
        }
    }

    if let Some(manifest) = doc.descendants().find(|n| n.has_tag_name("manifest")) {
        for item in manifest.children().filter(|n| n.has_tag_name("item")) {
            let (Some(id), Some(href)) = (item.attribute("id"), item.attribute("href")) else {
                continue;
            };
            let Some(path) = resolve_path(opf_path, href) else {
                continue;
            };
            let properties = item
                .attribute("properties")
                .map(|p| p.split_whitespace().map(str::to_owned).collect())
                .unwrap_or_default();
            pkg.manifest.insert(
                id.to_owned(),
                ManifestItem {
                    path,
                    media_type: item.attribute("media-type").unwrap_or("").to_owned(),
                    properties,
                },
            );
        }
    }

    if let Some(spine) = doc.descendants().find(|n| n.has_tag_name("spine")) {
        ncx_id = spine.attribute("toc").map(str::to_owned);
        pkg.rtl = match spine.attribute("page-progression-direction") {
            Some("rtl") => Some(true),
            Some("ltr") => Some(false),
            _ => None,
        };
        for itemref in spine.children().filter(|n| n.has_tag_name("itemref")) {
            let Some(idref) = itemref.attribute("idref") else {
                continue;
            };
            pkg.spine.push(SpineItem {
                idref: idref.to_owned(),
                linear: itemref.attribute("linear") != Some("no"),
                properties: itemref
                    .attribute("properties")
                    .map(|p| p.split_whitespace().map(str::to_owned).collect())
                    .unwrap_or_default(),
            });
        }
    }

    if pkg.manifest.is_empty() || pkg.spine.is_empty() {
        return Err("EPUB package has no manifest or spine".to_owned());
    }

    pkg.cover = pkg
        .manifest
        .values()
        .find(|i| i.has_property("cover-image"))
        .or_else(|| cover_id.as_ref().and_then(|id| pkg.manifest.get(id)))
        .filter(|i| i.media_type.starts_with("image/"))
        .map(|i| i.path.clone());

    Ok((pkg, ncx_id))
}

/// Parses an EPUB 3 navigation document into `(toc, landmarks)`.
fn parse_nav(opf_path: &str, nav_path: &str, xml: &str) -> (Vec<TocEntry>, Vec<TocEntry>) {
    let Ok(doc) = roxmltree::Document::parse(xml) else {
        return (Vec::new(), Vec::new());
    };
    let _ = opf_path;
    let mut toc = Vec::new();
    let mut landmarks = Vec::new();
    for nav in doc.descendants().filter(|n| n.has_tag_name("nav")) {
        let nav_type = nav
            .attributes()
            .find(|a| a.name() == "type")
            .map(|a| a.value())
            .unwrap_or("");
        let target = if nav_type.split_whitespace().any(|t| t == "toc") {
            &mut toc
        } else if nav_type.split_whitespace().any(|t| t == "landmarks") {
            &mut landmarks
        } else {
            continue;
        };
        if let Some(ol) = nav.children().find(|n| n.has_tag_name("ol")) {
            *target = parse_nav_list(ol, nav_path);
        }
    }
    (toc, landmarks)
}

fn parse_nav_list(list: roxmltree::Node<'_, '_>, doc_path: &str) -> Vec<TocEntry> {
    let mut out = Vec::new();
    for li in list.children().filter(|n| n.has_tag_name("li")) {
        let link = li
            .children()
            .find(|n| n.has_tag_name("a") || n.has_tag_name("span"));
        let Some(link) = link else { continue };
        let label = collapse_ws(
            &link
                .descendants()
                .filter(|n| n.is_text())
                .filter_map(|n| n.text())
                .collect::<String>(),
        );
        let (path, fragment) = match link.attribute("href") {
            Some(href) => {
                let (_, frag) = split_href(href);
                (resolve_path(doc_path, href).unwrap_or_default(), frag)
            }
            None => (String::new(), None),
        };
        let children = li
            .children()
            .find(|n| n.has_tag_name("ol"))
            .map(|ol| parse_nav_list(ol, doc_path))
            .unwrap_or_default();
        if label.is_empty() && path.is_empty() {
            continue;
        }
        out.push(TocEntry {
            label: if label.is_empty() {
                "Untitled".to_owned()
            } else {
                label
            },
            path,
            fragment,
            children,
        });
    }
    out
}

fn parse_ncx(ncx_path: &str, xml: &str) -> Vec<TocEntry> {
    let Ok(doc) = roxmltree::Document::parse(xml) else {
        return Vec::new();
    };
    let Some(map) = doc.descendants().find(|n| n.has_tag_name("navMap")) else {
        return Vec::new();
    };
    map.children()
        .filter(|n| n.has_tag_name("navPoint"))
        .filter_map(|np| parse_nav_point(np, ncx_path))
        .collect()
}

fn parse_nav_point(np: roxmltree::Node<'_, '_>, ncx_path: &str) -> Option<TocEntry> {
    let label = np
        .children()
        .find(|n| n.has_tag_name("navLabel"))
        .map(|l| {
            collapse_ws(
                &l.descendants()
                    .filter(|n| n.is_text())
                    .filter_map(|n| n.text())
                    .collect::<String>(),
            )
        })
        .unwrap_or_default();
    let src = np
        .children()
        .find(|n| n.has_tag_name("content"))
        .and_then(|c| c.attribute("src"))?;
    let (_, fragment) = split_href(src);
    let path = resolve_path(ncx_path, src)?;
    let children = np
        .children()
        .filter(|n| n.has_tag_name("navPoint"))
        .filter_map(|c| parse_nav_point(c, ncx_path))
        .collect();
    Some(TocEntry {
        label: if label.is_empty() {
            path.clone()
        } else {
            label
        },
        path,
        fragment,
        children,
    })
}

/// Parses an EPUB from an archive entry reader.
pub fn parse(read: &mut EntryReader<'_>) -> Result<EpubPackage, String> {
    let opf_path = find_opf_path(read)?;
    let opf_xml = read_text(read, &opf_path)
        .ok_or_else(|| format!("Package document not found: {opf_path}"))?;
    let (mut pkg, ncx_id) = parse_opf(&opf_path, &opf_xml)?;
    let nav_path = pkg
        .manifest
        .values()
        .find(|i| i.has_property("nav"))
        .map(|i| i.path.clone());
    let ncx_path = ncx_id
        .and_then(|id| pkg.manifest.get(&id).map(|i| i.path.clone()))
        .or_else(|| {
            pkg.manifest
                .values()
                .find(|i| i.media_type == NCX_MEDIA_TYPE)
                .map(|i| i.path.clone())
        });
    if let Some(nav_path) = nav_path
        && let Some(xml) = read_text(read, &nav_path)
    {
        let (toc, landmarks) = parse_nav(&opf_path, &nav_path, &xml);
        pkg.toc = toc;
        pkg.landmarks = landmarks;
    }
    if pkg.toc.is_empty()
        && let Some(ncx_path) = ncx_path
        && let Some(xml) = read_text(read, &ncx_path)
    {
        pkg.toc = parse_ncx(&ncx_path, &xml);
    }
    Ok(pkg)
}

/// Linear, non-navigation spine documents in reading order.
pub fn spine_documents(pkg: &EpubPackage) -> Vec<SpineDoc> {
    pkg.spine
        .iter()
        .filter(|s| s.linear)
        .filter_map(|s| pkg.manifest.get(&s.idref))
        .filter(|m| !m.has_property("nav"))
        .map(|m| SpineDoc {
            path: m.path.clone(),
            media_type: m.media_type.clone(),
        })
        .collect()
}

fn is_image_media_type(mt: &str) -> bool {
    mt.starts_with("image/") && mt != "image/svg+xml"
}

fn is_document_media_type(mt: &str) -> bool {
    mt == "application/xhtml+xml" || mt == "text/html" || mt == "image/svg+xml"
}

fn is_non_rendered_tag(tag: &str) -> bool {
    matches!(
        tag,
        "head" | "script" | "style" | "title" | "desc" | "metadata"
    )
}

fn attr_value(tag_body: &str, name: &str) -> Option<String> {
    let bytes = tag_body.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if start == i {
            break;
        }
        let attr = &tag_body[start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = None;
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let vstart = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                value = Some(tag_body[vstart..i].to_owned());
                i += 1;
            } else {
                let vstart = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    i += 1;
                }
                value = Some(tag_body[vstart..i].to_owned());
            }
        }
        let local = attr.rsplit(':').next().unwrap_or(attr);
        if local.eq_ignore_ascii_case(name) {
            return value;
        }
    }
    None
}

fn is_hidden_tag(tag_body: &str) -> bool {
    if attr_value(tag_body, "hidden").is_some() {
        return true;
    }
    if let Some(style) = attr_value(tag_body, "style") {
        let compact: String = style
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect::<String>()
            .to_ascii_lowercase();
        return compact.contains("display:none") || compact.contains("visibility:hidden");
    }
    false
}

/// Lenient HTML scan of a fixed-layout wrapper document (YACReader's rules):
/// returns the single referenced image if the document has at most
/// `MAX_WRAPPER_TEXT_CHARS` visible characters and references exactly one image.
pub fn wrapper_image(
    html: &str,
    doc_path: &str,
    exists: &mut dyn FnMut(&str) -> bool,
) -> Result<String, String> {
    let mut images: Vec<String> = Vec::new();
    let mut text_chars = 0usize;
    let mut skip_stack: Vec<String> = Vec::new();
    let mut rest = html;
    while let Some(lt) = rest.find('<') {
        let chunk = &rest[..lt];
        if skip_stack.is_empty() {
            text_chars += chunk
                .chars()
                .filter(|c| !c.is_whitespace() && !c.is_control())
                .count();
        }
        let after = &rest[lt + 1..];
        let Some(gt) = after.find('>') else { break };
        let raw = &after[..gt];
        rest = &after[gt + 1..];
        if raw.starts_with('!') || raw.starts_with('?') {
            continue;
        }
        if let Some(close) = raw.strip_prefix('/') {
            let tag = close.trim().to_ascii_lowercase();
            if let Some(pos) = skip_stack.iter().rposition(|t| *t == tag) {
                skip_stack.truncate(pos);
            }
            continue;
        }
        let self_closing = raw.ends_with('/');
        let name_end = raw
            .find(|c: char| c.is_whitespace() || c == '/')
            .unwrap_or(raw.len());
        let tag = raw[..name_end].to_ascii_lowercase();
        let body = &raw[name_end..];
        if !skip_stack.is_empty() {
            if !self_closing {
                skip_stack.push(tag);
            }
            continue;
        }
        if is_non_rendered_tag(&tag) || is_hidden_tag(body) {
            if !self_closing {
                skip_stack.push(tag);
            }
            continue;
        }
        let reference = match tag.as_str() {
            "img" => attr_value(body, "src"),
            "image" => attr_value(body, "href"),
            "object" => attr_value(body, "data"),
            _ => None,
        };
        if let Some(reference) = reference
            && let Some(resolved) = resolve_path(doc_path, &reference)
            && exists(&resolved)
            && !images.contains(&resolved)
        {
            images.push(resolved);
        }
    }
    if text_chars > MAX_WRAPPER_TEXT_CHARS {
        return Err(format!("{doc_path} has {text_chars} characters of text"));
    }
    if images.len() != 1 {
        return Err(format!("{doc_path} references {} images", images.len()));
    }
    Ok(images.remove(0))
}

/// Decides how an EPUB should be read.
pub fn classify(
    pkg: &EpubPackage,
    read: &mut EntryReader<'_>,
    accept_image: &dyn Fn(&str) -> bool,
) -> EpubKind {
    let docs = spine_documents(pkg);
    let tolerance = (docs.len() / 20).max(1);
    let mut pages = Vec::with_capacity(docs.len());
    let mut rejected = 0usize;
    for doc in &docs {
        if rejected > tolerance {
            break;
        }
        if is_image_media_type(&doc.media_type) && accept_image(&doc.path) {
            pages.push(doc.path.clone());
            continue;
        }
        if is_document_media_type(&doc.media_type)
            && let Some(bytes) = read(&doc.path)
        {
            let html = String::from_utf8_lossy(&bytes);
            let mut exists = |p: &str| accept_image(p);
            if let Ok(image) = wrapper_image(&html, &doc.path, &mut exists) {
                pages.push(image);
                continue;
            }
        }
        rejected += 1;
    }
    if rejected <= tolerance && !pages.is_empty() {
        return EpubKind::ImageComic { pages };
    }
    match pkg.layout {
        EpubLayout::PrePaginated => EpubKind::FixedLayout,
        EpubLayout::Reflowable => EpubKind::Reflowable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map_reader<S: AsRef<str>>(files: HashMap<&str, S>) -> impl FnMut(&str) -> Option<Vec<u8>> {
        move |path: &str| files.get(path).map(|s| s.as_ref().as_bytes().to_vec())
    }

    fn comic_files() -> HashMap<&'static str, &'static str> {
        HashMap::from([
            (
                CONTAINER_XML,
                r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#,
            ),
            (
                "OEBPS/content.opf",
                r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:isbn:9781234567897</dc:identifier>
    <dc:title>Sample Comic EPUB</dc:title>
    <dc:creator>Artist One</dc:creator>
    <dc:language>ja</dc:language>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>
    <item id="p1" href="pages/p1.xhtml" media-type="application/xhtml+xml"/>
    <item id="p2" href="images/p2.jpg" media-type="image/jpeg"/>
    <item id="p3" href="pages/p3.xhtml" media-type="application/xhtml+xml"/>
    <item id="i1" href="images/p1.jpg" media-type="image/jpeg"/>
    <item id="i3" href="images/p3.jpg" media-type="image/jpeg"/>
  </manifest>
  <spine page-progression-direction="rtl">
    <itemref idref="p1"/>
    <itemref idref="p2"/>
    <itemref idref="p3"/>
    <itemref idref="nav" linear="no"/>
  </spine>
</package>"#,
            ),
            (
                "OEBPS/pages/p1.xhtml",
                r#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>1</title></head><body><img src="../images/p1.jpg"/><div style="display:none">hidden ocr layer text that is long enough to matter otherwise</div></body></html>"#,
            ),
            (
                "OEBPS/pages/p3.xhtml",
                r#"<html xmlns="http://www.w3.org/1999/xhtml"><body><svg><image xlink:href="../images/p3.jpg"/></svg><p>12</p></body></html>"#,
            ),
            ("OEBPS/images/cover.jpg", "jpg"),
            ("OEBPS/images/p1.jpg", "jpg"),
            ("OEBPS/images/p2.jpg", "jpg"),
            ("OEBPS/images/p3.jpg", "jpg"),
        ])
    }

    #[test]
    fn parses_and_classifies_image_comic_epub() {
        let files = comic_files();
        let mut read = map_reader(files);
        let pkg = parse(&mut read).unwrap();
        assert_eq!(pkg.metadata.title.as_deref(), Some("Sample Comic EPUB"));
        assert_eq!(pkg.rtl, Some(true));
        assert_eq!(pkg.layout, EpubLayout::PrePaginated);
        assert_eq!(pkg.cover.as_deref(), Some("OEBPS/images/cover.jpg"));
        let kind = classify(&pkg, &mut read, &|p| p.ends_with(".jpg"));
        assert_eq!(
            kind,
            EpubKind::ImageComic {
                pages: vec![
                    "OEBPS/images/p1.jpg".into(),
                    "OEBPS/images/p2.jpg".into(),
                    "OEBPS/images/p3.jpg".into(),
                ]
            }
        );
    }

    #[test]
    fn parses_reflowable_novel_with_nav_toc_and_positions() {
        let files = HashMap::from([
            (
                CONTAINER_XML,
                r#"<container><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#,
            ),
            (
                "content.opf",
                r#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Novel</dc:title><dc:description>&lt;p&gt;A &amp; B&lt;/p&gt;</dc:description></metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>"#,
            ),
            (
                "nav.xhtml",
                r#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
<nav epub:type="toc"><ol><li><a href="text/c1.xhtml">Chapter 1</a><ol><li><a href="text/c1.xhtml#s2">Section 1.2</a></li></ol></li><li><a href="text/c2.xhtml">Chapter 2</a></li></ol></nav>
<nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="text/c1.xhtml">Start</a></li></ol></nav>
</body></html>"#,
            ),
            ("text/c1.xhtml", "<p>long</p>"),
            ("text/c2.xhtml", "<p>short</p>"),
        ]);
        let mut read = map_reader(files);
        let pkg = parse(&mut read).unwrap();
        assert_eq!(pkg.metadata.description.as_deref(), Some("A & B"));
        assert_eq!(pkg.layout, EpubLayout::Reflowable);
        assert_eq!(pkg.toc.len(), 2);
        assert_eq!(pkg.toc[0].label, "Chapter 1");
        assert_eq!(pkg.toc[0].path, "text/c1.xhtml");
        assert_eq!(pkg.toc[0].children[0].fragment.as_deref(), Some("s2"));
        assert_eq!(pkg.landmarks.len(), 1);
        assert_eq!(classify(&pkg, &mut read, &|_| false), EpubKind::Reflowable);
    }
}
