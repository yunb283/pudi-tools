//! Markdown 笔记库：只访问所选目录中的普通文件，保存前校验版本，同目录原子替换。
use serde::Serialize;
use std::collections::{HashSet, hash_map::DefaultHasher};
use std::fs::{self, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{
    Mutex,
    atomic::{AtomicU64, Ordering},
};
use std::time::UNIX_EPOCH;
use tauri::Manager;

const MAX_BYTES: u64 = 8 * 1024 * 1024;
static IO_LOCK: Mutex<()> = Mutex::new(());
static TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
pub struct NoteEntry {
    relative: String,
    folder: bool,
    modified: u64,
}

#[derive(Serialize)]
pub struct Library {
    root: String,
    entries: Vec<NoteEntry>,
}

#[derive(Debug, Serialize)]
pub struct Document {
    content: String,
    revision: String,
}

fn canonical_root(root: &str) -> Result<PathBuf, String> {
    let path = fs::canonicalize(root).map_err(|e| format!("无法访问笔记库：{e}"))?;
    if !path.is_dir() {
        return Err("笔记库必须是文件夹".into());
    }
    Ok(path)
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
}

fn relative_path(relative: &str) -> Result<PathBuf, String> {
    // Windows 的盘符、ADS 和设备名不能作为普通笔记路径。
    if relative.is_empty() || relative.contains('\\') {
        return Err("无效的相对路径".into());
    }
    let path = Path::new(relative);
    if !path.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err("笔记路径不能离开当前笔记库".into());
    }
    for part in relative.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "<>:\"|?*".contains(c))
        {
            return Err("文件名包含不支持的字符".into());
        }
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
            || (stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem
                    .chars()
                    .nth(3)
                    .is_some_and(|c| "123456789¹²³".contains(c))
                && stem.chars().count() == 4
        {
            return Err("文件名不能使用 Windows 设备名称".into());
        }
    }
    Ok(path.to_path_buf())
}

fn note_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = root.join(relative_path(relative)?);
    if !is_markdown(&path) {
        return Err("只支持 .md 和 .markdown 笔记".into());
    }
    ensure_inside(root, &path)?;
    Ok(path)
}

fn ensure_inside(root: &Path, path: &Path) -> Result<(), String> {
    // 逐层拒绝符号链接 / junction，防止文件夹链接把读写引到库外。
    let relative = path.strip_prefix(root).map_err(|_| "路径不在笔记库内")?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err("笔记路径不能包含符号链接".into());
                }
                let resolved = fs::canonicalize(&current).map_err(|e| e.to_string())?;
                if !resolved.starts_with(root) {
                    return Err("笔记路径不能离开当前笔记库".into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(e) => return Err(format!("无法访问笔记路径：{e}")),
        }
    }
    Ok(())
}

fn revision(bytes: &[u8]) -> String {
    let mut hash = DefaultHasher::new();
    bytes.hash(&mut hash);
    format!("{:016x}-{}", hash.finish(), bytes.len())
}

fn read_document(path: &Path) -> Result<Document, String> {
    let file = fs::File::open(path).map_err(|e| format!("读取笔记失败：{e}"))?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("笔记不是普通文件".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("笔记超过 8 MB，请使用其他编辑器打开".into());
    }
    let revision = revision(&bytes);
    let content = String::from_utf8(bytes).map_err(|_| "笔记不是 UTF-8 编码，请先转换为 UTF-8")?;
    Ok(Document {
        content: content.trim_start_matches('\u{feff}').to_string(),
        revision,
    })
}

fn image_path(root: &Path, relative: &str, source: &str) -> Result<PathBuf, String> {
    let note = note_path(root, relative)?;
    let mut target = note.parent().ok_or("无效的笔记路径")?.to_path_buf();
    let source = source.replace('\\', "/");
    for part in Path::new(&source).components() {
        match part {
            Component::Normal(name) => {
                relative_path(name.to_str().ok_or("无效的图片名称")?)?;
                target.push(name);
            }
            Component::CurDir => {}
            Component::ParentDir if target != root => {
                target.pop();
            }
            _ => return Err("图片必须位于当前笔记库内".into()),
        }
    }
    ensure_inside(root, &target)?;
    let extension = target
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"].contains(&extension.as_str()) {
        return Err("不支持的图片格式".into());
    }
    let metadata = fs::metadata(&target).map_err(|e| format!("无法读取图片：{e}"))?;
    if !metadata.is_file() || metadata.len() > 32 * 1024 * 1024 {
        return Err("图片不是普通文件或超过 32 MB".into());
    }
    Ok(target)
}

