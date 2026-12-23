use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_CACHE_FILES: usize = 200;
const TRANSLATION_MATCH_TOLERANCE_MS: u64 = 300;
const MAX_COVER_BYTES: usize = 2 * 1024 * 1024;
const MAX_CANDIDATES: usize = 5;
const TITLE_COVERAGE_MIN: f32 = 0.75;

const VERSION_PENALTY_KEYWORDS: &[&str] = &[
    "live",
    "现场",
    "cover",
    "翻唱",
    "remix",
    "dj",
    "伴奏",
    "instrumental",
    "off vocal",
    "tv size",
    "tvsize",
    "short",
    "edit",
    "acoustic",
    "弹唱",
    "吉他版",
    "钢琴版",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_ms: u64,
    pub text: String,
    pub translation: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsCandidate {
    pub id: u64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsPayload {
    pub lines: Vec<LyricLine>,
    pub source: String,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub cover_data_url: Option<String>,
    #[serde(default)]
    pub selected_id: Option<u64>,
    #[serde(default)]
    pub candidates: Vec<LyricsCandidate>,
    #[serde(default)]
    pub matched_artists: Vec<String>,
}

impl LyricsPayload {
    fn empty() -> Self {
        Self {
            lines: Vec::new(),
            source: String::new(),
            duration_ms: 0,
            cover_data_url: None,
            selected_id: None,
            candidates: Vec::new(),
            matched_artists: Vec::new(),
        }
    }
}

/// Compact deduplicated Traditional -> Simplified CJK mapping for song-title/artist matching.
fn to_simplified_char(ch: char) -> char {
    match ch {
        '會' => '会',
        '龍' => '龙',
        '傳' => '传',
        '遠' => '远',
        '東' => '东',
        '條' => '条',
        '愛' => '爱',
        '夢' => '梦',
        '風' => '风',
        '雲' => '云',
        '飛' => '飞',
        '時' => '时',
        '來' => '来',
        '華' => '华',
        '樂' => '乐',
        '聲' => '声',
        '聽' => '听',
        '見' => '见',
        '開' => '开',
        '關' => '关',
        '門' => '门',
        '問' => '问',
        '間' => '间',
        '無' => '无',
        '為' => '为',
        '與' => '与',
        '這' => '这',
        '個' => '个',
        '們' => '们',
        '說' => '说',
        '話' => '话',
        '請' => '请',
        '讓' => '让',
        '給' => '给',
        '對' => '对',
        '錯' => '错',
        '過' => '过',
        '還' => '还',
        '進' => '进',
        '離' => '离',
        '別' => '别',
        '後' => '后',
        '裡' => '里',
        '邊' => '边',
        '點' => '点',
        '頭' => '头',
        '臉' => '脸',
        '淚' => '泪',
        '願' => '愿',
        '陽' => '阳',
        '陰' => '阴',
        '藍' => '蓝',
        '紅' => '红',
        '綠' => '绿',
        '歲' => '岁',
        '記' => '记',
        '憶' => '忆',
        '經' => '经',
        '結' => '结',
        '線' => '线',
        '總' => '总',
        '終' => '终',
        '絕' => '绝',
        '繼' => '继',
        '續' => '续',
        '變' => '变',
        '寫' => '写',
        '畫' => '画',
        '書' => '书',
        '學' => '学',
        '實' => '实',
        '現' => '现',
        '發' => '发',
        '萬' => '万',
        '雙' => '双',
        '隻' => '只',
        '幾' => '几',
        '誰' => '谁',
        '該' => '该',
        '當' => '当',
        '從' => '从',
        '將' => '将',
        '應' => '应',
        '轉' => '转',
        '輕' => '轻',
        '輪' => '轮',
        '車' => '车',
        '長' => '长',
        '張' => '张',
        '鳥' => '鸟',
        '魚' => '鱼',
        '馬' => '马',
        '鳳' => '凤',
        '島' => '岛',
        '嶺' => '岭',
        '塵' => '尘',
        '氣' => '气',
        '電' => '电',
        '燈' => '灯',
        '燒' => '烧',
        '熱' => '热',
        '煙' => '烟',
        '鐵' => '铁',
        '銀' => '银',
        '鐘' => '钟',
        '鏡' => '镜',
        '響' => '响',
        '頁' => '页',
        '頂' => '顶',
        '順' => '顺',
        '領' => '领',
        '題' => '题',
        '顏' => '颜',
        '飲' => '饮',
        '餘' => '余',
        '館' => '馆',
        '驚' => '惊',
        '體' => '体',
        '髮' => '发',
        '鬧' => '闹',
        '鬱' => '郁',
        '鮮' => '鲜',
        '鳴' => '鸣',
        '麗' => '丽',
        '黃' => '黄',
        '齊' => '齐',
        '齒' => '齿',
        '國' => '国',
        '語' => '语',
        '單' => '单',
        '純' => '纯',
        '舊' => '旧',
        '親' => '亲',
        '網' => '网',
        '絡' => '络',
        '靜' => '静',
        '覺' => '觉',
        '戲' => '戏',
        '戰' => '战',
        '勝' => '胜',
        '敗' => '败',
        '歸' => '归',
        '處' => '处',
        '虛' => '虚',
        '號' => '号',
        '滿' => '满',
        '滅' => '灭',
        '靈' => '灵',
        '聖' => '圣',
        '蒼' => '苍',
        '蘇' => '苏',
        '葉' => '叶',
        '榮' => '荣',
        '復' => '复',
        '廣' => '广',
        '動' => '动',
        '歡' => '欢',
        '詩' => '诗',
        '鄉' => '乡',
        '懷' => '怀',
        '戀' => '恋',
        '傷' => '伤',
        '寶' => '宝',
        '貝' => '贝',
        '輝' => '辉',
        '溫' => '温',
        '獨' => '独',
        '擁' => '拥',
        '牽' => '牵',
        '腳' => '脚',
        '淺' => '浅',
        '圓' => '圆',
        '際' => '际',
        '險' => '险',
        '難' => '难',
        '簡' => '简',
        '譯' => '译',
        '義' => '义',
        '禮' => '礼',
        '節' => '节',
        '約' => '约',
        '團' => '团',
        '園' => '园',
        '圖' => '图',
        '隊' => '队',
        '軍' => '军',
        '鋼' => '钢',
        '環' => '环',
        '繞' => '绕',
        '軌' => '轨',
        '跡' => '迹',
        '機' => '机',
        '層' => '层',
        '霧' => '雾',
        '陣' => '阵',
        '斷' => '断',
        '連' => '连',
        '繫' => '系',
        '紀' => '纪',
        '錄' => '录',
        '區' => '区',
        '場' => '场',
        '觀' => '观',
        '賞' => '赏',
        '識' => '识',
        '認' => '认',
        '證' => '证',
        '許' => '许',
        '諾' => '诺',
        '聯' => '联',
        '選' => '选',
        '擇' => '择',
        '歷' => '历',
        '統' => '统',
        '計' => '计',
        '劃' => '划',
        '業' => '业',
        '務' => '务',
        '產' => '产',
        '質' => '质',
        '價' => '价',
        '醫' => '医',
        '藥' => '药',
        '衛' => '卫',
        '護' => '护',
        '額' => '额',
        '師' => '师',
        '範' => '范',
        '圍' => '围',
        '專' => '专',
        '註' => '注',
        '擊' => '击',
        '鍵' => '键',
        '盤' => '盘',
        '標' => '标',
        '簽' => '签',
        '檔' => '档',
        '顯' => '显',
        '隱' => '隐',
        '視' => '视',
        '頻' => '频',
        '訊' => '讯',
        '準' => '准',
        '備' => '备',
        '暫' => '暂',
        '隨' => '随',
        '設' => '设',
        '確' => '确',
        '閉' => '闭',
        '刪' => '删',
        '儲' => '储',
        '讀' => '读',
        '載' => '载',
        '輸' => '输',
        '導' => '导',
        '預' => '预',
        '覽' => '览',
        '尋' => '寻',
        '篩' => '筛',
        '韓' => '韩',
        '詞' => '词',
        '櫻' => '樱',
        '楓' => '枫',
        '橋' => '桥',
        '驛' => '驿',
        '鈴' => '铃',
        '燦' => '灿',
        '爛' => '烂',
        '閃' => '闪',
        '爍' => '烁',
        '鑽' => '钻',
        '劍' => '剑',
        '槍' => '枪',
        '砲' => '炮',
        '艦' => '舰',
        '艙' => '舱',
        '灣' => '湾',
        '陸' => '陆',
        '峯' => '峰',
        '峽' => '峡',
        '淵' => '渊',
        '澤' => '泽',
        '濕' => '湿',
        '乾' => '干',
        '涼' => '凉',
        '凍' => '冻',
        '轟' => '轰',
        '嘆' => '叹',
        '悅' => '悦',
        '憂' => '忧',
        '悶' => '闷',
        '煩' => '烦',
        '惱' => '恼',
        '懼' => '惧',
        '麵' => '面',
        '餅' => '饼',
        '鹽' => '盐',
        '醬' => '酱',
        '雞' => '鸡',
        '鴨' => '鸭',
        '鵝' => '鹅',
        '豬' => '猪',
        '貓' => '猫',
        '蟲' => '虫',
        '蟻' => '蚁',
        '蟬' => '蝉',
        '鶴' => '鹤',
        '鷹' => '鹰',
        '龜' => '龟',
        '殼' => '壳',
        '腸' => '肠',
        '腦' => '脑',
        '鬚' => '须',
        '頸' => '颈',
        '軀' => '躯',
        '賢' => '贤',
        '眾' => '众',
        '黨' => '党',
        '兒' => '儿',
        '孫' => '孙',
        '爺' => '爷',
        '養' => '养',
        '運' => '运',
        '緣' => '缘',
        '談' => '谈',
        '講' => '讲',
        '論' => '论',
        '議' => '议',
        '評' => '评',
        '讚' => '赞',
        '罵' => '骂',
        '喚' => '唤',
        '謝' => '谢',
        '罰' => '罚',
        '獎' => '奖',
        '勵' => '励',
        '內' => '内',
        '臺' => '台',
        '鎮' => '镇',
        '縣' => '县',
        '樹' => '树',
        '種' => '种',
        '穀' => '谷',
        '麥' => '麦',
        '蘭' => '兰',
        '蓮' => '莲',
        '薔' => '蔷',
        '檸' => '柠',
        '蘋' => '苹',
        '苺' => '莓',
        '棗' => '枣',
        '楊' => '杨',
        '樺' => '桦',
        '銅' => '铜',
        '鋁' => '铝',
        '錫' => '锡',
        '鉛' => '铅',
        '鋅' => '锌',
        '氫' => '氢',
        '鈣' => '钙',
        _ => ch,
    }
}

/// Normalizes text: full-width ASCII/space -> half-width, Traditional -> Simplified, lowercase,
/// strip whitespace and punctuation.
fn normalize_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let half = match ch {
            '\u{3000}' => ' ',
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(ch as u32 - 0xFEE0).unwrap_or(ch),
            _ => ch,
        };
        let simp = to_simplified_char(half);
        for lc in simp.to_lowercase() {
            if lc.is_alphanumeric() {
                out.push(lc);
            }
        }
    }
    out
}

