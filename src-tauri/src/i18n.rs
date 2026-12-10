//! 壳层文案的本地化（中文 / 英文）。
//!
//! # 范围
//!
//! 只覆盖**原生壳自己渲染**的文本：应用菜单、托盘菜单与 tooltip、状态行、
//! 退出确认对话框、更新就绪通知。Harness 网页内的文案归上游（ADR-006），
//! 壳不碰；`frontend/*.html` 各页已各自按 `navigator.language` 双语，
//! 判定口径与本模块一致（`zh` 前缀 → 中文，其余 → 英文）。
//!
//! # 语言判定
//!
//! [`Lang::detect`] 读**操作系统区域**（`sys_locale::get_locale`，Linux 走
//! `LC_ALL`/`LC_MESSAGES`/`LANG`，Windows 走 `GetUserDefaultLocaleName`，
//! macOS 走 `CFLocaleCopyPreferredLanguages`），取首个 `zh` 前缀判中文。
//! 判定在 `lib.rs` setup 里做**一次**并 `manage` 进应用状态——运行期改系统
//! 语言不热切换（重启生效），避免菜单建到一半语言变掉。
//!
//! # 为什么是静态双语表而不是 i18n 框架
//!
//! 文案总量 ~40 条、只有两种语言、且全部编译期已知。引入 fluent/gettext
//! 意味着运行时资源加载与新的失败路径（文件缺失/解析失败），而这里的
//! 每一条都能在无 GUI 单测里穷举断言（INV-6 同款取向）。

/// 壳层文案语言。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Lang {
    /// 英文（默认；OS 区域取不到或非中文时）。
    #[default]
    En,
    /// 简体中文（OS 区域以 `zh` 开头）。
    Zh,
}

impl Lang {
    /// 按 OS 区域判定。取不到区域时回落英文——文案是辅助信息，
    /// 不能因为读区域失败而中断启动。
    pub fn detect() -> Self {
        Self::from_locale(sys_locale::get_locale().as_deref())
    }

    /// 纯函数：区域字符串 → 语言。`zh`、`zh-CN`、`zh-Hans-CN`、`ZH_TW` 都算中文
    /// （繁体用户读简体菜单文案仍优于英文；后续若做繁体再细分）。
    pub fn from_locale(locale: Option<&str>) -> Self {
        match locale {
            Some(tag) if tag.to_ascii_lowercase().starts_with("zh") => Self::Zh,
            _ => Self::En,
        }
    }

    /// 取双语文案的当前语言侧。
    pub fn pick(self, zh: &'static str, en: &'static str) -> &'static str {
        match self {
            Self::Zh => zh,
            Self::En => en,
        }
    }
}

/// 从应用状态取语言；状态未就绪（setup 早期 / 无窗口测试环境）回落英文。
pub fn of<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Lang {
    use tauri::Manager;
    app.try_state::<Lang>()
        .map(|lang| *lang)
        .unwrap_or_default()
}

/// 应用菜单三个子菜单的标题。
pub fn submenu_titles(lang: Lang) -> (&'static str, &'static str, &'static str) {
    // 「Harness」「DSH Desktop」是产品名，不译（与窗口标题/品牌一致）。
    ("DSH Desktop", "Harness", lang.pick("手机", "Phone"))
}

/// 菜单项 id → 文案。**唯一产地**：应用菜单（`menu.rs`）与托盘菜单（`tray.rs`）
/// 都从这里取——同一 id 在两处必须同文案，否则「托盘里的重启」与「菜单栏里的
/// 重启」看起来是两个功能。
///
/// 返回 `None` 的 id（状态行等）文案由各自的状态函数生成，不走本表。
pub fn item_label(lang: Lang, id: &str) -> Option<&'static str> {
    use crate::menu::*;
    Some(match id {
        MENU_ID_HARNESS_RESTART => lang.pick("重启 Harness", "Restart Harness"),
        MENU_ID_HARNESS_SAFE_MODE => lang.pick("以安全模式重启", "Restart in Safe Mode"),
        MENU_ID_HARNESS_NORMAL_MODE => lang.pick("以普通模式重启", "Restart in Normal Mode"),
        MENU_ID_HARNESS_VIEW_LOG => lang.pick("查看日志…", "View Logs…"),
        MENU_ID_HARNESS_REVEAL_LOGS => lang.pick("打开日志文件夹", "Reveal Log Folder"),
        MENU_ID_HARNESS_EXPORT_DIAGNOSTICS => lang.pick("导出诊断包…", "Export Diagnostics…"),
        MENU_ID_MOBILE_PAIR => lang.pick("手机配对（局域网）…", "Phone Pairing (LAN)…"),
        MENU_ID_MOBILE_STOP => lang.pick("停止手机桥", "Stop Phone Bridge"),
        MENU_ID_UPDATES_CHECK => lang.pick("检查更新…", "Check for Updates…"),
        MENU_ID_FEEDBACK_OPEN => lang.pick("发送反馈…", "Send Feedback…"),
        MENU_ID_DEVTOOLS_TOGGLE => lang.pick("切换开发者工具", "Toggle Developer Tools"),
        // B2：菜单项文案按**当前状态**动态替换（见 menu.rs 的 autostart 分支），
        // 本条是构建菜单时的初始基线（默认关）。
        MENU_ID_APP_AUTOSTART => lang.pick("开机自启动：关", "Launch at Login: Off"),
        MENU_ID_APP_QUIT => lang.pick("退出 DSH Desktop", "Quit DSH Desktop"),
        crate::tray::TRAY_SHOW_ID => lang.pick("显示主窗口", "Show Window"),
        _ => return None,
    })
}