fn display_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(unc) = path.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{unc}")
    } else {
        path.strip_prefix("\\\\?\\").unwrap_or(&path).to_string()
    }
}

fn list_library(root: PathBuf) -> Result<Library, String> {
    let mut entries = Vec::new();
    let mut pending = vec![(root.clone(), 0)];
    let mut visited = HashSet::new();
    while let Some((dir, depth)) = pending.pop() {
        if !visited.insert(fs::canonicalize(&dir).map_err(|e| e.to_string())?) {
            continue;
        }
        for entry in fs::read_dir(&dir).map_err(|e| format!("读取笔记目录失败：{e}"))? {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            if kind.is_symlink() {
                continue;
            }
            let path = entry.path();
            if !kind.is_dir() && !(kind.is_file() && is_markdown(&path)) {
                continue;
            }
            if ensure_inside(&root, &path).is_err() {
                continue;
            }
            let Some(relative) = path.strip_prefix(&root).ok().and_then(|p| p.to_str()) else {
                continue;
            };
            let relative = relative.replace('\\', "/");
            if relative
                .split('/')
                .next()
                .is_some_and(|name| name.eq_ignore_ascii_case("attachments"))
            {
                continue;
            }
            if relative_path(&relative).is_err() {
                continue;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            entries.push(NoteEntry {
                relative,
                folder: kind.is_dir(),
                modified,
            });
            if entries.len() > 10000 {
                return Err("笔记库超过 10000 个文件或目录，请选择更具体的文件夹".into());
            }
            if kind.is_dir() {
                if depth >= 32 {
                    return Err("笔记目录层级超过 32 层，请选择更具体的文件夹".into());
                }
                pending.push((path, depth + 1));
            }
        }
    }
    entries.sort_by(|a, b| a.relative.cmp(&b.relative));
    // Windows canonicalize 返回 \\?\ 前缀，界面和资源管理器使用普通绝对路径。
    Ok(Library {
        root: display_path(&root),
        entries,
    })
}

fn write_document(
    root: &Path,
    relative: &str,
    content: &str,
    expected: Option<&str>,
) -> Result<Document, String> {
    if content.len() as u64 > MAX_BYTES {
        return Err("笔记不能超过 8 MB".into());
    }
    let target = note_path(root, relative)?;
    if let Some(expected) = expected {
        let existing = read_document(&target)
            .map_err(|e| format!("CONFLICT: 笔记已被移动、删除或无法读取。{e}"))?;
        if existing.revision != expected {
            return Err(
                "CONFLICT: 文件已被其他程序修改。请重新载入，或将当前内容另存为新笔记。".into(),
            );
        }
    } else if target.exists() {
        return Err("同名笔记已存在，请更换名称".into());
    }
    let parent = target.parent().ok_or("无效的笔记路径")?;
    if !parent.is_dir() {
        return Err("目标文件夹不存在，请先刷新目录".into());
    }
    let temp = parent.join(format!(
        ".pudi-note-{}-{}.tmp",
        std::process::id(),
        TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| format!("创建保存文件失败：{e}"))?;
        file.write_all(content.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| format!("保存笔记失败：{e}"))?;
        drop(file);
        // 临时文件全部写完后再校验一次，编辑期间的外部变更不能被覆盖。
        if let Some(expected) = expected {
            if read_document(&target)?.revision != expected {
                return Err("CONFLICT: 文件在保存时发生变更，请另存为新笔记。".into());
            }
        }
        replace_file(&temp, &target, expected.is_some())?;
        Ok(Document {
            content: content.to_string(),
            revision: revision(content.as_bytes()),
        })
    })();
    let _ = fs::remove_file(&temp);
    result
}