/// Strips bracketed version suffixes (`(...)`, `（...）`, `[...]`, `【...】`) and trailing `- variant` suffixes.
fn strip_title_suffixes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut depth_paren = 0usize;
    let mut depth_bracket = 0usize;
    for ch in input.chars() {
        match ch {
            '(' | '（' => {
                depth_paren += 1;
            }
            ')' | '）' => {
                depth_paren = depth_paren.saturating_sub(1);
            }
            '[' | '【' => {
                depth_bracket += 1;
            }
            ']' | '】' => {
                depth_bracket = depth_bracket.saturating_sub(1);
            }
            _ => {
                if depth_paren == 0 && depth_bracket == 0 {
                    out.push(ch);
                }
            }
        }
    }
    let stripped = out.trim();
    let base = if stripped.is_empty() {
        input.trim()
    } else {
        stripped
    };
    if let Some((head, tail)) = base.rsplit_once(" - ") {
        let tail_l = normalize_keywords_haystack(tail);
        if VERSION_PENALTY_KEYWORDS
            .iter()
            .any(|kw| tail_l.contains(kw))
            || tail_l.contains("合唱")
            || tail_l.contains("插曲")
            || tail_l.contains("主题曲")
            || tail_l.contains("ver")
        {
            return head.trim().to_string();
        }
    }
    base.to_string()
}

