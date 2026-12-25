//! Overwriting a drawing without risking it: the new content is written beside the file first, and takes its place
//! only once it is complete. A plain `fs::write` empties the file before writing, so a full disk, a pulled network
//! cable or a crash in between leaves neither the old drawing nor the new one.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub fn save_file(path: &str, contents: &[u8]) -> Result<(), String> {
    // Through a link to the real file, so the link stays a link.
    let target = fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    if fs::metadata(&target).map(|m| m.permissions().readonly()).unwrap_or(false) {
        return Err(format!("{path} is read-only"));
    }
    let temp = temp_path(&target);
    match write_new(&temp, contents) {
        Ok(()) => {}
        // A folder that lets files be changed but not created: the plain way is the only way.
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => return fs::write(&target, contents).map_err(|e| e.to_string()),
        Err(e) => {
            let _ = fs::remove_file(&temp);
            return Err(e.to_string());
        }
    }
    if fs::rename(&temp, &target).is_ok() {
        return Ok(());
    }
    // Another program holds the file so that it can be written but not replaced. The complete copy stays until that worked.
    match fs::write(&target, contents) {
        Ok(()) => {
            let _ = fs::remove_file(&temp);
            Ok(())
        }
        Err(e) => Err(format!("{e} (the drawing was kept in {})", temp.display())),
    }
}

/// `part.dxf` -> `part.dxf.<process id>.tmp` in the same folder: a rename across drives would be a copy again.
fn temp_path(target: &Path) -> PathBuf {
    let mut name = target.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.tmp", std::process::id()));
    target.with_file_name(name)
}

fn write_new(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let mut f = fs::File::create(path)?;
    f.write_all(contents)?;
    f.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sketchor-save-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn names(dir: &Path) -> Vec<String> {
        fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect()
    }

    #[test]
    fn replaces_the_content_and_leaves_nothing_beside_it() {
        let dir = folder("replace");
        let file = dir.join("деталь 1.dxf");
        for text in ["a longer first version", "second"] {
            save_file(file.to_str().unwrap(), text.as_bytes()).unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), text);
            assert_eq!(names(&dir), ["деталь 1.dxf"]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_that_is_gone_is_an_error() {
        assert!(save_file(folder("gone").join("missing").join("b.dxf").to_str().unwrap(), b"x").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_save_that_fails_keeps_the_old_drawing() {
        let dir = folder("fail");
        let file = dir.join("a.dxf");
        fs::write(&file, "old").unwrap();
        // A folder in the temporary file's place makes writing the new content fail, as a full disk would.
        fs::create_dir(temp_path(&fs::canonicalize(&file).unwrap())).unwrap();
        assert!(save_file(file.to_str().unwrap(), b"new").is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "old");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_read_only_file_is_refused_untouched() {
        let dir = folder("readonly");
        let file = dir.join("a.dxf");
        fs::write(&file, "old").unwrap();
        let mut p = fs::metadata(&file).unwrap().permissions();
        p.set_readonly(true);
        fs::set_permissions(&file, p.clone()).unwrap();
        assert!(save_file(file.to_str().unwrap(), b"new").is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "old");
        #[allow(clippy::permissions_set_readonly_false)]
        p.set_readonly(false);
        fs::set_permissions(&file, p).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_open_is_still_saved() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = folder("held");
        let file = dir.join("a.dxf");
        fs::write(&file, "old").unwrap();
        // Shared for reading and writing but not for deleting, so it cannot be replaced.
        let held = fs::OpenOptions::new().read(true).share_mode(1 | 2).open(&file).unwrap();
        save_file(file.to_str().unwrap(), b"new").unwrap();
        drop(held);
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        assert_eq!(names(&dir), ["a.dxf"]);
        fs::remove_dir_all(dir).unwrap();
    }
}