fn checked_document(root: &Path, relative: &str, expected: &str) -> Result<PathBuf, String> {
    let path = note_path(root, relative)?;
    if read_document(&path)?.revision != expected {
        return Err("CONFLICT: 文件已被其他程序修改，请刷新后重试。".into());
    }
    Ok(path)
}

fn move_document(
    root: &Path,
    relative: &str,
    destination: &str,
    expected: &str,
) -> Result<Document, String> {
    let source = checked_document(root, relative, expected)?;
    let target = note_path(root, destination)?;
    if source == target {
        return read_document(&source);
    }
    // Windows 大小写重命名同一路径允许，其余同名文件一律不覆盖。
    let same_file =
        target.exists() && fs::canonicalize(&source).ok() == fs::canonicalize(&target).ok();
    if target.exists() && !same_file {
        return Err("目标文件夹已有同名笔记".into());
    }
    if !target.parent().is_some_and(Path::is_dir) {
        return Err("目标文件夹不存在".into());
    }
    let content = read_document(&source)?;
    // 移动目录后，把相对图片链接换为相同资源的新相对路径；资源本身留在库内。
    let content = rebase_images(&content.content, relative, destination);
    if content != read_document(&source)?.content {
        let created = write_document(root, destination, &content, None)?;
        if let Err(error) = checked_document(root, relative, expected) {
            let _ = fs::remove_file(&target);
            return Err(error);
        }
        if let Err(error) = fs::remove_file(&source) {
            let _ = fs::remove_file(&target);
            return Err(format!("移动笔记失败：{error}"));
        }
        return Ok(created);
    }
    checked_document(root, relative, expected)?;
    replace_file(&source, &target, false)?;
    #[cfg(not(windows))]
    fs::remove_file(&source).map_err(|e| e.to_string())?;
    read_document(&target)
}

// 插入的图片使用 HTML img，普通 Markdown 图片也由同一个扫描器处理。
fn rebase_images(content: &str, from: &str, to: &str) -> String {
    let old: Vec<&str> = from.split('/').collect();
    let new: Vec<&str> = to.split('/').collect();
    let old = &old[..old.len() - 1];
    let new = &new[..new.len() - 1];
    if old == new {
        return content.into();
    }
    let convert = |url: &str| -> String {
        if url.is_empty()
            || url.starts_with(['/', '#'])
            || url.contains(':')
            || url.contains(char::is_whitespace)
        {
            return url.into();
        }
        let mut path = old.to_vec();
        for part in url.split('/') {
            match part {
                ".." => {
                    if path.pop().is_none() {
                        return url.into();
                    }
                }
                "." | "" => {}
                part => path.push(part),
            }
        }
        let common = path.iter().zip(new).take_while(|(a, b)| a == b).count();
        [vec![".."; new.len() - common], path[common..].to_vec()]
            .concat()
            .join("/")
    };
    let mut result = String::new();
    let mut fence: Option<(char, usize)> = None;
    for line in content.split_inclusive('\n') {
        let trim = line.trim_start();
        let ch = trim.chars().next().unwrap_or(' ');
        let count = trim.chars().take_while(|c| *c == ch).count();
        if (ch == '`' || ch == '~') && count >= 3 {
            if let Some((kind, length)) = fence {
                if ch == kind && count >= length {
                    fence = None;
                }
            } else {
                fence = Some((ch, count));
            }
            result.push_str(line);
            continue;
        }
        if fence.is_some() || line.starts_with("    ") || line.starts_with('\t') {
            result.push_str(line);
            continue;
        }
        let mut cursor = 0;
        while cursor < line.len() {
            let remaining = &line[cursor..];
            if remaining.starts_with('\\') {
                result.push('\\');
                cursor += 1;
                if let Some(ch) = line[cursor..].chars().next() {
                    result.push(ch);
                    cursor += ch.len_utf8();
                }
                continue;
            }
            if remaining.starts_with('`') {
                let length = remaining.chars().take_while(|c| *c == '`').count();
                let marker = "`".repeat(length);
                if let Some(end) = remaining[length..].find(&marker) {
                    let end = length + end + length;
                    result.push_str(&remaining[..end]);
                    cursor += end;
                    continue;
                }
            }
            if remaining.starts_with("![") {
                if let Some(start) = remaining.find("](") {
                    let start = start + 2;
                    if let Some(length) = remaining[start..].find(')') {
                        let url = &remaining[start..start + length];
                        result.push_str(&remaining[..start]);
                        result.push_str(&convert(url));
                        result.push(')');
                        cursor += start + length + 1;
                        continue;
                    }
                }
            }
            if remaining.starts_with("<img") {
                if let Some(end) = remaining.find('>') {
                    let tag = &remaining[..=end];
                    let attr = tag
                        .find("src=\"")
                        .map(|n| (n + 5, '"'))
                        .or_else(|| tag.find("src='").map(|n| (n + 5, '\'')));
                    if let Some((start, quote)) = attr {
                        if let Some(length) = tag[start..].find(quote) {
                            result.push_str(&tag[..start]);
                            result.push_str(&convert(&tag[start..start + length]));
                            result.push_str(&tag[start + length..]);
                            cursor += end + 1;
                            continue;
                        }
                    }
                }
            }
            let ch = remaining.chars().next().unwrap();
            result.push(ch);
            cursor += ch.len_utf8();
        }
    }
    result
}