fn normalize_core_title(input: &str) -> String {
    let stripped = strip_title_suffixes(input);
    let core = normalize_text(&stripped);
    if core.is_empty() {
        normalize_text(input)
    } else {
        core
    }
}

/// Hard Title Gate: prevents completely different songs (e.g. `明天会更好` vs `龙的传人`)
/// from EVER passing solely on artist match.
fn passes_title_gate(target: &str, candidate: &str) -> bool {
    let t = normalize_core_title(target);
    let c = normalize_core_title(candidate);
    if t.is_empty() || c.is_empty() {
        return false;
    }
    if t == c {
        return true;
    }

    let t_chars: Vec<char> = t.chars().collect();
    let c_chars: Vec<char> = c.chars().collect();
    let min_len = t_chars.len().min(c_chars.len()) as f32;
    let max_len = t_chars.len().max(c_chars.len()) as f32;
    if max_len <= 0.0 {
        return false;
    }

    if (t.contains(&c) || c.contains(&t)) && (min_len / max_len) >= TITLE_COVERAGE_MIN {
        return true;
    }

    // Character multiset overlap coverage
    let mut counts: HashMap<char, usize> = HashMap::new();
    for ch in &t_chars {
        *counts.entry(*ch).or_insert(0) += 1;
    }
    let mut shared = 0usize;
    for ch in &c_chars {
        if let Some(cnt) = counts.get_mut(ch) {
            if *cnt > 0 {
                *cnt -= 1;
                shared += 1;
            }
        }
    }
    (shared as f32 / max_len) >= TITLE_COVERAGE_MIN
}

