use std::process::Command;
use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;

pub const REPO_URL: &str = "https://github.com/NyaNyaMan/vox-caeli";
const REPO_API_LATEST_URL: &str =
    "https://api.github.com/repos/NyaNyaMan/vox-caeli/releases/latest";
const CHECK_TIMEOUT: Duration = Duration::from_secs(6);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub release_url: String,
    /// "up-to-date" | "update-available" | "no-release" | "error"
    pub status: String,
}

pub fn current_app_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

pub fn normalize_version_label(raw: &str) -> String {
    raw.trim()
        .strip_prefix('v')
        .or_else(|| raw.trim().strip_prefix('V'))
        .unwrap_or(raw.trim())
        .to_string()
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim();
    let no_prefix = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let core = no_prefix
        .split(['-', '+'])
        .next()
        .unwrap_or(no_prefix)
        .trim();
    if core.is_empty() {
        return None;
    }
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = match parts.next() {
        Some(p) => p.parse::<u64>().ok()?,
        None => 0,
    };
    let patch = match parts.next() {
        Some(p) => p.parse::<u64>().ok()?,
        None => 0,
    };
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

pub fn extract_tag_from_location(location: &str) -> Option<String> {
    let marker = "/releases/tag/";
    let idx = location.find(marker)?;
    let tail = &location[idx + marker.len()..];
    let tag = tail.split(['/', '?', '#']).next()?.trim();
    if tag.is_empty() {
        None
    } else {
        Some(tag.to_string())
    }
}

pub fn is_no_release_location(location: &str) -> bool {
    if location.contains("/releases/tag/") {
        return false;
    }
    let base = location.split(['?', '#']).next().unwrap_or(location);
    let trimmed = base.trim_end_matches('/');
    trimmed.ends_with("/releases")
}

pub fn is_allowed_repo_url(url: &str) -> bool {
    let clean = url.trim();
    let prefix = format!("{REPO_URL}/");
    if clean != REPO_URL && !clean.starts_with(&prefix) {
        return false;
    }
    !clean.chars().any(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c, '"' | '\'' | '&' | '|' | ';' | '<' | '>' | '%' | '^' | '`')
    })
}

fn build_result_from_tag(current_version: String, tag: &str) -> UpdateCheckResult {
    let latest_clean = normalize_version_label(tag);
    let has_update = is_newer_version(&current_version, &latest_clean);
    let status = if has_update {
        "update-available"
    } else {
        "up-to-date"
    };
    UpdateCheckResult {
        current_version,
        latest_version: Some(latest_clean),
        has_update,
        release_url: format!("{REPO_URL}/releases/tag/{tag}"),
        status: status.to_string(),
    }
}

fn error_result(current_version: String) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version,
        latest_version: None,
        has_update: false,
        release_url: format!("{REPO_URL}/releases/latest"),
        status: "error".to_string(),
    }
}

fn no_release_result(current_version: String) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version,
        latest_version: None,
        has_update: false,
        release_url: format!("{REPO_URL}/releases"),
        status: "no-release".to_string(),
    }
}

async fn request_latest_location(client: &reqwest::Client, url: &str) -> Option<String> {
    if let Ok(resp) = client.head(url).send().await {
        if let Some(loc) = resp.headers().get(reqwest::header::LOCATION) {
            if let Ok(s) = loc.to_str() {
                if !s.trim().is_empty() {
                    return Some(s.trim().to_string());
                }
            }
        }
    }
    if let Ok(resp) = client.get(url).send().await {
        if let Some(loc) = resp.headers().get(reqwest::header::LOCATION) {
            if let Ok(s) = loc.to_str() {
                if !s.trim().is_empty() {
                    return Some(s.trim().to_string());
                }
            }
        }
    }
    None
}

async fn fallback_api_latest_tag(client: &reqwest::Client) -> Result<Option<String>, ()> {
    let resp = client
        .get(REPO_API_LATEST_URL)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| ())?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(());
    }
    let body: serde_json::Value = resp.json().await.map_err(|_| ())?;
    let tag = body
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Ok(tag)
}

pub async fn check_for_updates(app: &AppHandle) -> UpdateCheckResult {
    let current_version = current_app_version(app);
    let Ok(client) = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(CHECK_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(format!("VOX-CAELI/{current_version}"))
        .build()
    else {
        return error_result(current_version);
    };

    let latest_endpoint = format!("{REPO_URL}/releases/latest");
    if let Some(location) = request_latest_location(&client, &latest_endpoint).await {
        if let Some(tag) = extract_tag_from_location(&location) {
            return build_result_from_tag(current_version, &tag);
        }
        if is_no_release_location(&location) {
            return no_release_result(current_version);
        }
    }

    match fallback_api_latest_tag(&client).await {
        Ok(Some(tag)) => build_result_from_tag(current_version, &tag),
        Ok(None) => no_release_result(current_version),
        Err(()) => error_result(current_version),
    }
}

pub fn open_release_url(url: &str) -> Result<(), String> {
    let clean = url.trim();
    if !is_allowed_repo_url(clean) {
        return Err("Refused to open URL outside the official repository.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", clean])
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(clean)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_numeric_ordering() {
        assert!(is_newer_version("1.2.0", "1.10.0"));
        assert!(!is_newer_version("1.10.0", "1.2.0"));
        assert!(!is_newer_version("1.0.0", "v1.0.0"));
        assert!(is_newer_version("1.0.0", "v1.0.1-rc.1"));
        assert!(!is_newer_version("1.0.0", "v0.9.9"));
        assert_eq!(parse_semver("V2.3"), Some((2, 3, 0)));
        assert_eq!(parse_semver("invalid"), None);
    }

    #[test]
    fn location_parsing() {
        assert_eq!(
            extract_tag_from_location("https://github.com/NyaNyaMan/vox-caeli/releases/tag/v1.0.1"),
            Some("v1.0.1".to_string())
        );
        assert_eq!(
            extract_tag_from_location(
                "https://github.com/NyaNyaMan/vox-caeli/releases/tag/v1.2.3?foo=bar"
            ),
            Some("v1.2.3".to_string())
        );
        assert_eq!(
            extract_tag_from_location("https://github.com/NyaNyaMan/vox-caeli/releases"),
            None
        );
        assert!(is_no_release_location(
            "https://github.com/NyaNyaMan/vox-caeli/releases"
        ));
        assert!(is_no_release_location(
            "https://github.com/NyaNyaMan/vox-caeli/releases/"
        ));
        assert!(!is_no_release_location(
            "https://github.com/NyaNyaMan/vox-caeli/releases/tag/v1.0.0"
        ));
    }

    #[test]
    fn whitelist_validation() {
        assert!(is_allowed_repo_url(
            "https://github.com/NyaNyaMan/vox-caeli/releases/tag/v1.0.0"
        ));
        assert!(is_allowed_repo_url(
            "https://github.com/NyaNyaMan/vox-caeli/releases/latest"
        ));
        assert!(!is_allowed_repo_url("https://evil.example/vox-caeli"));
        assert!(!is_allowed_repo_url(
            "https://github.com/NyaNyaMan/vox-caeli/releases/tag/v1.0.0&calc.exe"
        ));
        assert!(!is_allowed_repo_url(
            "https://github.com/NyaNyaMan/vox-caeli.evil.com/releases"
        ));
    }
}