/// 托盘「更新就绪」状态行（`ready = false` 时为空串 = 视觉隐藏）。
pub fn update_ready_label(lang: Lang, ready: bool) -> &'static str {
    if ready {
        lang.pick(
            "更新：已就绪 — 重启后安装",
            "Update: ready — restart to install",
        )
    } else {
        ""
    }
}

/// 更新就绪系统通知的标题与正文。
pub fn update_notification(lang: Lang, version: &str) -> (&'static str, String) {
    (
        lang.pick("更新已就绪", "Update ready"),
        match lang {
            Lang::Zh => format!("版本 {version} 已就绪，重启后安装。"),
            Lang::En => format!("Version {version} is ready. Restart to install."),
        },
    )
}

/// 退出确认对话框标题。
pub fn quit_dialog_title(lang: Lang) -> &'static str {
    lang.pick("退出 DSH Desktop？", "Quit DSH Desktop?")
}

/// 退出确认正文：有 N 个会话在跑。文案必须随会话数变化（N=0 走 [`quit_prompt_unknown`]）。
pub fn quit_prompt_running(lang: Lang, sessions: usize) -> String {
    match lang {
        Lang::Zh => format!(
            "Harness 中仍有 {sessions} 个会话在运行，退出会停止它们。\n\n\
             选择「确定」仍要退出，或「取消」返回。"
        ),
        Lang::En => format!(
            "{sessions} session(s) are still running in Harness. Quitting stops them.\n\n\
             Choose \"Quit\" to stop anyway, or \"Cancel\" to go back."
        ),
    }
}

/// 退出确认正文：探测不出会话清单（宁可多问一次，也不在未知时静默停机）。
pub fn quit_prompt_unknown(lang: Lang) -> &'static str {
    lang.pick(
        "Harness 仍在运行，但壳层读不到它的会话清单——可能有任务正在进行。\n\n\
         选择「确定」仍要退出，或「取消」返回查看。",
        "Harness is still running, but the shell could not read its session \
         list — some work may be in progress.\n\nChoose \"Quit\" to stop anyway, or \"Cancel\" to \
         go back and check.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 区域判定：zh 全家族 → 中文；其余与缺失 → 英文。大小写不敏感。
    #[test]
    fn locale_detection_covers_zh_family_and_falls_back() {
        for tag in ["zh", "zh-CN", "zh-Hans-CN", "zh_TW", "ZH-Hant", "zh-SG"] {
            assert_eq!(Lang::from_locale(Some(tag)), Lang::Zh, "{tag}");
        }
        for tag in ["en-US", "ja-JP", "de", "fr-FR", ""] {
            assert_eq!(Lang::from_locale(Some(tag)), Lang::En, "{tag}");
        }
        assert_eq!(Lang::from_locale(None), Lang::En);
    }

    /// 每个菜单 id 在两种语言下都有文案，且中文侧确实含 CJK 字符、
    /// 英文侧不含——防「表里加了 id 却把两侧写成同一句英文」。
    #[test]
    fn every_menu_id_has_distinct_bilingual_labels() {
        let ids = [
            crate::menu::MENU_ID_HARNESS_RESTART,
            crate::menu::MENU_ID_HARNESS_SAFE_MODE,
            crate::menu::MENU_ID_HARNESS_NORMAL_MODE,
            crate::menu::MENU_ID_HARNESS_VIEW_LOG,
            crate::menu::MENU_ID_HARNESS_REVEAL_LOGS,
            crate::menu::MENU_ID_HARNESS_EXPORT_DIAGNOSTICS,
            crate::menu::MENU_ID_MOBILE_PAIR,
            crate::menu::MENU_ID_MOBILE_STOP,
            crate::menu::MENU_ID_UPDATES_CHECK,
            crate::menu::MENU_ID_FEEDBACK_OPEN,
            crate::menu::MENU_ID_DEVTOOLS_TOGGLE,
            crate::menu::MENU_ID_APP_AUTOSTART,
            crate::menu::MENU_ID_APP_QUIT,
            crate::tray::TRAY_SHOW_ID,
        ];
        for id in ids {
            let zh = item_label(Lang::Zh, id).unwrap_or_else(|| panic!("{id} 缺中文文案"));
            let en = item_label(Lang::En, id).unwrap_or_else(|| panic!("{id} 缺英文文案"));
            assert_ne!(zh, en, "{id} 两侧文案相同");
            assert!(
                zh.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
                "{id}: {zh}"
            );
            assert!(
                !en.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
                "{id}: {en}"
            );
        }
        // 状态行 id 不走本表（文案由状态函数生成）。
        assert_eq!(item_label(Lang::Zh, crate::menu::MOBILE_STATUS_ID), None);
        assert_eq!(item_label(Lang::Zh, "no-such-id"), None);
    }

    /// 退出文案：会话数必须真的进正文；N=0 不得出现「0 个会话」。
    #[test]
    fn quit_prompts_track_session_count_in_both_languages() {
        for lang in [Lang::Zh, Lang::En] {
            let one = quit_prompt_running(lang, 1);
            let many = quit_prompt_running(lang, 3);
            assert!(one.contains('1'), "{one}");
            assert!(many.contains('3'), "{many}");
            assert_ne!(one, many);
            assert!(!quit_prompt_unknown(lang).is_empty());
            assert!(!quit_dialog_title(lang).is_empty());
        }
    }

    /// 更新通知：版本号必须出现在正文里；隐藏态文案为空串。
    #[test]
    fn update_texts_carry_version_and_hide_when_not_ready() {
        for lang in [Lang::Zh, Lang::En] {
            let (title, body) = update_notification(lang, "9.9.9");
            assert!(!title.is_empty());
            assert!(body.contains("9.9.9"), "{body}");
            assert!(!update_ready_label(lang, true).is_empty());
            assert_eq!(update_ready_label(lang, false), "");
        }
    }
}