/// Lowercase full-width-normalized string keeping spaces (for keyword substring checks).
fn normalize_keywords_haystack(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let mapped = match ch {
            '\u{3000}' => ' ',
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(ch as u32 - 0xFEE0).unwrap_or(ch),
            _ => ch,
        };
        let simp = to_simplified_char(mapped);
        for lc in simp.to_lowercase() {
            out.push(lc);
        }
    }
    out
}

fn split_artists(input: &str) -> Vec<String> {
    let mut normalized = input
        .replace("feat.", ",")
        .replace("Feat.", ",")
        .replace("FEAT.", ",")
        .replace("ft.", ",")
        .replace("Ft.", ",");
    for sep in ['/', '、', ',', '，', '&', ';', '；'] {
        normalized = normalized.replace(sep, ",");
    }
    normalized
        .split(',')
        .map(normalize_text)
        .filter(|s| !s.is_empty())
        .collect()
}

fn cache_file_path(app: &AppHandle, title: &str, artist: &str, album: &str) -> Option<PathBuf> {
    let dir = app.path().app_cache_dir().ok()?.join("lyrics");
    let key_input = format!(
        "{}|{}|{}",
        normalize_core_title(title),
        normalize_text(artist),
        normalize_text(album)
    );
    // v3_ invalidates all previous polluted v2_ caches
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key_input.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    Some(dir.join(format!("v3_{hash:016x}.json")))
}

fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        Some("image/png")
    } else if bytes.len() >= 3 && bytes[..3] == [0xFF, 0xD8, 0xFF] {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        Some("image/bmp")
    } else {
        None
    }
}

async fn fetch_cover_data_url(client: &reqwest::Client, raw_url: &str) -> Option<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    };
    let sized_url = if normalized.contains('?') {
        format!("{normalized}&param=300y300")
    } else {
        format!("{normalized}?param=300y300")
    };
    let resp = client
        .get(&sized_url)
        .header("Referer", "https://music.163.com/")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
        return None;
    }
    let mime = detect_image_mime(&bytes)?;
    Some(format!("data:{mime};base64,{}", BASE64.encode(&bytes)))
}

fn read_cached(path: &PathBuf) -> Option<LyricsPayload> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

fn prune_cache_dir(dir: &std::path::Path) {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(PathBuf, std::time::SystemTime)> = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        entries.push((path, modified));
    }
    if entries.len() <= MAX_CACHE_FILES {
        return;
    }
    entries.sort_by_key(|(_, modified)| *modified);
    let remove_count = entries.len().saturating_sub(MAX_CACHE_FILES);
    for (path, _) in entries.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

fn write_cached(path: &PathBuf, payload: &LyricsPayload) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
        if let Ok(json) = serde_json::to_string(payload) {
            let _ = fs::write(path, json);
            prune_cache_dir(parent);
        }
        return;
    }
    if let Ok(json) = serde_json::to_string(payload) {
        let _ = fs::write(path, json);
    }
}

/// Parses standard LRC `[offset:±ms]` metadata tag.
/// Per standard LRC spec: positive offset shifts lyrics EARLIER; negative delays them.
fn parse_lrc_offset_ms(lrc_text: &str) -> i64 {
    for raw_line in lrc_text.lines() {
        let trimmed = raw_line.trim();
        if !trimmed.starts_with('[') {
            continue;
        }
        let Some(close) = trimmed.find(']') else {
            continue;
        };
        let tag = &trimmed[1..close];
        if let Some(colon) = tag.find(':') {
            let key = tag[..colon].trim();
            if key.eq_ignore_ascii_case("offset") {
                if let Ok(val) = tag[colon + 1..].trim().parse::<i64>() {
                    return val;
                }
            }
        }
    }
    0
}

