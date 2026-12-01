//! 货品清单导出：生成可直接浏览的 .docx / .pdf。
//!
//! 这里刻意不碰打印机：docx 是自写的 OOXML（只用 stored 压缩，Word/WPS 都能打开），
//! pdf 交给系统自带 Edge 的无头模式把同一份 HTML 打成 PDF，中文字体由 Edge 嵌入。
//! 版式参数（纸张、页边距、分栏、字号、行距、标题对齐）全部由前端传入，
//! 本模块只做机械绘制，避免前后端各算一套导致预览与导出不一致。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize {
    pub width_mm: f64,
    pub height_mm: f64,
}

/// 一段文字：可以单独带字号、颜色、粗体、斜体，对应预览里选中的那几个字。
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GoodsRun {
    pub text: String,
    #[serde(default)]
    pub size_pt: Option<f64>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub bold: Option<bool>,
    #[serde(default)]
    pub italic: Option<bool>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsSection {
    pub title: String,
    /// 标题里被单独改过颜色的字；逐段绘制，没填时退回整段 title。
    #[serde(default)]
    pub title_runs: Vec<GoodsRun>,
    pub remark: String,
    pub items: Vec<GoodsItem>,
    /// 卡片级覆盖：标题字号、标题颜色、行距倍数。
    #[serde(default)]
    pub title_size_pt: Option<f64>,
    #[serde(default)]
    pub title_color: Option<String>,
    #[serde(default)]
    pub line_height: Option<f64>,
    /// 这张卡片属于第几栏；由前端 planColumns 算好，Rust 只按号入座。
    #[serde(default)]
    pub column_index: Option<usize>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsItem {
    /// 整行文字：货品名 + 一个空格 + 数量，逐段带样式。
    pub runs: Vec<GoodsRun>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsDocxModel {
    pub page: PageSize,
    pub margin_mm: f64,
    pub columns: u8,
    pub font_name: String,
    pub font_size_pt: f64,
    pub title_size_pt: f64,
    pub remark_size_pt: f64,
    pub line_height: f64,
    pub title_align: String,
    pub show_remark: bool,
    pub page_break_per_list: bool,
    /// "single" / "double"；双面时每份清单独占一页并留装订边。
    #[serde(default)]
    pub print_side: String,
    /// 每栏的卡片 id（顺序即栏内顺序）；为空时退回按 columnIndex 分栏。
    #[serde(default)]
    pub column_groups: Vec<Vec<String>>,
    pub sections: Vec<GoodsSection>,
}

/// 输出图片时的截图尺寸：前端已按纸张把 mm 换成 CSS 像素，这里只负责截图。
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImageSpec {
    pub width_px: f64,
    pub height_px: f64,
    /// 输出倍数：2 = 高清（打印够清晰），1 = 普通。
    #[serde(default = "default_image_scale")]
    pub scale: f64,
}

fn default_image_scale() -> f64 {
    2.0
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsExportRequest {
    /// "docx" / "pdf" / "image"
    pub format: String,
    pub file_name: String,
    /// 用户可改的保存位置；留空时仍用「文档 / Convo Insight 货品清单」。
    #[serde(default)]
    pub output_dir: Option<String>,
    pub docx: GoodsDocxModel,
    /// PDF / 图片渲染用的完整 HTML；docx 时忽略。
    pub html: String,
    /// 仅 format = "image" 时需要。
    #[serde(default)]
    pub image: Option<ImageSpec>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsExportResult {
    pub path: String,
    /// 实际写入的目录，界面据此回写「保存位置」。
    pub directory: String,
    pub file_name: String,
    pub format: String,
    pub bytes: u64,
    /// 已尝试用系统默认程序打开；失败时为 false，但文件仍然有效。
    pub opened: bool,
}

const MM_TO_TWIPS: f64 = 56.692_913;

fn twips(mm: f64) -> i64 {
    (mm * MM_TO_TWIPS).round() as i64
}

fn half_points(pt: f64) -> i64 {
    (pt * 2.0).round() as i64
}

fn xml_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// 输出目录：文档下的固定位置，避免和导出会话混在一起。
fn output_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE").ok_or_else(|| "无法定位用户目录".to_string())?;
    let dir = PathBuf::from(home)
        .join("Documents")
        .join("Convo Insight 货品清单");
    fs::create_dir_all(&dir).map_err(|error| format!("无法创建清单目录：{}", error))?;
    Ok(dir)
}

/// 界面传入的保存位置：绝对路径直接用，目录不存在就创建，避免用户每次都去磁盘里手建。
fn resolve_output_dir(custom: Option<&str>) -> Result<PathBuf, String> {
    let trimmed = custom
        .map(|value| value.trim().trim_matches('"').trim_matches('\''))
        .filter(|value| !value.is_empty());
    let Some(value) = trimmed else {
        return output_dir();
    };
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err("保存位置请填绝对路径，例如 D:\\货品清单".to_string());
    }
    fs::create_dir_all(&path).map_err(|error| format!("无法创建保存位置：{}", error))?;
    if !path.is_dir() {
        return Err("保存位置不是文件夹，请换一个路径".to_string());
    }
    fs::canonicalize(&path).map_err(|error| format!("无法访问保存位置：{}", error))
}

/// 文件名只留安全字符；重名时自动加序号，绝不覆盖用户已有文件。
fn unique_target(dir: &Path, file_name: &str) -> PathBuf {
    let cleaned: String = file_name
        .chars()
        .map(|ch| if r#"<>:"/\|?*"#.contains(ch) { '_' } else { ch })
        .collect();
    let cleaned = cleaned.trim();
    let cleaned = if cleaned.is_empty() { "货品清单.docx" } else { cleaned };
    let path = dir.join(cleaned);
    if !path.exists() {
        return path;
    }
    let stem = path.file_stem().and_then(|value| value.to_str()).unwrap_or("货品清单");
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("docx");
    for index in 2..1000 {
        let candidate = dir.join(format!("{}-{}.{}", stem, index, extension));
        if !candidate.exists() {
            return candidate;
        }
    }
    path
}

// ---------------------------------------------------------------- ZIP（stored）

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// 2026-11-30 这样的日期转成 DOS 时间；docx 里只是展示用，取当前时间即可。
fn dos_datetime() -> (u16, u16) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_secs() as i64)
        .unwrap_or(0);
    let days = now / 86_400;
    let seconds = now % 86_400;
    // days -> civil date（Howard Hinnant 算法），避免引入 chrono。
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    let date = (((year - 1980).max(0) as u16) << 9) | ((m as u16) << 5) | d as u16;
    let time = (((seconds / 3600) as u16) << 11) | ((((seconds % 3600) / 60) as u16) << 5);
    (time, date)
}

/// 自写 ZIP（stored，不压缩）：docx 只需要能被 Word/WPS 正常解析。
fn build_zip(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let (dos_time, dos_date) = dos_datetime();
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        let crc = crc32(data);
        let size = data.len() as u32;
        let name_bytes = name.as_bytes();

        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 文件名
        out.extend_from_slice(&0u16.to_le_bytes()); // stored
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&0x0800u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&dos_time.to_le_bytes());
        central.extend_from_slice(&dos_date.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }
    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

// ---------------------------------------------------------------- DOCX

/// #RRGGBB → RRGGBB；非法值直接丢掉，避免把脏数据写进 color。
fn hex_color(value: &str) -> Option<String> {
    let trimmed = value.trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Some(trimmed.to_uppercase());
    }
    None
}

fn run_props(font: &str, size_pt: f64, bold: bool, italic: bool, color: Option<&str>) -> String {
    let mut props = format!(
        "<w:rPr><w:rFonts w:ascii=\"{font}\" w:hAnsi=\"{font}\" w:eastAsia=\"{font}\" w:cs=\"{font}\"/>",
        font = xml_escape(font)
    );
    if bold {
        props.push_str("<w:b/><w:bCs/>");
    }
    if italic {
        props.push_str("<w:i/><w:iCs/>");
    }
    if let Some(value) = color.and_then(hex_color) {
        props.push_str(&format!("<w:color w:val=\"{}\"/>", value));
    }
    props.push_str(&format!(
        "<w:sz w:val=\"{}\"/><w:szCs w:val=\"{}\"/></w:rPr>",
        half_points(size_pt),
        half_points(size_pt)
    ));
    props
}

fn paragraph(
    text: &str,
    props: &str,
    align: &str,
    after_twips: i64,
    line: i64,
    keep_next: bool,
) -> String {
    let keep = if keep_next {
        "<w:keepNext/><w:keepLines/>"
    } else {
        "<w:keepLines/>"
    };
    format!(
        "<w:p><w:pPr>{keep}<w:jc w:val=\"{align}\"/><w:spacing w:before=\"0\" w:after=\"{after}\" w:line=\"{line}\" w:lineRule=\"auto\"/>\
         <w:rPr><w:rFonts w:ascii=\"Microsoft YaHei\" w:hAnsi=\"Microsoft YaHei\"/></w:rPr></w:pPr>\
         <w:r>{props}<w:t xml:space=\"preserve\">{text}</w:t></w:r></w:p>",
        keep = keep,
        align = align,
        after = after_twips,
        line = line,
        props = props,
        text = xml_escape(text)
    )
}

/// 标题支持「选中一部分改颜色」：runs 逐段带样式，其余保持默认。
fn title_paragraph(
    section: &GoodsSection,
    model: &GoodsDocxModel,
    align: &str,
    line: i64,
    before_twips: i64,
) -> String {
    let base_size = section.title_size_pt.unwrap_or(model.title_size_pt);
    let default_color = section.title_color.clone().unwrap_or_else(|| "111827".to_string());
    let runs = if section.title_runs.is_empty() {
        vec![GoodsRun {
            text: section.title.clone(),
            size_pt: Some(base_size),
            color: Some(default_color),
            bold: Some(true),
            italic: None,
        }]
    } else {
        // 分段标题里没写颜色的段保持默认黑，不能继承「前一段改过的颜色」。
        section.title_runs.clone()
    };
    let mut body = String::new();
    for run in &runs {
        if run.text.is_empty() {
            continue;
        }
        let props = run_props(
            &model.font_name,
            run.size_pt.unwrap_or(base_size),
            run.bold.unwrap_or(true),
            run.italic.unwrap_or(false),
            run.color.as_deref(),
        );
        body.push_str(&format!(
            "<w:r>{props}<w:t xml:space=\"preserve\">{}</w:t></w:r>",
            xml_escape(&run.text)
        ));
    }
    format!(
        "<w:p><w:pPr><w:keepNext/><w:keepLines/><w:jc w:val=\"{align}\"/><w:spacing w:before=\"{before}\" w:after=\"40\" w:line=\"{line}\" w:lineRule=\"auto\"/></w:pPr>{body}</w:p>",
        align = align,
        before = before_twips,
        line = line,
        body = body
    )
}

/// 一份清单的全部段落：标题 + 备注 + 货品行。before_twips 用来替代清单之间的空段落。
fn section_paragraphs(
    section: &GoodsSection,
    model: &GoodsDocxModel,
    align: &str,
    before_twips: i64,
) -> String {
    let line = ((section.line_height.unwrap_or(model.line_height)) * 240.0).round() as i64;
    let remark_props = run_props(&model.font_name, model.remark_size_pt, false, false, Some("6B7280"));
    let mut inner = title_paragraph(section, model, align, line, before_twips);
    if model.show_remark && !section.remark.trim().is_empty() {
        inner.push_str(&paragraph(&section.remark, &remark_props, align, 120, line, true));
    }
    let item_count = section.items.len();
    for (item_index, item) in section.items.iter().enumerate() {
        inner.push_str(&item_paragraph(
            item,
            &model.font_name,
            model.font_size_pt,
            line,
            item_index + 1 < item_count,
        ));
    }
    inner
}

fn item_paragraph(item: &GoodsItem, font: &str, base_size: f64, line: i64, keep_next: bool) -> String {
    // 一行内的每段文字各带自己的字号/颜色/粗斜体；不用制表位，名称和数量始终紧邻。
    let mut runs = String::new();
    for run in &item.runs {
        if run.text.is_empty() {
            continue;
        }
        let props = run_props(
            font,
            run.size_pt.unwrap_or(base_size),
            run.bold.unwrap_or(false),
            run.italic.unwrap_or(false),
            run.color.as_deref(),
        );
        runs.push_str(&format!(
            "<w:r>{props}<w:t xml:space=\"preserve\">{}</w:t></w:r>",
            xml_escape(&run.text)
        ));
    }
    let keep = if keep_next { "<w:keepNext/>" } else { "" };
    format!(
        "<w:p><w:pPr>{keep}<w:keepLines/>\
         <w:spacing w:before=\"0\" w:after=\"0\" w:line=\"{line}\" w:lineRule=\"auto\"/></w:pPr>\
         {runs}</w:p>",
        keep = keep,
        line = line,
        runs = runs
    )
}

// ---------------------------------------------------------------- 输出图片（Edge 无头截图）

// 与「输出图片」放在一起：太高 Chromium 截不全，提前拦下并引导用户改用 PDF/Word。
const MAX_IMAGE_HEIGHT_PX: f64 = 30_000.0;
/// A4 一页的 CSS 像素高度，只用来把提示里的像素数换算成「大约几页」。
const PAGE_HEIGHT_PX: f64 = 1123.0;

fn build_document_xml(model: &GoodsDocxModel) -> String {
    let base_line = (model.line_height * 240.0).round() as i64;
    let align = if model.title_align == "center" { "center" } else { "left" };
    // 栏间空白用「标题上间距」实现，不再插入真正的空段落——空段落会被手机/WPS 显示成空行。
    let card_gap = (base_line as f64 * 0.55).round() as i64;

    let mut body = String::new();
    let column_count = model.column_groups.len();
    let use_table = column_count > 1 && model.print_side != "double" && !model.page_break_per_list;

    if use_table {
        // 显式分栏：无边框表格，每栏一个单元格。Word/WPS/手机阅读器对表格的支持
        // 远好于 w:cols 的报纸式分栏，能保证「预览什么样，文件就什么样」。
        let gap_mm = 9.0;
        let content = model.page.width_mm - model.margin_mm * 2.0;
        let col_width = (content - gap_mm * (column_count as f64 - 1.0)) / column_count as f64;
        let total_width = twips(content);
        let cell_width = twips(col_width);
        let mut grid = String::new();
        for _ in 0..column_count {
            grid.push_str(&format!("<w:gridCol w:w=\"{}\"/>", cell_width));
        }
        let mut cells = String::new();
        for column in 0..column_count {
            // 前端已把 columnIndex 写进每张卡片；这里按号入座，顺序与预览的分组完全一致。
            let group: Vec<&GoodsSection> = model
                .sections
                .iter()
                .filter(|section| section.column_index == Some(column))
                .collect();
            let mut inner = String::new();
            for (index, section) in group.iter().enumerate() {
                inner.push_str(&section_paragraphs(
                    section,
                    model,
                    align,
                    if index == 0 { 0 } else { card_gap },
                ));
            }
            cells.push_str(&format!(
                "<w:tc><w:tcPr><w:tcW w:w=\"{}\" w:type=\"dxa\"/></w:tcPr>{}</w:tc>",
                cell_width, inner
            ));
        }
        body.push_str(&format!(
            "<w:tbl><w:tblPr><w:tblW w:w=\"{}\" w:type=\"dxa\"/><w:tblLayout w:type=\"fixed\"/>\
             <w:tblBorders><w:top w:val=\"none\"/><w:left w:val=\"none\"/><w:bottom w:val=\"none\"/>\
             <w:right w:val=\"none\"/><w:insideH w:val=\"none\"/><w:insideV w:val=\"none\"/></w:tblBorders>\
             <w:tblCellMar><w:top w:w=\"0\" w:type=\"dxa\"/><w:left w:w=\"0\" w:type=\"dxa\"/>\
             <w:bottom w:w=\"0\" w:type=\"dxa\"/><w:right w:w=\"0\" w:type=\"dxa\"/></w:tblCellMar>\
             </w:tblPr><w:tblGrid>{}</w:tblGrid><w:tr>{}</w:tr></w:tbl>",
            total_width, grid, cells
        ));
    } else {
        for (index, section) in model.sections.iter().enumerate() {
            if index > 0 && (model.page_break_per_list || model.print_side == "double") {
                body.push_str("<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>");
            }
            body.push_str(&section_paragraphs(
                section,
                model,
                align,
                if index == 0 { 0 } else { card_gap },
            ));
        }
    }
    // 双面打印时偶数张的背面必须存在，哪怕是空的，否则装订后正面会翻到下一张的背面。
    if model.print_side == "double" && model.sections.len() % 2 == 1 {
        body.push_str("<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>");
    }

    // 分栏已由表格/单列完成，正文不再用 w:cols 的报纸式分栏。
    let cols = "<w:cols w:space=\"425\"/>".to_string();

    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
         xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" \
         xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" \
         xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" \
         xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">\
         <w:body>{body}\
         <w:sectPr><w:pgSz w:w=\"{width}\" w:h=\"{height}\" w:orient=\"{orient}\"/>\
         <w:pgMar w:top=\"{margin}\" w:right=\"{margin}\" w:bottom=\"{margin}\" w:left=\"{margin}\" \
         w:header=\"720\" w:footer=\"720\" w:gutter=\"{gutter}\"/>{cols}</w:sectPr>\
         </w:body></w:document>",
        body = body,
        width = twips(model.page.width_mm),
        height = twips(model.page.height_mm),
        orient = if model.page.width_mm > model.page.height_mm { "landscape" } else { "portrait" },
        margin = twips(model.margin_mm),
        gutter = if model.print_side == "double" { twips(6.0) } else { 0 },
        cols = cols
    )
}

