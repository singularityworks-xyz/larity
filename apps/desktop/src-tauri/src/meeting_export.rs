use std::io::{ErrorKind, Write};
use tauri::Manager;

#[derive(serde::Deserialize)]
#[serde(untagged)]
pub enum ExportContent {
    Text(String),
    Pdf(Vec<u8>),
}

#[tauri::command]
pub async fn export_meeting(
    app: tauri::AppHandle,
    name: String,
    content: ExportContent,
) -> Result<String, String> {
    let downloads = app.path().download_dir().map_err(|e| e.to_string())?;
    let bytes = match &content {
        ExportContent::Text(text) if !name.ends_with(".pdf") => text.as_bytes(),
        ExportContent::Pdf(bytes) if name.ends_with(".pdf") && bytes.starts_with(b"%PDF-") => bytes,
        _ => return Err("Invalid export format".into()),
    };
    save(&downloads, &name, bytes).map_err(|e| e.to_string())
}

fn validate_name(name: &str) -> std::io::Result<(&str, &str)> {
    let (stem, extension) = name.rsplit_once('.').unwrap_or_default();
    if !matches!(extension, "md" | "txt" | "pdf")
        || stem.is_empty()
        || stem.len() > 220
        || stem
            .chars()
            .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
    {
        return Err(ErrorKind::InvalidInput.into());
    }
    Ok((stem, extension))
}

fn save(dir: &std::path::Path, name: &str, content: &[u8]) -> std::io::Result<String> {
    let (stem, extension) = validate_name(name)?;
    for i in 1..=999 {
        let filename = if i == 1 {
            name.to_owned()
        } else {
            format!("{stem} ({i}).{extension}")
        };
        let path = dir.join(&filename);
        match std::fs::File::create_new(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(content) {
                    drop(file);
                    let _ = std::fs::remove_file(path);
                    return Err(e);
                }
                return Ok(filename);
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

#[derive(Default)]
pub struct TranscriptExports(std::sync::Mutex<Option<(String, PendingTranscript)>>);

impl TranscriptExports {
    pub fn cancel_all(&self) {
        if let Ok(mut pending) = self.0.lock() {
            pending.take();
        }
    }
}

struct PendingTranscript {
    file: tempfile::NamedTempFile,
    name: String,
}

impl PendingTranscript {
    fn begin(dir: &std::path::Path, name: String) -> std::io::Result<Self> {
        let (_, extension) = validate_name(&name)?;
        if matches!(extension, "md" | "txt") {
            let file = tempfile::Builder::new()
                .prefix(".larity-export-")
                .tempfile_in(dir)?;
            Ok(Self { file, name })
        } else {
            Err(ErrorKind::InvalidInput.into())
        }
    }

    fn finish(mut self) -> std::io::Result<String> {
        self.file.flush()?;
        let dir = self
            .file
            .path()
            .parent()
            .ok_or(ErrorKind::InvalidInput)?
            .to_path_buf();
        let (stem, extension) = validate_name(&self.name)?;
        for i in 1..=999 {
            let name = if i == 1 {
                self.name.clone()
            } else {
                format!("{stem} ({i}).{extension}")
            };
            match self.file.persist_noclobber(dir.join(&name)) {
                Ok(_) => return Ok(name),
                Err(error) if error.error.kind() == ErrorKind::AlreadyExists => {
                    self.file = error.file
                }
                Err(error) => return Err(error.error),
            }
        }
        Err(ErrorKind::AlreadyExists.into())
    }
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TranscriptExportAction {
    Begin { name: String },
    Append { text: String },
    Finish,
    Cancel,
}

#[tauri::command]
pub async fn write_transcript_export(
    app: tauri::AppHandle,
    state: tauri::State<'_, TranscriptExports>,
    id: String,
    action: TranscriptExportAction,
) -> Result<Option<String>, String> {
    let mut pending = state.0.lock().map_err(|e| e.to_string())?;
    if let TranscriptExportAction::Begin { name } = action {
        let dir = app.path().download_dir().map_err(|e| e.to_string())?;
        let export = PendingTranscript::begin(&dir, name).map_err(|e| e.to_string())?;
        *pending = Some((id, export));
        return Ok(None);
    }
    let Some((_, export)) = pending.as_mut().filter(|(key, _)| key == &id) else {
        return if matches!(action, TranscriptExportAction::Cancel) {
            Ok(None)
        } else {
            Err("Export is no longer open".into())
        };
    };
    match action {
        TranscriptExportAction::Append { text } => {
            if let Err(e) = export.file.write_all(text.as_bytes()) {
                pending.take();
                return Err(e.to_string());
            }
            Ok(None)
        }
        TranscriptExportAction::Finish => {
            let (_, export) = pending.take().ok_or("Export is no longer open")?;
            export.finish().map(Some).map_err(|e| e.to_string())
        }
        TranscriptExportAction::Cancel => {
            pending.take();
            Ok(None)
        }
        TranscriptExportAction::Begin { .. } => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transcript_is_published_only_after_finish() {
        let dir = tempfile::tempdir().unwrap();
        let mut export = PendingTranscript::begin(dir.path(), "Meeting.md".into()).unwrap();
        export.file.write_all("héllo\n".as_bytes()).unwrap();
        export.file.write_all(b"Yes").unwrap();
        assert!(!dir.path().join("Meeting.md").exists());
        std::fs::write(dir.path().join("Meeting.md"), b"previous").unwrap();
        let filename = export.finish().unwrap();
        assert_eq!(filename, "Meeting (2).md");
        assert_eq!(
            std::fs::read_to_string(dir.path().join(filename)).unwrap(),
            "héllo\nYes"
        );
        assert_eq!(
            std::fs::read(dir.path().join("Meeting.md")).unwrap(),
            b"previous"
        );

        let pending = PendingTranscript::begin(dir.path(), "Canceled.txt".into()).unwrap();
        let temp_path = pending.file.path().to_path_buf();
        drop(pending);
        assert!(!temp_path.exists());
        assert!(!dir.path().join("Canceled.txt").exists());
    }

    #[test]
    fn saves_unique_notes_inside_downloads() {
        let dir = std::env::temp_dir().join(format!("larity-export-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        for invalid in ["../note.md", "a\\b.md", "a.exe", "a:b.txt"] {
            assert!(save(&dir, invalid, b"test").is_err());
        }
        save(&dir, "Brief.md", b"original").unwrap();
        assert_eq!(save(&dir, "Brief.md", b"new").unwrap(), "Brief (2).md");
        assert_eq!(
            std::fs::read_to_string(dir.join("Brief.md")).unwrap(),
            "original"
        );
        let pdf = b"%PDF-1.7\n\xFF";
        assert_eq!(save(&dir, "Brief.pdf", pdf).unwrap(), "Brief.pdf");
        assert_eq!(std::fs::read(dir.join("Brief.pdf")).unwrap(), pdf);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
