use oar_ocr::domain::tasks::{TextDetectionConfig, TextRecognitionConfig};
use oar_ocr::oarocr::{OAROCR, OAROCRBuilder, ReadingOrder};
use oar_ocr::processors::LimitType;
use oar_ocr::prelude::load_image;
use oar_ocr::core::config::{OrtExecutionProvider, OrtSessionConfig};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::Manager;

const DET_MODEL: &str = "pp-ocrv5_mobile_det.onnx";
const REC_MODEL: &str = "pp-ocrv5_mobile_rec.onnx";
const DICT_FILE: &str = "ppocrv5_dict.txt";

#[derive(Clone, Serialize)]
pub struct OcrPoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Clone, Serialize)]
pub struct OcrRegion {
    pub text: String,
    pub confidence: f32,
    pub points: Vec<OcrPoint>,
}

#[derive(Serialize)]
pub struct OcrResult {
    pub width: u32,
    pub height: u32,
    pub regions: Vec<OcrRegion>,
    pub elapsed_ms: u64,
}

pub struct OcrState {
    inner: Arc<OcrStateInner>,
}

pub(crate) struct OcrStateInner {
    engine: Mutex<Option<OAROCR>>,
}

impl OcrState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(OcrStateInner {
                engine: Mutex::new(None),
            }),
        }
    }

    pub(crate) fn shared(&self) -> Arc<OcrStateInner> {
        self.inner.clone()
    }
}

impl Default for OcrState {
    fn default() -> Self {
        Self::new()
    }
}

fn model_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let candidates = [
        resource_dir.join("ocr"),
        resource_dir.join("resources").join("ocr"),
    ];
    for candidate in candidates {
        if candidate.join(DET_MODEL).is_file()
            && candidate.join(REC_MODEL).is_file()
            && candidate.join(DICT_FILE).is_file()
        {
            return Ok(candidate);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let candidate = parent.join("ocr");
            if candidate.join(DET_MODEL).is_file()
                && candidate.join(REC_MODEL).is_file()
                && candidate.join(DICT_FILE).is_file()
            {
                return Ok(candidate);
            }
        }
    }
    Err("未找到内置文字识别模型，请重新安装或执行构建准备脚本".into())
}

fn build_engine(app: &tauri::AppHandle) -> Result<OAROCR, String> {
    let dir = model_dir(app)?;
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8);
    let session = OrtSessionConfig::new()
        .with_execution_providers(vec![OrtExecutionProvider::CPU])
        .with_intra_threads(threads)
        .with_inter_threads(1);
    let detection = TextDetectionConfig {
        score_threshold: 0.3,
        box_threshold: 0.45,
        unclip_ratio: 1.5,
        max_candidates: 1000,
        limit_side_len: Some(1500),
        limit_type: Some(LimitType::Max),
        max_side_len: Some(4000),
    };
    let recognition = TextRecognitionConfig {
        score_threshold: 0.3,
    };
    OAROCRBuilder::new(
        dir.join(DET_MODEL),
        dir.join(REC_MODEL),
        dir.join(DICT_FILE),
    )
    .ort_session(session)
    .text_detection_config(detection)
    .text_recognition_config(recognition)
    .image_batch_size(1)
    .region_batch_size(4)
    .reading_order(ReadingOrder::TextColumns)
    .build()
    .map_err(|e| format!("文字识别模型加载失败：{e}"))
}

#[tauri::command]
pub async fn ocr_recognize(
    app: tauri::AppHandle,
    state: tauri::State<'_, OcrState>,
    path: String,
) -> Result<OcrResult, String> {
    let shared = state.shared();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let image = load_image(&path).map_err(|e| format!("无法读取图片：{e}"))?;
        let (width, height) = image.dimensions();
        if width == 0 || height == 0 {
            return Err("图片尺寸无效".into());
        }

        let mut slot = shared
            .engine
            .lock()
            .map_err(|_| "文字识别引擎忙，请重试")?;
        if slot.is_none() {
            *slot = Some(build_engine(&app)?);
        }
        let output = slot
            .as_ref()
            .ok_or("文字识别引擎不可用")?
            .predict(vec![image])
            .map_err(|e| format!("文字识别失败：{e}"))?
            .into_iter()
            .next()
            .ok_or("文字识别没有返回结果")?;
        let regions = output
            .text_regions
            .into_iter()
            .filter_map(|region| {
                let text = region.text?.trim().to_string();
                if text.is_empty() {
                    return None;
                }
                Some(OcrRegion {
                    text,
                    confidence: region.confidence.unwrap_or(0.0),
                    points: region
                        .bounding_box
                        .points
                        .into_iter()
                        .map(|point| OcrPoint { x: point.x, y: point.y })
                        .collect(),
                })
            })
            .collect();
        Ok(OcrResult {
            width,
            height,
            regions,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| format!("文字识别任务失败：{e}"))?
}