fn build_styles_xml(model: &GoodsDocxModel) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
         <w:docDefaults><w:rPrDefault><w:rPr>\
         <w:rFonts w:ascii=\"{font}\" w:hAnsi=\"{font}\" w:eastAsia=\"{font}\" w:cs=\"{font}\"/>\
         <w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/>\
         </w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>\
         <w:spacing w:after=\"0\" w:line=\"{line}\" w:lineRule=\"auto\"/>\
         </w:pPr></w:pPrDefault></w:docDefaults>\
         <w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\">\
         <w:name w:val=\"Normal\"/><w:qFormat/></w:style></w:styles>",
        font = xml_escape(&model.font_name),
        size = half_points(model.font_size_pt),
        line = (model.line_height * 240.0).round() as i64
    )
}

/// 始终写 settings.xml：显式声明 compatibilityMode=15，避免 Word/WPS 按「兼容模式」
/// 重新解释行距与分栏；双面时再加 mirrorMargins（奇数页装订边在左、偶数页在右）。
fn build_settings_xml(model: &GoodsDocxModel) -> String {
    let mirror = if model.print_side == "double" {
        "<w:mirrorMargins/>"
    } else {
        ""
    };
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
         {mirror}<w:compat><w:compatSetting w:name=\"compatibilityMode\" \
         w:uri=\"http://schemas.microsoft.com/office/word\" w:val=\"15\"/></w:compat>\
         </w:settings>",
        mirror = mirror
    )
}