/// Parses standard LRC `[mm:ss.xx]` / `[mm:ss.xxx]` / `[mm:ss:xx]` timestamped lines.
fn parse_lrc(lrc_text: &str) -> Vec<(u64, String)> {
    let offset_ms = parse_lrc_offset_ms(lrc_text);
    let mut entries: Vec<(u64, String)> = Vec::new();
    for raw_line in lrc_text.lines() {
        let mut rest = raw_line.trim();
        if rest.is_empty() {
            continue;
        }
        let mut timestamps: Vec<u64> = Vec::new();
        while rest.starts_with('[') {
            let Some(close) = rest.find(']') else {
                break;
            };
            let tag = &rest[1..close];
            if let Some(ts_ms) = parse_lrc_timestamp(tag) {
                timestamps.push(ts_ms);
            } else if timestamps.is_empty() {
                rest = "";
                break;
            }
            rest = &rest[close + 1..];
        }
        if timestamps.is_empty() {
            continue;
        }
        let text = rest.trim().to_string();
        if text.is_empty() {
            continue;
        }
        for raw_ts in timestamps {
            let adjusted = (raw_ts as i64).saturating_sub(offset_ms).max(0) as u64;
            entries.push((adjusted, text.clone()));
        }
    }
    entries.sort_by_key(|(ts, _)| *ts);
    entries
}

fn parse_lrc_timestamp(tag: &str) -> Option<u64> {
    let colon = tag.find(':')?;
    let min_str = tag[..colon].trim();
    if min_str.is_empty() || !min_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let minutes: u64 = min_str.parse().ok()?;
    let sec_part = tag[colon + 1..].trim();
    let (sec_str, frac_ms) = if let Some(sep) = sec_part.find(['.', ':']) {
        let s = &sec_part[..sep];
        let frac = &sec_part[sep + 1..];
        if !frac.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let ms = match frac.len() {
            0 => 0,
            1 => frac.parse::<u64>().ok()? * 100,
            2 => frac.parse::<u64>().ok()? * 10,
            _ => frac[..3].parse::<u64>().ok()?,
        };
        (s, ms)
    } else {
        (sec_part, 0)
    };
    if sec_str.is_empty() || !sec_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let seconds: u64 = sec_str.parse().ok()?;
    Some(minutes * 60_000 + seconds * 1_000 + frac_ms)
}

fn merge_lyrics(orig_lrc: &str, trans_lrc: Option<&str>, source: &str) -> LyricsPayload {
    let orig = parse_lrc(orig_lrc);
    if orig.is_empty() {
        return LyricsPayload::empty();
    }
    let trans = trans_lrc.map(parse_lrc).unwrap_or_default();

    let lines = orig
        .into_iter()
        .map(|(time_ms, text)| {
            let translation = if trans.is_empty() {
                None
            } else {
                trans
                    .iter()
                    .filter(|(t_ms, _)| t_ms.abs_diff(time_ms) <= TRANSLATION_MATCH_TOLERANCE_MS)
                    .min_by_key(|(t_ms, _)| t_ms.abs_diff(time_ms))
                    .map(|(_, t_text)| t_text.clone())
                    .filter(|t| !t.is_empty() && t != &text)
            };
            LyricLine {
                time_ms,
                text,
                translation,
            }
        })
        .collect();

    LyricsPayload {
        lines,
        source: source.to_string(),
        duration_ms: 0,
        cover_data_url: None,
        selected_id: None,
        candidates: Vec::new(),
        matched_artists: Vec::new(),
    }
}

#[derive(Deserialize)]
struct NeteaseSearchResp {
    result: Option<NeteaseSearchResult>,
}

#[derive(Deserialize)]
struct NeteaseSearchResult {
    songs: Option<Vec<NeteaseSong>>,
}

#[derive(Deserialize)]
struct NeteaseSongDetailResp {
    songs: Option<Vec<NeteaseSong>>,
}

#[derive(Deserialize)]
struct NeteaseSong {
    id: u64,
    name: Option<String>,
    duration: Option<u64>,
    dt: Option<u64>,
    #[serde(alias = "ar")]
    artists: Option<Vec<NeteaseArtist>>,
    #[serde(alias = "al")]
    album: Option<NeteaseAlbum>,
}

#[derive(Deserialize)]
struct NeteaseAlbum {
    name: Option<String>,
    #[serde(rename = "picUrl")]
    pic_url: Option<String>,
}

#[derive(Deserialize)]
struct NeteaseArtist {
    name: Option<String>,
}

#[derive(Deserialize)]
struct NeteaseLyricResp {
    lrc: Option<NeteaseLyricField>,
    tlyric: Option<NeteaseLyricField>,
}

#[derive(Deserialize)]
struct NeteaseLyricField {
    lyric: Option<String>,
}