#[cfg(windows)]
fn recycle_file(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, SHFILEOPSTRUCTW,
        SHFileOperationW,
    };
    let path = display_path(path);
    let wide: Vec<u16> = std::ffi::OsStr::new(&path)
        .encode_wide()
        .chain([0, 0])
        .collect();
    let mut operation: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
    operation.wFunc = FO_DELETE;
    operation.pFrom = wide.as_ptr();
    operation.fFlags = (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16;
    let result = unsafe { SHFileOperationW(&mut operation) };
    if result != 0 || operation.fAnyOperationsAborted != 0 {
        return Err(format!("移入回收站失败（{result}），文件保持原样"));
    }
    Ok(())
}

#[cfg(not(windows))]
fn recycle_file(_path: &Path) -> Result<(), String> {
    Err("当前系统不支持回收站删除".into())
}

#[tauri::command]
pub async fn notes_move(
    root: String,
    relative: String,
    destination: String,
    expected: String,
) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        move_document(&canonical_root(&root)?, &relative, &destination, &expected)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notes_delete(root: String, relative: String, expected: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        recycle_file(&checked_document(
            &canonical_root(&root)?,
            &relative,
            &expected,
        )?)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn add_image(root: &Path, relative: &str, bytes: &[u8]) -> Result<String, String> {
    note_path(root, relative)?;
    if bytes.is_empty() || bytes.len() > 32 * 1024 * 1024 {
        return Err("图片不能为空或超过 32 MB".into());
    }
    let ext = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "jpg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "gif"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if bytes.starts_with(b"BM") {
        "bmp"
    } else {
        return Err("仅支持 PNG、JPEG、GIF、WebP、BMP 图片".into());
    };
    // 附件集中放在笔记库，删除笔记不连带删除可能被其他笔记引用的图片。
    let folder = root.join("attachments");
    ensure_inside(root, &folder)?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let name = format!(
        "image-{}-{}.{}",
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_millis(),
        TEMP_ID.fetch_add(1, Ordering::Relaxed),
        ext
    );
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(folder.join(&name))
        .map_err(|e| e.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    Ok(format!(
        "{}attachments/{name}",
        "../".repeat(relative.split('/').count() - 1)
    ))
}

#[tauri::command]
pub async fn notes_add_image(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    // 与现有文件导出共用载荷读取，兼容 WebView2 的原始 IPC / JSON 回退通道。
    let payload = crate::file_write_payload(&request)?;
    if payload.len() < 4 {
        return Err("无效的图片载荷".into());
    }
    let size = u32::from_le_bytes(payload[..4].try_into().unwrap()) as usize;
    if size > payload.len() - 4 {
        return Err("无效的图片头长度".into());
    }
    #[derive(serde::Deserialize)]
    struct Header {
        root: String,
        relative: String,
    }
    let header: Header =
        serde_json::from_slice(&payload[4..4 + size]).map_err(|e| e.to_string())?;
    let bytes = payload[4 + size..].to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        add_image(&canonical_root(&header.root)?, &header.relative, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn replace_file(source: &Path, target: &Path, replace: bool) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let target: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let flags = MOVEFILE_WRITE_THROUGH
        | if replace {
            MOVEFILE_REPLACE_EXISTING
        } else {
            0
        };
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), flags) } == 0 {
        return Err(format!("保存笔记失败：{}", std::io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_file(source: &Path, target: &Path, replace: bool) -> Result<(), String> {
    if replace {
        fs::rename(source, target)
    } else {
        fs::hard_link(source, target)
    }
    .map_err(|e| format!("保存笔记失败：{e}"))
}

#[tauri::command]
pub async fn notes_library(app: tauri::AppHandle, root: Option<String>) -> Result<Library, String> {
    let root = match root {
        Some(root) => PathBuf::from(root),
        None => {
            let root = app
                .path()
                .document_dir()
                .or_else(|_| app.path().app_data_dir())
                .map_err(|e| e.to_string())?
                .join("布丁笔记");
            fs::create_dir_all(&root).map_err(|e| format!("创建笔记库失败：{e}"))?;
            root
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        list_library(canonical_root(&root.to_string_lossy())?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notes_read(root: String, relative: String) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        let root = canonical_root(&root)?;
        read_document(&note_path(&root, &relative)?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notes_image(root: String, relative: String, source: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = canonical_root(&root)?;
        image_path(&root, &relative, &source).map(|path| display_path(&path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notes_save(
    root: String,
    relative: String,
    content: String,
    expected: Option<String>,
) -> Result<Document, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        write_document(
            &canonical_root(&root)?,
            &relative,
            &content,
            expected.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notes_create_folder(root: String, relative: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        let root = canonical_root(&root)?;
        let path = root.join(relative_path(&relative)?);
        ensure_inside(&root, &path)?;
        fs::create_dir(&path).map_err(|e| format!("创建文件夹失败：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn checked_folder(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = root.join(relative_path(relative)?);
    ensure_inside(root, &path)?;
    if !path.is_dir() {
        return Err("文件夹不存在".into());
    }
    Ok(path)
}

fn rename_folder(root: &Path, relative: &str, name: &str) -> Result<(), String> {
    let source = checked_folder(root, relative)?;
    let name = relative_path(name)?;
    if name.components().count() != 1 {
        return Err("请输入文件夹名称，不能包含路径".into());
    }
    let target = source.parent().ok_or("无效的文件夹路径")?.join(name);
    ensure_inside(root, &target)?;
    if source == target {
        return Ok(());
    }
    if target.exists() {
        return Err("同名文件或文件夹已存在".into());
    }
    fs::rename(source, target).map_err(|e| format!("重命名文件夹失败：{e}"))
}

#[tauri::command]
pub async fn notes_rename_folder(
    root: String,
    relative: String,
    name: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        rename_folder(&canonical_root(&root)?, &relative, &name)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notes_delete_folder(root: String, relative: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = IO_LOCK.lock().map_err(|e| e.to_string())?;
        recycle_file(&checked_folder(&canonical_root(&root)?, &relative)?)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn renames_folder_tree_without_overwriting_and_rejects_invalid_paths() {
        let dir = TestDir::new();
        fs::create_dir_all(dir.0.join("工作/子目录")).unwrap();
        fs::write(dir.0.join("工作/子目录/笔记.md"), "![图](../image.png)").unwrap();
        fs::write(dir.0.join("工作/image.png"), b"test image").unwrap();
        fs::create_dir(dir.0.join("已有目录")).unwrap();
        assert!(rename_folder(&dir.0, "工作", "已有目录").is_err());
        for name in ["../outside", "a/b", "NUL", "", "trailing."] {
            assert!(rename_folder(&dir.0, "工作", name).is_err());
        }
        for path in ["", "../outside", "工作/子目录/笔记.md"] {
            assert!(checked_folder(&dir.0, path).is_err());
        }
        rename_folder(&dir.0, "工作", "项目").unwrap();
        assert!(!dir.0.join("工作").exists());
        assert_eq!(
            fs::read_to_string(dir.0.join("项目/子目录/笔记.md")).unwrap(),
            "![图](../image.png)"
        );
        assert_eq!(
            fs::read(dir.0.join("项目/image.png")).unwrap(),
            b"test image"
        );
    }

    #[test]
    fn attachments_remain_accessible_but_are_hidden_from_the_library() {
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("attachments")).unwrap();
        fs::write(dir.0.join("attachments/a.png"), b"image").unwrap();
        fs::write(dir.0.join("note.md"), "![图](attachments/a.png)").unwrap();
        let entries = list_library(dir.0.clone()).unwrap().entries;
        assert_eq!(entries.len(), 1);
        assert!(image_path(&dir.0, "note.md", "attachments/a.png").is_ok());
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Windows Shell integration: recycles a generated temporary folder and its content"]
    fn recycle_generated_folder_integration() {
        let dir = TestDir::new();
        fs::create_dir_all(dir.0.join("to-recycle/sub")).unwrap();
        fs::write(dir.0.join("to-recycle/sub/test.md"), "test note").unwrap();
        let path = checked_folder(&dir.0, "to-recycle").unwrap();
        recycle_file(&path).unwrap();
        assert!(!dir.0.join("to-recycle").exists());
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "Windows Shell integration: moves one generated temporary note to the Recycle Bin"]
    fn recycle_generated_note_integration() {
        let dir = TestDir::new();
        let doc = write_document(
            &dir.0,
            "pudi-tools-delete-check.md",
            "Temporary deletion integration check",
            None,
        )
        .unwrap();
        let path = checked_document(&dir.0, "pudi-tools-delete-check.md", &doc.revision).unwrap();
        recycle_file(&path).unwrap();
        assert!(!path.exists());
    }
    #[test]
    fn moves_notes_without_overwriting_and_keeps_images_and_code() {
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("旧目录")).unwrap();
        fs::create_dir(dir.0.join("新目录")).unwrap();
        let content = "# 标题\n\n![图](picture.png)\n<img src=\"../attachments/a.png\" width=\"320\" />\n`![代码](example.png)`\n```md\n![示例](example.png)\n```\n";
        let first = write_document(&dir.0, "旧目录/笔记.md", content, None).unwrap();
        let moved =
            move_document(&dir.0, "旧目录/笔记.md", "新目录/笔记.md", &first.revision).unwrap();
        assert!(moved.content.contains("![图](../旧目录/picture.png)"));
        assert!(moved.content.contains("src=\"../attachments/a.png\""));
        assert!(moved.content.contains("`![代码](example.png)`"));
        assert!(moved.content.contains("```md\n![示例](example.png)\n```"));
        assert!(!dir.0.join("旧目录/笔记.md").exists());
        write_document(&dir.0, "旧目录/笔记.md", "existing", None).unwrap();
        assert!(
            move_document(&dir.0, "新目录/笔记.md", "旧目录/笔记.md", &moved.revision).is_err()
        );
        assert_eq!(
            fs::read_to_string(dir.0.join("旧目录/笔记.md")).unwrap(),
            "existing"
        );
        assert!(move_document(&dir.0, "新目录/笔记.md", "../escape.md", &moved.revision).is_err());
        assert!(checked_document(&dir.0, "新目录/笔记.md", "stale").is_err());
    }

    #[test]
    fn images_are_saved_separately_and_external_changes_are_detectable() {
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("工作")).unwrap();
        let first = write_document(&dir.0, "工作/笔记.md", "before", None).unwrap();
        let source =
            add_image(&dir.0, "工作/笔记.md", include_bytes!("../icons/32x32.png")).unwrap();
        assert!(source.starts_with("../attachments/"));
        assert!(
            image_path(&dir.0, "工作/笔记.md", &source)
                .unwrap()
                .is_file()
        );
        assert!(add_image(&dir.0, "工作/笔记.md", b"not an image").is_err());
        fs::write(dir.0.join("工作/笔记.md"), "external edit").unwrap();
        assert_ne!(
            read_document(&dir.0.join("工作/笔记.md")).unwrap().revision,
            first.revision
        );
        fs::remove_file(dir.0.join("工作/笔记.md")).unwrap();
        assert!(
            !list_library(dir.0.clone())
                .unwrap()
                .entries
                .iter()
                .any(|e| e.relative == "工作/笔记.md")
        );
    }
    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "pudi-notes-test-{}-{}",
                std::process::id(),
                TEMP_ID.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(fs::canonicalize(path).unwrap())
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn saves_unicode_and_empty_files_without_clobbering() {
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("工作笔记")).unwrap();
        let first =
            write_document(&dir.0, "工作笔记/流程.md", "# 中文\n\n- [ ] task\n", None).unwrap();
        assert!(write_document(&dir.0, "工作笔记/流程.md", "wrong", None).is_err());
        let saved = write_document(&dir.0, "工作笔记/流程.md", "", Some(&first.revision)).unwrap();
        assert_eq!(saved.content, "");
        assert_eq!(
            read_document(&dir.0.join("工作笔记/流程.md"))
                .unwrap()
                .revision,
            saved.revision
        );
        assert_eq!(fs::read_dir(dir.0.join("工作笔记")).unwrap().count(), 1);
    }

    #[test]
    fn refuses_external_changes_and_deleted_files() {
        let dir = TestDir::new();
        let first = write_document(&dir.0, "note.md", "first", None).unwrap();
        fs::write(dir.0.join("note.md"), "changed outside").unwrap();
        assert!(
            write_document(&dir.0, "note.md", "overwrite", Some(&first.revision))
                .unwrap_err()
                .starts_with("CONFLICT:")
        );
        assert_eq!(
            fs::read_to_string(dir.0.join("note.md")).unwrap(),
            "changed outside"
        );
        fs::remove_file(dir.0.join("note.md")).unwrap();
        assert!(write_document(&dir.0, "note.md", "overwrite", Some(&first.revision)).is_err());
    }

    #[test]
    fn rejects_traversal_devices_and_non_markdown() {
        let dir = TestDir::new();
        for path in [
            "../outside.md",
            "a/../../outside.md",
            "C:/outside.md",
            "/outside.md",
            "a\\note.md",
            "NUL.md",
            "COM1.md",
            "a.md:stream",
            "note.txt",
            "a/./b.md",
            "trailing ./b.md",
        ] {
            assert!(note_path(&dir.0, path).is_err(), "{path}");
        }
    }

    #[test]
    fn lists_folders_and_markdown_only_and_preserves_bom_revision() {
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("empty")).unwrap();
        fs::write(dir.0.join("a.MD"), "\u{feff}# BOM").unwrap();
        fs::write(dir.0.join("other.txt"), "ignored").unwrap();
        let entries = list_library(dir.0.clone()).unwrap().entries;
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().any(|e| e.folder && e.relative == "empty"));
        let doc = read_document(&dir.0.join("a.MD")).unwrap();
        assert_eq!(doc.content, "# BOM");
        write_document(&dir.0, "a.MD", "# saved", Some(&doc.revision)).unwrap();
    }

    #[test]
    fn resolves_local_images_inside_library_only() {
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("notes")).unwrap();
        fs::create_dir(dir.0.join("images")).unwrap();
        fs::write(dir.0.join("images/图片.png"), [1, 2, 3]).unwrap();
        assert_eq!(
            image_path(&dir.0, "notes/a.md", "../images/图片.png").unwrap(),
            dir.0.join("images/图片.png")
        );
        for source in [
            "../../outside.png",
            "C:/outside.png",
            "/outside.png",
            "https://example.com/a.png",
            "../images/file.svg",
        ] {
            assert!(
                image_path(&dir.0, "notes/a.md", source).is_err(),
                "{source}"
            );
        }
    }
}