fn build_docx(model: &GoodsDocxModel) -> Vec<u8> {
    let mut content_types = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
        <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
        <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
        <Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>\
        <Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>\
        <Override PartName=\"/word/settings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml\"/>",
    );
    content_types.push_str("</Types>");

    let root_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/>\
        </Relationships>"
        .to_string();

    let document_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>\
        <Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings\" Target=\"settings.xml\"/>\
        </Relationships>"
        .to_string();

    let entries: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".to_string(), content_types.into_bytes()),
        ("_rels/.rels".to_string(), root_rels.into_bytes()),
        (
            "word/_rels/document.xml.rels".to_string(),
            document_rels.into_bytes(),
        ),
        (
            "word/document.xml".to_string(),
            build_document_xml(model).into_bytes(),
        ),
        ("word/styles.xml".to_string(), build_styles_xml(model).into_bytes()),
        ("word/settings.xml".to_string(), build_settings_xml(model).into_bytes()),
    ];
    build_zip(&entries)
}

// ---------------------------------------------------------------- PDF（Edge 无头）

#[cfg(windows)]
fn find_edge() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for key in ["PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(key) {
            candidates.push(
                PathBuf::from(base)
                    .join("Microsoft")
                    .join("Edge")
                    .join("Application")
                    .join("msedge.exe"),
            );
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(not(windows))]
fn find_edge() -> Option<PathBuf> {
    None
}

