//! On-device text recognition (Live Text) and speech.
//!
//! macOS uses Apple's Vision (`VNRecognizeTextRequest`) and AVFoundation
//! (`AVSpeechSynthesizer`). Other platforms report OCR as unavailable so the
//! UI hides text selection and Find.

use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// One recognized line of text, positioned in normalized page coordinates
/// (`0..1`, origin at the top-left of the unrotated page).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TextBlock {
    /// Recognized text.
    pub text: String,
    /// Left edge (0..1).
    pub x: f64,
    /// Top edge (0..1).
    pub y: f64,
    /// Width (0..1).
    pub width: f64,
    /// Height (0..1).
    pub height: f64,
}

/// Recognized text blocks of one page.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PageText {
    /// 0-based page index.
    pub index: u32,
    /// Recognized lines in reading order as reported by the recognizer.
    pub blocks: Vec<TextBlock>,
}

/// One page matching a Find query.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TextSearchHit {
    /// 0-based page index.
    pub page: u32,
    /// First matching line on the page.
    pub excerpt: String,
    /// All matching lines on the page.
    pub blocks: Vec<TextBlock>,
}

/// Result of scanning a batch of pages for a Find query.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TextSearchBatch {
    /// Matching pages within the batch.
    pub hits: Vec<TextSearchHit>,
    /// Next page index to scan (equals page count when `done`).
    pub next_index: u32,
    /// Whether the whole book has been scanned.
    pub done: bool,
}

/// Whether on-device OCR is available on this platform.
pub fn available() -> bool {
    cfg!(target_os = "macos")
}

/// Recognizes text in the page image at `path`, using the JSON cache at
/// `cache_file` when present.
pub fn recognize_page(
    _index: u32,
    path: &Path,
    cache_file: &Path,
) -> Result<Vec<TextBlock>, String> {
    if let Ok(json) = std::fs::read_to_string(cache_file)
        && let Ok(blocks) = serde_json::from_str::<Vec<TextBlock>>(&json)
    {
        return Ok(blocks);
    }
    let blocks = platform_recognize(path)?;
    if let Some(parent) = cache_file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_vec(&blocks) {
        let _ = std::fs::write(cache_file, json);
    }
    Ok(blocks)
}

/// Speaks `text` aloud, replacing anything currently spoken.
pub fn speak(text: &str) {
    #[cfg(target_os = "macos")]
    macos::speak(text);
    #[cfg(not(target_os = "macos"))]
    let _ = text;
}

/// Stops any ongoing speech.
pub fn stop_speaking() {
    #[cfg(target_os = "macos")]
    macos::stop_speaking();
}

#[cfg(not(target_os = "macos"))]
fn platform_recognize(_path: &Path) -> Result<Vec<TextBlock>, String> {
    Err("Text recognition is only available on macOS".to_owned())
}

#[cfg(target_os = "macos")]
fn platform_recognize(path: &Path) -> Result<Vec<TextBlock>, String> {
    macos::recognize(path)
}

#[cfg(target_os = "macos")]
mod macos {
    use super::TextBlock;
    use objc2::AllocAnyThread;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_avf_audio::{AVSpeechSynthesizer, AVSpeechUtterance};
    use objc2_foundation::{NSArray, NSDictionary, NSString, NSURL};
    use objc2_vision::{
        VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
    };
    use std::cell::RefCell;
    use std::path::Path;

    const PREFERRED_LANGUAGES: &[&str] = &["ja-JP", "zh-Hans", "zh-Hant", "ko-KR", "en-US"];

    thread_local! {
        static SYNTHESIZER: RefCell<Option<Retained<AVSpeechSynthesizer>>> = const { RefCell::new(None) };
    }

    pub fn recognize(path: &Path) -> Result<Vec<TextBlock>, String> {
        // Vision rejects images smaller than ~32 px on a side.
        if let Ok(dim) = imagesize::size(path)
            && (dim.width < 32 || dim.height < 32)
        {
            return Ok(Vec::new());
        }
        let path_str = path
            .to_str()
            .ok_or_else(|| "Page path is not valid UTF-8".to_owned())?;
        objc2::rc::autoreleasepool(|_| unsafe {
            let url = NSURL::fileURLWithPath(&NSString::from_str(path_str));
            let options: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::new();
            let handler = VNImageRequestHandler::initWithURL_options(
                VNImageRequestHandler::alloc(),
                &url,
                &options,
            );
            let request = VNRecognizeTextRequest::init(VNRecognizeTextRequest::alloc());
            request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
            request.setUsesLanguageCorrection(true);
            request.setAutomaticallyDetectsLanguage(true);
            if let Ok(supported) = request.supportedRecognitionLanguagesAndReturnError() {
                let supported: Vec<String> = supported.iter().map(|s| s.to_string()).collect();
                let chosen: Vec<Retained<NSString>> = PREFERRED_LANGUAGES
                    .iter()
                    .filter(|lang| supported.iter().any(|s| s == *lang))
                    .map(|lang| NSString::from_str(lang))
                    .collect();
                if !chosen.is_empty() {
                    let refs: Vec<&NSString> = chosen.iter().map(|s| &**s).collect();
                    request.setRecognitionLanguages(&NSArray::from_slice(&refs));
                }
            }
            let as_request: Retained<VNRequest> = request.clone().into_super().into_super();
            handler
                .performRequests_error(&NSArray::from_slice(&[&*as_request]))
                .map_err(|e| format!("Text recognition failed: {}", e.localizedDescription()))?;
            let Some(results) = request.results() else {
                return Ok(Vec::new());
            };
            let mut blocks = Vec::new();
            for obs in results.iter() {
                let Some(candidate) = obs.topCandidates(1).firstObject() else {
                    continue;
                };
                let text = candidate.string().to_string();
                if text.trim().is_empty() {
                    continue;
                }
                // Vision's boundingBox is normalized with a bottom-left origin.
                let rect = obs.boundingBox();
                let x = rect.origin.x.clamp(0.0, 1.0);
                let width = rect.size.width.clamp(0.0, 1.0 - x);
                let top = (1.0 - rect.origin.y - rect.size.height).clamp(0.0, 1.0);
                let height = rect.size.height.clamp(0.0, 1.0 - top);
                if width <= 0.0 || height <= 0.0 {
                    continue;
                }
                blocks.push(TextBlock {
                    text,
                    x,
                    y: top,
                    width,
                    height,
                });
            }
            Ok(blocks)
        })
    }

