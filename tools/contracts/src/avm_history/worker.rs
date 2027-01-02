//! The operator supplies a separately pinned SDK parser. The bundle supplies data only.
use crate::{
    Problem, Result, digest, host, incomplete, input, invalid,
    project::{self, Files, io},
    wire,
};
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf};

pub(super) struct Parser {
    bytes: Vec<u8>,
    pub runner_sha256: String,
}

impl Parser {
    pub fn load() -> Result<Self> {
        let missing = || {
            Problem(5, "HISTORY_TOOL_MISSING",
            "Set WC_AVM_HISTORY_RUNNER and WC_AVM_HISTORY_RUNNER_SHA256 from the trusted SDK build".into())
        };
        let path = PathBuf::from(env::var_os("WC_AVM_HISTORY_RUNNER").ok_or_else(missing)?);
        if !path.is_absolute() {
            return Err(invalid(
                "Expected an absolute path for WC_AVM_HISTORY_RUNNER",
            ));
        }
        let expected = env::var("WC_AVM_HISTORY_RUNNER_SHA256").map_err(|_| missing())?;
        let bytes = input::read(&path, 128 * 1024 * 1024)?;
        if bytes.is_empty() || digest(&bytes) != expected {
            return Err(Problem(
                5,
                "HISTORY_TOOL_MISMATCH",
                "AVM history runner digest differs".into(),
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if fs::symlink_metadata(&path)
                .map_err(io)?
                .permissions()
                .mode()
                & 0o111
                == 0
            {
                return Err(missing());
            }
        }
        Ok(Self {
            bytes,
            runner_sha256: expected,
        })
    }

    pub fn check(&self, staged: &Files) -> Result<Value> {
        let dir = tempfile::tempdir().map_err(io)?;
        let build = dir.path().join("input");
        let work = dir.path().join("output");
        fs::create_dir(&work).map_err(io)?;
        for (path, data) in staged {
            if !matches!(path.strip_prefix("review/"), Some(name) if !name.is_empty() && !name.contains(['/', '\\']) && name != "." && name != "..")
            {
                return Err(incomplete("Unexpected SDK input path"));
            }
            project::put(&build, path, data)?;
        }

        // Copy the verified bytes. Do not reopen an operator path after checking its digest.
        let runner = dir.path().join("runner");
        fs::write(&runner, &self.bytes).map_err(io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&runner, fs::Permissions::from_mode(0o500)).map_err(io)?;
        }
        let log = tempfile::NamedTempFile::new().map_err(io)?;
        let status = host::isolated(&work, &build, &log, host::Isolation::History)?
            .arg("--ro-bind")
            .arg(runner)
            .args([
                "/runner",
                "--setenv",
                "WC_HISTORY_INPUT",
                "/build",
                "--setenv",
                "WC_REPORT",
                "/work/history.json",
                "/runner",
                "--exact",
                "wc::wc_event_membership",
                "--test-threads=1",
            ])
            .status()
            .map_err(io)?;
        if !status.success() {
            return Err(Problem(
                5,
                "HISTORY_WORKER_FAILED",
                format!("Isolated SDK verification failed ({status})"),
            ));
        }
        if fs::read_dir(&work).map_err(io)?.count() != 1 {
            return Err(incomplete("Expected one SDK report"));
        }
        let report = work.join("history.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let info = fs::symlink_metadata(&report).map_err(io)?;
            if info.nlink() != 1 || info.mode() & 0o111 != 0 {
                return Err(incomplete("Expected a single non-executable SDK report"));
            }
        }
        let history = wire::read(&report)?;
        Ok(history)
    }

    pub fn identity(&self, reader: &Value) -> Result<Value> {
        const SDK_077: &str = "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff";
        const SDK_080: &str = "4149073fea962bf0e6cafe27df8bd1d9df5b5bb2bb8222f9292362e56299df00";
        // Earlier 0.7.7 builds predate the embedded SDK manifest digest.
        let legacy = json!({
            "sourceSha256":"7e278b652bdafd87796f0afaebfb5e58b6292ee073a6bf91f2b71da05cfc6523",
            "builderSha256":"88cbd3fbcd59785d803ce9dd109e20b07157c7445a4a97aea31305268715d89c"
        });
        let mismatch = || {
            Problem(
                5,
                "HISTORY_TOOL_MISMATCH",
                "Rebuild the parser with a supported SDK adapter".into(),
            )
        };
        let checksums = if reader == &legacy {
            SDK_077
        } else {
            if reader["sourceSha256"] != digest(include_bytes!("../../adapters/acki/history.rs"))
                || reader["builderSha256"]
                    != digest(include_bytes!("../../adapters/acki/build-history.sh"))
            {
                return Err(mismatch());
            }
            reader["sdkChecksums"].as_str().ok_or_else(mismatch)?
        };
        let sdk = match checksums {
            SDK_077 => "0.7.7",
            SDK_080 => "0.8.0",
            _ => return Err(mismatch()),
        };
        Ok(json!({
            "sdk":sdk,"sdkChecksums":checksums,"rust":"1.98.0","network":false,
            "sourceSha256":reader["sourceSha256"],"builderSha256":reader["builderSha256"],
            "runnerSha256":self.runner_sha256
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bind_the_reader_to_its_sdk_and_adapter() {
        let parser = Parser {
            bytes: vec![],
            runner_sha256: digest(b"runner"),
        };
        let mut reader = json!({
            "sourceSha256":digest(include_bytes!("../../adapters/acki/history.rs")),
            "builderSha256":digest(include_bytes!("../../adapters/acki/build-history.sh")),
        });
        assert!(parser.identity(&reader).is_err());
        for (version, hash) in [
            (
                "0.8.0",
                "4149073fea962bf0e6cafe27df8bd1d9df5b5bb2bb8222f9292362e56299df00",
            ),
            (
                "0.7.7",
                "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff",
            ),
        ] {
            reader["sdkChecksums"] = json!(hash);
            let id = parser.identity(&reader).unwrap();
            assert_eq!(id["sdk"], version);
            assert_eq!(id["sdkChecksums"], hash);
            for field in ["sdkChecksums", "builderSha256", "sourceSha256"] {
                let mut other = reader.clone();
                other[field] = json!(digest(b"other"));
                assert_eq!(
                    parser.identity(&other).unwrap_err().1,
                    "HISTORY_TOOL_MISMATCH"
                );
            }
        }
    }
}