/// file:///C:/... ，中文与空格按 UTF-8 百分号编码。
fn file_url(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file:///");
    for byte in text.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || "/-._~:".contains(ch) {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

#[cfg(windows)]
fn run_edge(html_path: &Path, pdf_path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let edge = find_edge().ok_or_else(|| {
        "未找到 Microsoft Edge，无法生成 PDF。可改用「Word 文档（.docx）」，或用 Word/WPS 另存为 PDF。"
            .to_string()
    })?;
    let profile = std::env::temp_dir().join(format!(
        "convo-goods-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_millis())
            .unwrap_or(0)
    ));

    let mut last_error = String::new();
    for headless in ["--headless=new", "--headless"] {
        let _ = fs::remove_file(pdf_path);
        let output = Command::new(&edge)
            .arg(headless)
            .arg("--disable-gpu")
            .arg("--no-first-run")
            .arg("--no-pdf-header-footer")
            .arg("--disable-extensions")
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(format!("--print-to-pdf={}", pdf_path.display()))
            .arg(file_url(html_path))
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| format!("无法启动 Edge：{}", error))?;

        if pdf_path.is_file() && fs::metadata(pdf_path).map(|m| m.len() > 800).unwrap_or(false) {
            let _ = fs::remove_dir_all(&profile);
            return Ok(());
        }
        last_error = String::from_utf8_lossy(&output.stderr).trim().to_string();
    }
    let _ = fs::remove_dir_all(&profile);
    Err(format!(
        "PDF 生成失败（{}）。可改用「Word 文档（.docx）」，本机 Office/WPS 另存为 PDF 效果一致。",
        if last_error.is_empty() { "Edge 未产出文件" } else { last_error.as_str() }
    ))
}

#[cfg(not(windows))]
fn run_edge(_html_path: &Path, _pdf_path: &Path) -> Result<(), String> {
    Err("PDF 导出仅在 Windows 上可用".to_string())
}

/// 截图尺寸：宽度就是纸张宽，高度是清单内容高；像素过多直接报错，免得导出一张残缺的图。
fn image_geometry(spec: &ImageSpec) -> Result<(u32, u32, f64), String> {
    let scale = if spec.scale >= 1.5 { 2.0 } else { 1.0 };
    let width = spec.width_px.round().max(200.0);
    let height = spec.height_px.round().max(200.0);
    if height * scale > MAX_IMAGE_HEIGHT_PX {
        return Err(format!(
            "清单太长（约 {:.0} 页），单张图片会超过 {} 像素高，Chromium 截不全。请改用 PDF 或 Word 文档，或分成几份导出。",
            height / PAGE_HEIGHT_PX,
            MAX_IMAGE_HEIGHT_PX as u32
        ));
    }
    Ok((width as u32, height as u32, scale))
}

#[cfg(windows)]
fn run_edge_screenshot(
    html_path: &Path,
    png_path: &Path,
    width: u32,
    height: u32,
    scale: f64,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let edge = find_edge().ok_or_else(|| {
        "未找到 Microsoft Edge，无法生成图片。可改用 PDF 或 Word 文档。".to_string()
    })?;
    let profile = std::env::temp_dir().join(format!(
        "convo-goods-img-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_millis())
            .unwrap_or(0)
    ));

    let mut last_error = String::new();
    for headless in ["--headless=new", "--headless"] {
        let _ = fs::remove_file(png_path);
        // 窗口尺寸 = 一张纸的大小，截图就是整张清单；hide-scrollbars 保证不会多出滚动条。
        let output = Command::new(&edge)
            .arg(headless)
            .arg("--disable-gpu")
            .arg("--no-first-run")
            .arg("--hide-scrollbars")
            .arg("--disable-extensions")
            .arg(format!("--force-device-scale-factor={}", scale))
            .arg(format!("--window-size={},{}", width, height))
            .arg(format!("--screenshot={}", png_path.display()))
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(file_url(html_path))
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| format!("无法启动 Edge：{}", error))?;

        if png_path.is_file() && fs::metadata(png_path).map(|m| m.len() > 1000).unwrap_or(false) {
            let _ = fs::remove_dir_all(&profile);
            return Ok(());
        }
        last_error = String::from_utf8_lossy(&output.stderr).trim().to_string();
    }
    let _ = fs::remove_dir_all(&profile);
    Err(format!(
        "图片生成失败（{}）。可改用 PDF 或 Word 文档，效果一致。",
        if last_error.is_empty() {
            "Edge 未产出图片"
        } else {
            last_error.as_str()
        }
    ))
}