    pub fn speak(text: &str) {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return;
        }
        SYNTHESIZER.with(|slot| {
            let mut slot = slot.borrow_mut();
            let synth = slot.get_or_insert_with(|| unsafe {
                AVSpeechSynthesizer::init(AVSpeechSynthesizer::alloc())
            });
            unsafe {
                synth.stopSpeakingAtBoundary(objc2_avf_audio::AVSpeechBoundary::Immediate);
                let utterance =
                    AVSpeechUtterance::speechUtteranceWithString(&NSString::from_str(trimmed));
                synth.speakUtterance(&utterance);
            }
        });
    }

    pub fn stop_speaking() {
        SYNTHESIZER.with(|slot| {
            if let Some(synth) = slot.borrow().as_ref() {
                unsafe {
                    synth.stopSpeakingAtBoundary(objc2_avf_audio::AVSpeechBoundary::Immediate);
                }
            }
        });
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn recognizes_blank_image_and_caches_result() {
        const TINY_PNG: &[u8] = &[
            0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, b'I', b'H',
            b'D', b'R', 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02, 0x00, 0x00,
            0x00, 0x12, 0x16, 0xf1, 0x4a, 0x00, 0x00, 0x00, 0x13, b'I', b'D', b'A', b'T', 0x78,
            0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x9f, 0x81, 0x81, 0x81, 0x81, 0x81, 0x89, 0x01,
            0x00, 0x1d, 0x7c, 0x02, 0x81, 0x42, 0xb8, 0x6c, 0x3a, 0x00, 0x00, 0x00, 0x00, b'I',
            b'E', b'N', b'D', 0xae, 0x42, 0x60, 0x82,
        ];
        let dir = std::env::temp_dir().join(format!("kmviewer-ocr-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let img = dir.join("tiny.png");
        let cache = dir.join("ocr/page-00000.json");
        std::fs::write(&img, TINY_PNG).unwrap();
        assert!(recognize_page(0, &img, &cache).unwrap().is_empty());
        assert!(cache.is_file());

        // Render a page with real text via hayro to exercise Vision itself.
        let content = b"BT /F1 24 Tf 30 150 Td (HELLO KMVIEWER) Tj ET";
        let mut objs: Vec<(usize, Vec<u8>)> = vec![
            (1, b"<< /Type /Catalog /Pages 2 0 R >>".to_vec()),
            (2, b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec()),
            (3, b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".to_vec()),
            (4, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec()),
            (
                5,
                [
                    format!("<< /Length {} >>\nstream\n", content.len()).into_bytes(),
                    content.to_vec(),
                    b"\nendstream".to_vec(),
                ]
                .concat(),
            ),
        ];
        objs.sort_by_key(|(id, _)| *id);
        let mut pdf = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (id, body) in &objs {
            offsets.push(pdf.len());
            pdf.extend_from_slice(format!("{id} 0 obj\n").as_bytes());
            pdf.extend_from_slice(body);
            pdf.extend_from_slice(b"\nendobj\n");
        }
        let xref = pdf.len();
        pdf.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
        for off in &offsets {
            pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(
            format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
        );
        let parsed = hayro::hayro_syntax::Pdf::new(pdf).unwrap();
        let png = hayro::render(
            &parsed.pages()[0],
            &hayro::RenderCache::new(),
            &hayro::hayro_interpret::InterpreterSettings::default(),
            &hayro::RenderSettings::default(),
            &hayro::PixmapSettings {
                x_scale: 2.0,
                y_scale: 2.0,
                bg_color: hayro::vello_cpu::color::palette::css::WHITE,
            },
        )
        .into_png()
        .unwrap();
        let text_img = dir.join("text.png");
        std::fs::write(&text_img, png).unwrap();
        let blocks = recognize_page(0, &text_img, &dir.join("ocr/page-00001.json")).unwrap();
        assert!(
            blocks
                .iter()
                .any(|b| b.text.to_uppercase().contains("HELLO")),
            "expected HELLO in {blocks:?}"
        );
        assert!(available());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
