//! 开机自启动（批次 0.2-B2）。
//!
//! # 取舍
//!
//! | 决策 | 取值 | 理由 |
//! |------|------|------|
//! | 默认状态 | **关** | dev-plan B2 的规格就是「默认关」：自启动是用户显式选择，不是安装默认。插件本身注册时零副作用（`auto_launch` 只在 `enable()` 时写系统项），因此「默认关」不需要任何额外开关逻辑 |
//! | 入口 | 应用菜单一个切换项 | 属应用级偏好，不属 Harness 生命周期；托盘二级菜单里塞设置项会挤占常驻操作面 |
//! | 调用面 | **Rust 直调** [`ManagerExt::autolaunch`] | 插件的 JS 命令（`enable` / `disable` / `is_enabled`）需要在 capability 里放行 `autostart:default`——本地页并不需要它们，放进 capability 就是白送攻击面。Rust 侧直调管理器不经过 IPC 白名单，命令面保持收紧（INV-2 同一取向） |
//! | macOS 启动方式 | 插件默认（LaunchAgent） | AppleScript 方式需要「系统事件」的辅助服务授权，LaunchAgent 静默可靠；本仓不做差异化 |
//!
//! # 失败纪律
//!
//! 注册失败**只落日志与菜单回执**，不上抛：自启动是便利设施，缺了它应用照样
//! 可用（与托盘创建失败不阻断启动是同一取向）。

use tauri_plugin_autostart::ManagerExt;

use crate::i18n::Lang;
use crate::menu::MENU_ID_APP_AUTOSTART;

/// 自启动项的文案：**按当前状态渲染**，菜单上直接写明「开/关」——
/// 一个只有「开机自启动」四个字的切换项，用户无法从菜单本身读出当前状态。
pub fn toggle_label(lang: Lang, enabled: bool) -> &'static str {
    match lang {
        Lang::Zh => {
            if enabled {
                "开机自启动：开（点击关闭）"
            } else {
                "开机自启动：关（点击开启）"
            }
        }
        Lang::En => {
            if enabled {
                "Launch at Login: On (click to turn off)"
            } else {
                "Launch at Login: Off (click to turn on)"
            }
        }
    }
}

/// 当前是否已注册自启动。
///
/// 查询失败按「未注册」处理：菜单文案写「关」不会导致任何错误动作——
/// 用户点它，处理器会再次尝试 `enable` 并以**真实结果**回执。
pub fn is_enabled<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// 处理菜单点击：切换注册状态，成功后**同步改写菜单项文案**。
///
/// 失败给系统级提示走 log（托盘/菜单是常驻面，模态弹窗反而打扰）；
/// 状态查询与切换都直调插件管理器，不经过 IPC。
pub async fn toggle<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let manager = app.autolaunch();
    let currently = manager.is_enabled().unwrap_or(false);
    let result = if currently {
        manager.disable()
    } else {
        manager.enable()
    };
    let lang = crate::i18n::of(app);
    match result {
        Ok(()) => {
            log::info!("autostart toggled to {}", !currently);
            set_menu_label(app, lang, !currently);
        }
        Err(error) => {
            log::error!("cannot toggle autostart: {error}");
            // 动作失败：菜单文案按**查询**结果重写（可能没变），让下一次打开
            // 菜单时显示的仍是真实状态，而不是上一轮点击留下的承诺。
            set_menu_label(app, lang, manager.is_enabled().unwrap_or(false));
        }
    }
}

/// 把应用菜单里的自启动项改写为给定状态的文案。
///
/// 定位路径：根菜单 → `APP_SUBMENU_ID` 子菜单 → 自启动项。**两级 get**，因为
/// `Menu::get` 只查**直接子项**、不递归（qodo #39-13：单级 get 在子菜单里
/// 永远查 None，文案死在构建时的初始值上）。找不到菜单 / 菜单项时静默返回：
/// 菜单是**可达性**问题，不是状态问题——菜单缺失时切换动作本身已经完成
/// 或已失败并记日志。
///
/// # 线程约束（与 `refresh_status` 同一纪律）
///
/// `MenuItem::set_text` 内部经 `run_on_main_thread` 自派发：主线程调用时
/// 内联执行，工作线程调用时投递事件，两条路都不死锁（`tray.rs` 的「调用约束」
/// 有源码级考证）。调用点（`handle_menu_event` 的 spawn 任务）在工作线程上，
/// 直接调用即可——此前包了一层 `run_on_main_thread` 是冗余跳板（qodo 复核 #5）。
fn set_menu_label<R: tauri::Runtime>(app: &tauri::AppHandle<R>, lang: Lang, enabled: bool) {
    let Some(item) = app
        .menu()
        .and_then(|menu| menu.get(crate::menu::APP_SUBMENU_ID))
        .and_then(|entry| entry.as_submenu().cloned())
        .and_then(|submenu| submenu.get(MENU_ID_APP_AUTOSTART))
        .and_then(|entry| entry.as_menuitem().cloned())
    else {
        return;
    };
    if let Err(error) = item.set_text(toggle_label(lang, enabled)) {
        // 文案没跟上不该打断任何真实动作——切换本身已在调用方完成或已记日志。
        log::warn!("cannot update the autostart menu label: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::toggle_label;
    use crate::i18n::Lang;

    /// 两种状态、两种语言的四格文案必须互不相同——「开」与「关」长得一样，
    /// 用户就永远读不出当前状态（这正是本函数存在的理由）。
    #[test]
    fn labels_distinguish_state_and_language() {
        let zh_on = toggle_label(Lang::Zh, true);
        let zh_off = toggle_label(Lang::Zh, false);
        let en_on = toggle_label(Lang::En, true);
        let en_off = toggle_label(Lang::En, false);
        assert_ne!(zh_on, zh_off);
        assert_ne!(en_on, en_off);
        assert_ne!(zh_on, en_on);
        assert!(zh_on.contains('开'));
        assert!(zh_off.contains('关'));
        assert!(en_on.contains("On"));
        assert!(en_off.contains("Off"));
    }
}