#[cfg(not(windows))]
fn run_edge_screenshot(
    _html_path: &Path,
    _png_path: &Path,
    _width: u32,
    _height: u32,
    _scale: f64,
) -> Result<(), String> {
    Err("图片导出仅在 Windows 上可用".to_string())
}

/// 把同一份打印页渲染成 PNG：页面本身不带分页线，所以出来的是一张完整长图。
fn export_image(html: &str, spec: &ImageSpec, target: &Path) -> Result<(), String> {
    let (width, height, scale) = image_geometry(spec)?;
    let html_path = std::env::temp_dir().join(format!(
        "convo-goods-img-{}-{}.html",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_millis())
            .unwrap_or(0)
    ));
    fs::write(&html_path, html.as_bytes()).map_err(|error| format!("无法写入临时页面：{}", error))?;
    let result = run_edge_screenshot(&html_path, target, width, height, scale);
    let _ = fs::remove_file(&html_path);
    result
}

/// 与 PDF 相同的临时页面套路：写 HTML → 交给 Edge → 清掉临时文件。
fn export_pdf(html: &str, target: &Path) -> Result<(), String> {
    let html_path = std::env::temp_dir().join(format!(
        "convo-goods-{}-{}.html",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_millis())
            .unwrap_or(0)
    ));
    fs::write(&html_path, html.as_bytes()).map_err(|error| format!("无法写入临时页面：{}", error))?;
    let result = run_edge(&html_path, target);
    let _ = fs::remove_file(&html_path);
    result
}