fn extract_artist_names(song: &NeteaseSong) -> Vec<String> {
    song.artists
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter_map(|a| a.name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

fn score_netease_song(
    song: &NeteaseSong,
    title_raw: &str,
    title_core: &str,
    smtc_artists: &[String],
    album_raw: &str,
    album_norm: &str,
    duration_ms: u64,
) -> i64 {
    let mut score: i64 = 0;

    let cand_title_raw = song.name.as_deref().unwrap_or("");
    let cand_title_core = normalize_core_title(cand_title_raw);
    if cand_title_core == title_core {
        score += 65;
    } else {
        score += 30;
    }

    // Subset co-artist scoring: ANY SMTC artist present in song's artists gets full points
    // (never penalize multi-artist / chorus tracks for listing additional co-artists!)
    if !smtc_artists.is_empty() {
        let cand_artists: Vec<String> = song
            .artists
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter_map(|a| a.name.as_deref())
            .map(normalize_text)
            .filter(|s| !s.is_empty())
            .collect();

        let matched_any = smtc_artists.iter().any(|sa| {
            cand_artists
                .iter()
                .any(|ca| ca == sa || ca.contains(sa.as_str()) || sa.contains(ca.as_str()))
        });

        if matched_any {
            score += 40;
        } else if !cand_artists.is_empty() {
            score -= 40;
        }
    }

    let cand_album_raw = song
        .album
        .as_ref()
        .and_then(|a| a.name.as_deref())
        .unwrap_or("");
    let cand_album_norm = normalize_text(cand_album_raw);
    if !album_norm.is_empty() && !cand_album_norm.is_empty() {
        if cand_album_norm == album_norm {
            score += 45;
        } else if cand_album_norm.contains(album_norm) || album_norm.contains(&cand_album_norm) {
            score += 25;
        } else {
            score -= 10;
        }
    }

    if duration_ms > 0 {
        if let Some(d) = song.duration.or(song.dt) {
            let diff = d.abs_diff(duration_ms);
            if diff <= 2_500 {
                score += 35;
            } else if diff <= 5_000 {
                score += 15;
            } else if diff > 20_000 {
                score -= 65;
            } else if diff > 8_000 {
                score -= 40;
            }
        }
    }

    // Reverse version filter
    let smtc_hay = normalize_keywords_haystack(&format!("{title_raw} {album_raw}"));
    let cand_hay = normalize_keywords_haystack(&format!("{cand_title_raw} {cand_album_raw}"));
    for kw in VERSION_PENALTY_KEYWORDS {
        if cand_hay.contains(kw) && !smtc_hay.contains(kw) {
            score -= 70;
        }
    }

    score
}

fn song_to_candidate(song: &NeteaseSong) -> LyricsCandidate {
    let artist_str = extract_artist_names(song).join(" / ");
    let album_str = song
        .album
        .as_ref()
        .and_then(|a| a.name.as_deref())
        .unwrap_or("")
        .trim()
        .to_string();
    LyricsCandidate {
        id: song.id,
        title: song.name.as_deref().unwrap_or("").trim().to_string(),
        artist: artist_str,
        album: album_str,
        duration_ms: song.duration.or(song.dt).unwrap_or(0),
        source: "netease".to_string(),
    }
}

async fn query_netease_raw(client: &reqwest::Client, query: &str) -> Vec<NeteaseSong> {
    let Ok(send) = client
        .get("https://music.163.com/api/search/get/web")
        .header("Referer", "https://music.163.com/")
        .query(&[("s", query), ("type", "1"), ("limit", "15")])
        .send()
        .await
    else {
        return Vec::new();
    };
    let Ok(resp) = send.json::<NeteaseSearchResp>().await else {
        return Vec::new();
    };
    resp.result.and_then(|r| r.songs).unwrap_or_default()
}

/// Dual-pass search with Hard Title Gate (prevents wrong-song mismatches like `明天会更好` -> `龙的传人`).
async fn search_netease_candidates(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
    album: &str,
    duration_ms: u64,
) -> Vec<(NeteaseSong, i64)> {
    let clean_title = title.trim();
    let clean_artist = artist.trim();
    let primary_query = if clean_artist.is_empty() {
        clean_title.to_string()
    } else {
        format!("{clean_title} {clean_artist}")
    };

    let mut seen_ids = HashSet::new();
    let mut gated: Vec<NeteaseSong> = Vec::new();

    // Pass 1: "{title} {artist}" (limit 15)
    for song in query_netease_raw(client, &primary_query).await {
        let cand_title = song.name.as_deref().unwrap_or("");
        if passes_title_gate(clean_title, cand_title) && seen_ids.insert(song.id) {
            gated.push(song);
        }
    }

    // Pass 2: pure "{title}" fallback for multi-artist / chorus tracks if < 3 passed
    if gated.len() < 3 && !clean_artist.is_empty() {
        for song in query_netease_raw(client, clean_title).await {
            let cand_title = song.name.as_deref().unwrap_or("");
            if passes_title_gate(clean_title, cand_title) && seen_ids.insert(song.id) {
                gated.push(song);
            }
        }
    }

    if gated.is_empty() {
        return Vec::new();
    }

    let title_core = normalize_core_title(clean_title);
    let smtc_artists = split_artists(clean_artist);
    let album_norm = normalize_text(album);

    let mut scored: Vec<(NeteaseSong, i64)> = gated
        .into_iter()
        .map(|s| {
            let sc = score_netease_song(
                &s,
                clean_title,
                &title_core,
                &smtc_artists,
                album,
                &album_norm,
                duration_ms,
            );
            (s, sc)
        })
        .collect();

    scored.sort_by_key(|a| std::cmp::Reverse(a.1));
    scored.truncate(MAX_CANDIDATES);
    scored
}

async fn fetch_netease_song_payload(
    client: &reqwest::Client,
    song_id: u64,
    initial_duration_ms: u64,
    initial_pic_url: Option<String>,
    initial_artists: Vec<String>,
    candidates: Vec<LyricsCandidate>,
) -> Option<LyricsPayload> {
    let mut matched_duration_ms = initial_duration_ms;
    let mut matched_artists = initial_artists;
    let mut pic_url = initial_pic_url.filter(|u| !u.trim().is_empty());

    if pic_url.is_none() || matched_duration_ms == 0 || matched_artists.is_empty() {
        let ids_param = format!("[{song_id}]");
        if let Ok(detail_send) = client
            .get("https://music.163.com/api/song/detail")
            .header("Referer", "https://music.163.com/")
            .query(&[("id", song_id.to_string()), ("ids", ids_param)])
            .send()
            .await
        {
            if let Ok(detail_resp) = detail_send.json::<NeteaseSongDetailResp>().await {
                if let Some(detail_song) = detail_resp.songs.and_then(|s| s.into_iter().next()) {
                    if matched_duration_ms == 0 {
                        matched_duration_ms = detail_song.duration.or(detail_song.dt).unwrap_or(0);
                    }
                    if pic_url.is_none() {
                        pic_url = detail_song
                            .album
                            .as_ref()
                            .and_then(|a| a.pic_url.clone())
                            .filter(|u| !u.trim().is_empty());
                    }
                    if matched_artists.is_empty() {
                        matched_artists = extract_artist_names(&detail_song);
                    }
                }
            }
        }
    }

    let cover_data_url = match pic_url {
        Some(ref url) => fetch_cover_data_url(client, url).await,
        None => None,
    };

    let mut payload = LyricsPayload {
        lines: Vec::new(),
        source: "netease".to_string(),
        duration_ms: matched_duration_ms,
        cover_data_url,
        selected_id: Some(song_id),
        candidates,
        matched_artists,
    };

    if let Ok(lyric_send) = client
        .get("https://music.163.com/api/song/lyric")
        .header("Referer", "https://music.163.com/")
        .query(&[
            ("id", song_id.to_string()),
            ("lv", "1".to_string()),
            ("tv", "1".to_string()),
        ])
        .send()
        .await
    {
        if let Ok(lyric_resp) = lyric_send.json::<NeteaseLyricResp>().await {
            if let Some(orig) = lyric_resp.lrc.and_then(|l| l.lyric) {
                let trans = lyric_resp.tlyric.and_then(|t| t.lyric);
                let parsed = merge_lyrics(&orig, trans.as_deref(), "netease");
                if !parsed.lines.is_empty() {
                    payload.lines = parsed.lines;
                }
            }
        }
    }

    if !payload.lines.is_empty() || payload.cover_data_url.is_some() || payload.duration_ms > 0 {
        Some(payload)
    } else {
        None
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrclibTrack {
    track_name: Option<String>,
    synced_lyrics: Option<String>,
    instrumental: Option<bool>,
    duration: Option<f64>,
}

async fn fetch_from_lrclib(
    client: &reqwest::Client,
    title: &str,
    artist: &str,
    duration_ms: u64,
) -> Option<LyricsPayload> {
    let mut req = client
        .get("https://lrclib.net/api/get")
        .query(&[("track_name", title.trim()), ("artist_name", artist.trim())]);
    if duration_ms > 0 {
        let dur_sec = ((duration_ms as f64) / 1000.0).round() as u64;
        req = req.query(&[("duration", dur_sec.to_string())]);
    }
    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(track) = resp.json::<LrclibTrack>().await {
                let cand_name = track.track_name.as_deref().unwrap_or(title);
                if track.instrumental != Some(true) && passes_title_gate(title, cand_name) {
                    if let Some(synced) = track.synced_lyrics {
                        let mut payload = merge_lyrics(&synced, None, "lrclib");
                        if !payload.lines.is_empty() {
                            payload.duration_ms = track
                                .duration
                                .map(|s| (s.max(0.0) * 1000.0).round() as u64)
                                .unwrap_or(0);
                            return Some(payload);
                        }
                    }
                }
            }
        }
    }

    // Fallback search endpoint (also strictly gated by Hard Title Gate)
    let query = if artist.trim().is_empty() {
        title.trim().to_string()
    } else {
        format!("{} {}", title.trim(), artist.trim())
    };
    let search: Vec<LrclibTrack> = client
        .get("https://lrclib.net/api/search")
        .query(&[("q", query.as_str())])
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    for item in search {
        if item.instrumental == Some(true) {
            continue;
        }
        let cand_name = item.track_name.as_deref().unwrap_or("");
        if !passes_title_gate(title, cand_name) {
            continue;
        }
        if let Some(synced) = item.synced_lyrics {
            let mut payload = merge_lyrics(&synced, None, "lrclib");
            if !payload.lines.is_empty() {
                payload.duration_ms = item
                    .duration
                    .map(|s| (s.max(0.0) * 1000.0).round() as u64)
                    .unwrap_or(0);
                return Some(payload);
            }
        }
    }
    None
}

pub async fn fetch_synced_lyrics(
    app: &AppHandle,
    title: String,
    artist: String,
    album: String,
    duration_ms: u64,
    preferred_id: Option<u64>,
    force_refresh: bool,
) -> LyricsPayload {
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return LyricsPayload::empty();
    }

    let cache_path = cache_file_path(app, clean_title, &artist, &album);
    let cached_opt = cache_path.as_ref().and_then(read_cached);

    if preferred_id.is_none() && !force_refresh {
        if let Some(cached) = cached_opt {
            return cached;
        }
    }

    let Ok(client) = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .user_agent("VOX-CAELI/1.0.2")
        .build()
    else {
        return LyricsPayload::empty();
    };

    let mut result = if let Some(target_id) = preferred_id {
        let mut candidates = cached_opt
            .as_ref()
            .map(|c| c.candidates.clone())
            .unwrap_or_default();
        if candidates.is_empty() || force_refresh {
            let ranked =
                search_netease_candidates(&client, clean_title, &artist, &album, duration_ms).await;
            candidates = ranked.iter().map(|(s, _)| song_to_candidate(s)).collect();
        }
        let init_dur = candidates
            .iter()
            .find(|c| c.id == target_id)
            .map(|c| c.duration_ms)
            .unwrap_or(0);
        match fetch_netease_song_payload(
            &client,
            target_id,
            init_dur,
            None,
            Vec::new(),
            candidates,
        )
        .await
        {
            Some(p) => p,
            None => return cached_opt.unwrap_or_else(LyricsPayload::empty),
        }
    } else {
        let ranked =
            search_netease_candidates(&client, clean_title, &artist, &album, duration_ms).await;
        let candidates: Vec<LyricsCandidate> =
            ranked.iter().map(|(s, _)| song_to_candidate(s)).collect();

        let netease_opt = if let Some((best, _)) = ranked.first() {
            let init_dur = best.duration.or(best.dt).unwrap_or(0);
            let init_pic = best.album.as_ref().and_then(|a| a.pic_url.clone());
            let init_artists = extract_artist_names(best);
            fetch_netease_song_payload(
                &client,
                best.id,
                init_dur,
                init_pic,
                init_artists,
                candidates,
            )
            .await
        } else {
            None
        };

        match netease_opt {
            Some(netease) if !netease.lines.is_empty() => netease,
            Some(netease_meta) => {
                let hint_dur = if duration_ms > 0 {
                    duration_ms
                } else {
                    netease_meta.duration_ms
                };
                if let Some(mut lrclib) =
                    fetch_from_lrclib(&client, clean_title, &artist, hint_dur).await
                {
                    if lrclib.duration_ms == 0 {
                        lrclib.duration_ms = netease_meta.duration_ms;
                    }
                    lrclib.cover_data_url = netease_meta.cover_data_url;
                    lrclib.selected_id = netease_meta.selected_id;
                    lrclib.candidates = netease_meta.candidates;
                    lrclib.matched_artists = netease_meta.matched_artists;
                    lrclib
                } else {
                    netease_meta
                }
            }
            None => match fetch_from_lrclib(&client, clean_title, &artist, duration_ms).await {
                Some(lrclib) => lrclib,
                None => return LyricsPayload::empty(),
            },
        }
    };

    if result.duration_ms == 0 {
        if let Some(last_line) = result.lines.last() {
            result.duration_ms = last_line.time_ms.saturating_add(10_000);
        }
    }

    if let Some(ref path) = cache_path {
        write_cached(path, &result);
    }
    result
}
