use std::io::{ErrorKind, Write};
use tauri::Manager;

#[tauri::command]
pub async fn export_meeting(
    app: tauri::AppHandle,
    name: String,
    content: String,
) -> Result<String, String> {
    let downloads = app.path().download_dir().map_err(|e| e.to_string())?;
    save(&downloads, &name, &content).map_err(|e| e.to_string())
}

fn save(dir: &std::path::Path, name: &str, content: &str) -> std::io::Result<String> {
    let (stem, extension) = name.rsplit_once('.').unwrap_or_default();
    if !matches!(extension, "md" | "txt")
        || stem.is_empty()
        || stem.len() > 220
        || stem
            .chars()
            .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
    {
        return Err(ErrorKind::InvalidInput.into());
    }
    for i in 1..=999 {
        let filename = if i == 1 {
            name.to_owned()
        } else {
            format!("{stem} ({i}).{extension}")
        };
        let path = dir.join(&filename);
        match std::fs::File::create_new(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(content.as_bytes()) {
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saves_unique_notes_inside_downloads() {
        let dir = std::env::temp_dir().join(format!("larity-export-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        for invalid in ["../note.md", "a\\b.md", "a.exe", "a:b.txt"] {
            assert!(save(&dir, invalid, "test").is_err());
        }
        save(&dir, "Brief.md", "original").unwrap();
        assert_eq!(save(&dir, "Brief.md", "new").unwrap(), "Brief (2).md");
        assert_eq!(
            std::fs::read_to_string(dir.join("Brief.md")).unwrap(),
            "original"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