// ---------------------------------------------------------------- 打开

#[cfg(windows)]
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: isize,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show_cmd: i32,
    ) -> isize;
}

#[cfg(windows)]
fn open_with_default(path: &Path) -> bool {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStrExt;

    let wide = |value: &str| -> Vec<u16> {
        OsString::from(value)
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let operation = wide("open");
    let file = wide(&path.to_string_lossy());
    let result = unsafe {
        ShellExecuteW(
            0,
            operation.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    result as usize > 32
}

#[cfg(not(windows))]
fn open_with_default(_path: &Path) -> bool {
    false
}

/// 界面里「保存位置」输入框的默认值。
#[tauri::command]
pub fn goods_default_output_dir() -> Result<String, String> {
    Ok(output_dir()?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn export_goods_list(request: GoodsExportRequest) -> Result<GoodsExportResult, String> {
    if request.docx.sections.is_empty() {
        return Err("清单为空，没有可导出的内容。".to_string());
    }
    let dir = resolve_output_dir(request.output_dir.as_deref())?;
    let directory = dir.to_string_lossy().into_owned();

    match request.format.as_str() {
        "pdf" => {
            let target = unique_target(&dir, &request.file_name);
            export_pdf(&request.html, &target)?;
            let bytes = fs::metadata(&target).map(|meta| meta.len()).unwrap_or(0);
            let opened = open_with_default(&target);
            Ok(GoodsExportResult {
                path: target.to_string_lossy().into_owned(),
                directory: directory.clone(),
                file_name: target
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                format: "pdf".to_string(),
                bytes,
                opened,
            })
        }
        "docx" => {
            let target = unique_target(&dir, &request.file_name);
            let bytes = build_docx(&request.docx);
            fs::write(&target, &bytes).map_err(|error| format!("无法写入文档：{}", error))?;
            let opened = open_with_default(&target);
            Ok(GoodsExportResult {
                path: target.to_string_lossy().into_owned(),
                directory: directory.clone(),
                file_name: target
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                format: "docx".to_string(),
                bytes: bytes.len() as u64,
                opened,
            })
        }
        "image" | "png" => {
            let spec = request
                .image
                .as_ref()
                .ok_or_else(|| "缺少图片尺寸信息，无法生成图片。".to_string())?;
            let target = unique_target(&dir, &request.file_name);
            export_image(&request.html, spec, &target)?;
            let bytes = fs::metadata(&target).map(|meta| meta.len()).unwrap_or(0);
            let opened = open_with_default(&target);
            Ok(GoodsExportResult {
                path: target.to_string_lossy().into_owned(),
                directory: directory.clone(),
                file_name: target
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                format: "png".to_string(),
                bytes,
                opened,
            })
        }
        other => Err(format!("不支持的导出格式：{}", other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model() -> GoodsDocxModel {
        GoodsDocxModel {
            page: PageSize {
                width_mm: 210.0,
                height_mm: 297.0,
            },
            margin_mm: 15.0,
            columns: 2,
            font_name: "微软雅黑".to_string(),
            font_size_pt: 11.0,
            title_size_pt: 16.0,
            remark_size_pt: 9.0,
            line_height: 1.6,
            title_align: "center".to_string(),
            show_remark: true,
            page_break_per_list: false,
            print_side: "single".to_string(),
            column_groups: vec![],
            sections: vec![GoodsSection {
                title: "川香阁火锅-李总".to_string(),
                title_runs: Vec::new(),
                remark: "送货地址：后厨收货口".to_string(),
                items: vec![
                    GoodsItem {
                        runs: vec![
                            GoodsRun {
                                text: "红花椒".to_string(),
                                size_pt: None,
                                color: None,
                                bold: Some(true),
                                italic: None,
                            },
                            GoodsRun {
                                text: " ".to_string(),
                                size_pt: None,
                                color: None,
                                bold: None,
                                italic: None,
                            },
                            GoodsRun {
                                text: "5 斤".to_string(),
                                size_pt: Some(10.0),
                                color: Some("#B91C1C".to_string()),
                                bold: None,
                                italic: None,
                            },
                        ],
                    },
                    GoodsItem {
                        runs: vec![
                            GoodsRun {
                                text: "二荆条干辣椒段 8 斤".to_string(),
                                size_pt: None,
                                color: None,
                                bold: None,
                                italic: None,
                            },
                        ],
                    },
                ],
                title_size_pt: None,
                title_color: None,
                line_height: None,
                column_index: None,
            }],
        }
    }

    #[test]
    fn document_xml_keeps_text_and_layout() {
        let xml = build_document_xml(&model());
        assert!(xml.contains("川香阁火锅-李总"));
        assert!(xml.contains("红花椒"));
        assert!(xml.contains("5 斤"));
        assert!(!xml.contains("<w:tab"));
        // 没有 column_groups 时是单列：不打印卡片边框，也不再用报纸式 w:cols。
        assert!(!xml.contains("<w:tbl>"));
        assert!(!xml.contains("w:num=\"2\""));
        assert!(xml.contains("<w:cols w:space=\"425\"/>"));
        // 210mm - 30mm = 180mm ≈ 10205 twips
        assert!(xml.contains("w:w=\"11906\""));
    }

    #[test]
    fn document_xml_keeps_run_styles() {
        let xml = build_document_xml(&model());
        // 第二个 run 是数量：10pt（20 半点）且带红色
        assert!(xml.contains("w:val=\"20\""));
        assert!(xml.contains("w:val=\"B91C1C\""));
        // 第一个 run 加粗
        assert!(xml.contains("<w:b/>"));
    }

    #[test]
    fn document_xml_keeps_cards_together() {
        let xml = build_document_xml(&model());
        assert!(xml.contains("<w:keepNext/>"));
        assert!(xml.contains("<w:keepLines/>"));
    }

    #[test]
    fn document_xml_escapes_user_text() {
        let mut data = model();
        data.sections[0].title = "A&B <店>".to_string();
        let xml = build_document_xml(&data);
        assert!(xml.contains("A&amp;B &lt;店&gt;"));
        assert!(!xml.contains("<店>"));
    }

    #[test]
    fn zip_has_local_and_central_directory() {
        let bytes = build_zip(&[("a.txt".to_string(), b"hello".to_vec())]);
        assert_eq!(&bytes[0..4], &[0x50, 0x4b, 0x03, 0x04]);
        assert!(bytes.windows(4).any(|window| window == [0x50, 0x4b, 0x01, 0x02]));
        assert!(bytes.windows(4).any(|window| window == [0x50, 0x4b, 0x05, 0x06]));
    }

    #[test]
    fn docx_contains_required_parts() {
        let bytes = build_docx(&model());
        let text = String::from_utf8_lossy(&bytes).into_owned();
        assert!(text.contains("[Content_Types].xml"));
        assert!(text.contains("word/document.xml"));
        assert!(text.contains("word/styles.xml"));
    }

    #[test]
    fn docx_has_no_media_parts_when_there_are_no_images() {
        let text = String::from_utf8_lossy(&build_docx(&model())).into_owned();
        assert!(!text.contains("word/media/"));
        assert!(!text.contains("<w:drawing>"));
    }

    #[test]
    fn image_geometry_keeps_hd_scale() {
        let spec = ImageSpec {
            width_px: 793.7,
            height_px: 1122.5,
            scale: 2.0,
        };
        let (width, height, scale) = image_geometry(&spec).unwrap();
        assert_eq!((width, height), (794, 1123));
        assert_eq!(scale, 2.0);
    }

    #[test]
    fn image_geometry_rejects_overly_tall_sheet() {
        let spec = ImageSpec {
            width_px: 794.0,
            height_px: 20_000.0,
            scale: 2.0,
        };
        let error = image_geometry(&spec).unwrap_err();
        assert!(error.contains("PDF") || error.contains("Word"));
    }

    #[test]
    fn image_geometry_falls_back_to_normal_scale() {
        let spec = ImageSpec {
            width_px: 794.0,
            height_px: 800.0,
            scale: 1.0,
        };
        assert_eq!(image_geometry(&spec).unwrap().2, 1.0);
    }

    #[test]
    fn title_runs_color_only_the_selected_part() {
        let mut data = model();
        data.sections[0].title_runs = vec![
            GoodsRun {
                text: "川香阁".to_string(),
                size_pt: None,
                color: Some("#B91C1C".to_string()),
                bold: Some(true),
                italic: None,
            },
            GoodsRun {
                text: "火锅-李总".to_string(),
                size_pt: None,
                color: None,
                bold: None,
                italic: None,
            },
        ];
        let xml = build_document_xml(&data);
        assert!(xml.contains("B91C1C"));
        assert!(xml.contains("川香阁"));
        assert!(xml.contains("火锅-李总"));
        // 后半段没改色：不写 w:color，交给 Word 默认色。
        // 模型里「5 斤」本来就带这个红色，所以全文恰好两处。
        assert_eq!(xml.matches("w:color w:val=\"B91C1C\"").count(), 2);
    }

    #[test]
    fn duplex_adds_gutter_and_blank_back() {
        let mut data = model();
        data.print_side = "double".to_string();
        let bytes = build_docx(&data);
        let text = String::from_utf8_lossy(&bytes).into_owned();
        assert!(text.contains("word/settings.xml"));
        assert!(text.contains("mirrorMargins"));
        let xml = build_document_xml(&data);
        assert!(xml.contains("w:gutter=\"340\""));
        // 一份清单只有一个正面段，末尾补一个分页符得到空白背面。
        assert_eq!(xml.matches("w:type=\"page\"").count(), 1);
    }

    #[test]
    fn single_sided_has_no_gutter() {
        let xml = build_document_xml(&model());
        assert!(xml.contains("w:gutter=\"0\""));
    }

    #[test]
    fn column_groups_render_as_borderless_table() {
        let mut data = model();
        data.column_groups = vec![vec!["card_a".to_string()], vec!["card_b".to_string()]];
        data.sections.push(GoodsSection {
            title: "邻里小卖部-孙老板".to_string(),
            title_runs: Vec::new(),
            remark: String::new(),
            items: vec![GoodsItem {
                runs: vec![GoodsRun {
                    text: "酱油 1 箱".to_string(),
                    size_pt: None,
                    color: None,
                    bold: None,
                    italic: None,
                }],
            }],
            title_size_pt: None,
            title_color: None,
            line_height: None,
            column_index: Some(1),
        });
        let xml = build_document_xml(&data);
        assert!(xml.contains("<w:tbl>"));
        assert_eq!(xml.matches("<w:gridCol").count(), 2);
        assert_eq!(xml.matches("<w:tc>").count(), 2);
        assert!(xml.contains("邻里小卖部-孙老板"));
        // 不用报纸式分栏，也不用空段落制造栏间空白。
        assert!(!xml.contains("w:num=\"2\""));
        assert!(!xml.contains("w:t xml:space=\"preserve\"></w:t>"));
        assert!(!xml.contains("<w:tblBorders><w:top w:val=\"single\""));
    }

    #[test]
    fn settings_declare_modern_compatibility() {
        let xml = build_settings_xml(&model());
        assert!(xml.contains("compatibilityMode"));
        assert!(xml.contains("w:val=\"15\""));
        assert!(!xml.contains("mirrorMargins"));
        let text = String::from_utf8_lossy(&build_docx(&model())).into_owned();
        assert!(text.contains("word/settings.xml"));
    }

    #[test]
    fn file_url_encodes_chinese() {
        let url = file_url(Path::new(r"C:\Users\测试\清单.html"));
        assert!(url.starts_with("file:///C:/"));
        assert!(url.contains("%E6%B5%8B"));
        assert!(!url.contains(' '));
    }
}
