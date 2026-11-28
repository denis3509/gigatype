use serde::{Deserialize, Serialize};
use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Tuning {
    pub initial_ms: u64,
    pub interval_ms: u64,
    pub pause_ms: u64,
    pub confirmations: usize,
    pub min_confidence: f32,
    pub character_ms: u64,
}

impl Tuning {
    fn from_environment() -> Self {
        Self {
            initial_ms: super::env_u64("GIGATYPE_LIVE_INITIAL_MS", 1200).clamp(300, 5000),
            interval_ms: super::env_u64("GIGATYPE_LIVE_INTERVAL_MS", 500).clamp(250, 5000),
            pause_ms: super::env_u64("GIGATYPE_LIVE_PAUSE_MS", 1800).clamp(300, 5000),
            confirmations: super::env_u64("GIGATYPE_LIVE_CONFIRMATIONS", 2).clamp(1, 4) as usize,
            min_confidence: env::var("GIGATYPE_LIVE_MIN_CONFIDENCE").ok()
                .and_then(|value| value.parse::<f32>().ok()).filter(|value| value.is_finite())
                .unwrap_or(0.55).clamp(0.0, 1.0),
            character_ms: env::var("GIGATYPE_LIVE_CHARACTER_MS").ok()
                .and_then(|value| value.trim().parse::<i64>().ok()).unwrap_or(12).clamp(0, 80) as u64,
        }
    }

    fn validate(self) -> Result<Self, String> {
        if (300..=5000).contains(&self.initial_ms)
            && (250..=5000).contains(&self.interval_ms)
            && (300..=5000).contains(&self.pause_ms)
            && (1..=4).contains(&self.confirmations)
            && (0.0..=1.0).contains(&self.min_confidence)
            && self.character_ms <= 80
        {
            Ok(self)
        } else {
            Err("Dictation setting is outside its supported range".into())
        }
    }
}

pub(super) struct Settings {
    path: PathBuf,
    defaults: Tuning,
    pub current: Tuning,
}

impl Settings {
    pub(super) fn load() -> Self {
        let defaults = Tuning::from_environment();
        let path = env::var_os("XDG_CONFIG_HOME").filter(|path| Path::new(path).is_absolute())
            .map(PathBuf::from).unwrap_or_else(|| super::dirs_home().join(".config"))
            .join("gigatype/live-tuning.json");
        let current = match File::open(&path) {
            Ok(file) => (|| {
                let mut data = Vec::new();
                file.take(1025).read_to_end(&mut data).map_err(|error| error.to_string())?;
                if data.len() > 1024 {
                    return Err("Settings file is too large".into());
                }
                serde_json::from_slice::<Tuning>(&data).map_err(|error| error.to_string())?.validate()
            })().unwrap_or_else(|error| {
                eprintln!("GigaType live: event=tuning_load_error error={error}");
                defaults
            }),
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    eprintln!("GigaType live: event=tuning_load_error error={error}");
                }
                defaults
            }
        };
        Self { path, defaults, current }
    }

    pub(super) fn command(&mut self, command: &str) -> Option<Result<String, String>> {
        if command == "tuning" {
            return Some(Ok(self.snapshot()));
        }
        command.strip_prefix("set-tuning ").map(|payload| {
            let tuning: Option<Tuning> = serde_json::from_str(payload).map_err(|error| error.to_string())?;
            self.save(tuning)?;
            Ok(self.snapshot())
        })
    }

    fn snapshot(&self) -> String {
        serde_json::json!({"current": self.current, "defaults": self.defaults}).to_string()
    }

    fn save(&mut self, value: Option<Tuning>) -> Result<(), String> {
        if let Some(value) = value {
            let value = value.validate()?;
            let dir = self.path.parent().expect("settings path has a parent directory");
            fs::create_dir_all(dir).map_err(|error| error.to_string())?;
            let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|error| error.to_string())?;
            serde_json::to_writer(temp.as_file_mut(), &value).map_err(|error| error.to_string())?;
            temp.write_all(b"\n").map_err(|error| error.to_string())?;
            temp.as_file().sync_all().map_err(|error| error.to_string())?;
            temp.persist(&self.path).map_err(|error| error.to_string())?;
            self.current = value;
        } else {
            match fs::remove_file(&self.path) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                Err(error) => return Err(error.to_string()),
            }
            self.current = self.defaults;
        }
        eprintln!("GigaType live: event=tuning_saved settings={}", self.snapshot());
        Ok(())
    }
}
