//! 更新失败的归因判据：**阶段是主判据**，错误文本只做阶段内细分。
//!
//! # 为什么这段判据住在无头 crate，而不是 `src-tauri/src/update.rs`
//!
//! 与 [`crate::install`] 同一条理由（`AGENTS.md` §3 的分流判据）：这里是**纯逻辑**
//! ——输入是「当前阶段 + 错误文本」，输出是一个枚举与一个稳定错误码，不碰任何
//! Tauri 类型。留在壳层的代价是**本地无法证伪**：本机 GNU 工具链下 `src-tauri`
//! 的测试二进制加载即 `STATUS_ENTRYPOINT_NOT_FOUND`
//! （`docs/incidents/local-toolchain-limits.md`），而这张表恰恰是 CD05 / CD06 的
//! 全部内容——判据本身跑不起来，「修好了」就只能靠嘴说。
//!
//! 壳层只负责把阶段推对（`UpdateStage` 的原子量、`on_download_finish` 回调），
//! 归因表在这里可被 `cargo test -p dsh-host` 完整覆盖（INV-6）。
//!
//! # 这张表要解决的问题
//!
//! 旧实现用 `percent >= 100` 推断「失败发生在安装还是下载」。它依赖两个前提：
//! ① 进度百分比真被写回状态；② 上游「下载完立刻安装」与百分比涨到 100 同步。
//! 前提 ① 在旧代码里**根本不成立**——进度回调只 `emit` 事件、从不写
//! `self.status`，于是 `percent` 恒为开头写入的 `Some(0.0)`，判定分支永假
//! ⇒ `E1007`（安装失败）成了死码，所有安装失败都被报成下载网络失败（`E1006`）。
//!
//! 改法是让「现在在哪一步」成为显式状态（[`UpdateStage`]），失败时读阶段。
//!
//! # 阶段边界与上游实现的对齐依据
//!
//! 全部对应 tauri-plugin-updater **2.13.0** 的源码位置（`updater.rs`）：
//!
//! | 事实 | 位置 |
//! |------|------|
//! | `download_and_install` 的实现就是 `download(...)` + `install(bytes)` | `:864-871` |
//! | `on_download_finish()` 在**验签之前**触发 | `:835` → `:837` |
//! | `verify_signature` 的失败面只有签名类错误（`MissingSignedVersion` / `SignedVersionMismatch` / `Signature*`） | `:1634`、`error.rs:63,110,120` |
//! | Windows 的 `install_inner` 启动安装器后 `std::process::exit(0)` | `:972` |
//!
//! 最后一条意味着：Windows 上「安装成功」的分支通常**不可达**，可观测的只有
//! 「安装失败」这一面——这正是需要 `E1007` 的原因。

use crate::contracts::{codes, ErrorCategory};

/// 更新流程的当前阶段：失败归因的**主判据**（内部账目，不进 wire）。
///
/// 壳层用 `AtomicU8` 承载它（进度回调是同步闭包，里面 `.await` 不了），
/// 因此这里 `#[repr(u8)]` 并配 [`UpdateStage::from_u8`] 做往返。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum UpdateStage {
    /// 检查阶段：`check()` 开始，或 `download()` 里的前置复查。
    Checking = 0,
    /// 传输阶段：字节还没走完。
    Downloading = 1,
    /// 验签阶段：字节已收完、正在校验签名（上游 `on_download_finish` 之后）。
    Verifying = 2,
    /// 安装阶段：字节已到位且已验签，正在交给安装器。
    Installing = 3,
    /// 重启阶段：用户确认安装，进程即将被替换。
    Restarting = 4,
    /// 终态：检查正常结束，或下载与安装都成功。
    Completed = 5,
    // 显式写死判别值（不依赖声明顺序），`from_u8` 的字面量与之一一对应。
}

impl UpdateStage {
    /// 写进 journal 与运行日志的稳定阶段名。
    ///
    /// 刻意保持 `check` / `download` 两个旧词形不变：诊断包里已有按它们检索的
    /// 习惯，换词形等于让历史日志失去可比性。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Checking => "check",
            Self::Downloading => "download",
            Self::Verifying => "verify",
            Self::Installing => "install",
            Self::Restarting => "restart",
            Self::Completed => "completed",
        }
    }

    /// 从原子量还原阶段。
    ///
    /// 越界值收敛到 [`UpdateStage::Completed`]：宁可少报一个失败阶段，也不要
    /// 让一个坏掉的原子量把「安装失败」错位成「下载失败」——那正是本次修复的
    /// 原始缺陷形态。
    pub fn from_u8(raw: u8) -> Self {
        match raw {
            0 => Self::Checking,
            1 => Self::Downloading,
            2 => Self::Verifying,
            3 => Self::Installing,
            4 => Self::Restarting,
            _ => Self::Completed,
        }
    }
}

/// 稳定错误码 + 类别：让页面**分派**而不是匹配字符串。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateFailure {
    /// 检查失败且可归因到网络。
    CheckNetwork,
    /// 下载失败且可归因到网络。
    DownloadNetwork,
    /// 安装（重启交接）失败。
    Install,
    /// 签名 / 校验和被拒：不可重试。
    SignatureRejected,
    /// 未细分（分类尽力而为，失败不至丢失原消息）。
    Other,
}

impl UpdateFailure {
    /// 由上游错误文本推断失败类别。
    ///
    /// 只做**保守**匹配：命中的关键词都是网络/传输层的确定性信号。推断不出就归
    /// `Other`——宁可少分类，也不要把「证书不匹配」说成「网络问题」。
    ///
    /// ⚠️ 单用这一个函数不足以归因（它不知道失败发生在哪一步），除非你**只想**
    /// 知道文本像不像网络问题。给失败归类请用 [`UpdateFailure::classify_at`]。
    pub fn classify(error: impl std::fmt::Display) -> Self {
        let text = error.to_string().to_ascii_lowercase();
        if text.contains("signature")
            || text.contains("checksum")
            || text.contains("invalid key")
            || text.contains("pubkey")
        {
            return Self::SignatureRejected;
        }
        let network = [
            "timed out",
            "timeout",
            "refused",
            "unreachable",
            "connection",
            "dns",
            "resolve",
            "network",
            "tls",
            "certificate",
            "proxy",
            "could not connect",
            "error sending request",
        ]
        .iter()
        .any(|hint| text.contains(hint));
        if network {
            Self::CheckNetwork
        } else {
            Self::Other
        }
    }

    /// 由「当前阶段 + 错误文本」共同推断失败类别。
    ///
    /// # 为什么不能只看错误文本
    ///
    /// 同一段文本在不同阶段的含义不同：`signature` 出现在**检查**阶段多为
    /// 公钥/端点配置问题（换配置还能好），出现在**验签**阶段则是「这个包没过」
    /// ——后者不可重试（`E1008` 的语义）。反过来，安装失败的文本往往只写
    /// `failed to install`，按文本分类会掉进 `Other`（`E1003`），把「装不上」
    /// 说成「更新器不可用」。
    pub fn classify_at(stage: UpdateStage, error: impl std::fmt::Display) -> Self {
        let hint = Self::classify(&error);
        // 阶段内细分会用到原文本（小写）；`classify` 已消费过一份，这里再取一份。
        let text = error.to_string().to_ascii_lowercase();
        match stage {
            // 检查阶段：签名类不可重试；网络类可重试；其余不猜。
            UpdateStage::Checking => match hint {
                Self::SignatureRejected => Self::SignatureRejected,
                Self::CheckNetwork => Self::CheckNetwork,
                _ => Self::Other,
            },
            // 传输阶段：默认把字节没走完当成下载问题（网络/传输）。但**磁盘满、权限、
            // 临时目录创建失败**这类是环境问题——若也报成可重试的 E1006「网络」，用户会
            // 被引导无限重试而永远看不到真正原因（磁盘/权限）。这些归环境类（E1003）。
            // 验证类文本仍报「不可重试」；真正的传输截断（eof / reset / broken pipe）保持 E1006。
            UpdateStage::Downloading => {
                const ENV_IO: [&str; 6] = [
                    "no space left",
                    "permission denied",
                    "read-only file system",
                    "failed to create temporary",
                    "temporary directory",
                    "tempdir",
                ];
                // reqwest 会把请求 URL 拼进错误文本，而 URL 的路径段可能恰好含这些词
                // （例如 `.../tempdir/update.zip`）。若对整段文本做子串匹配，就会把这个
                // **网络**失败误判成磁盘/权限类的环境问题（E1006 → E1003），页面也随之
                // 丢掉「检查网络后重试」的提示。因此先剔除 URL 令牌，只在真正的本地 I/O
                // 诊断文本上匹配这些词——真实临时目录错误里不含 `://`，不受影响。
                let diag = text
                    .split_whitespace()
                    .filter(|tok| !tok.contains("://"))
                    .collect::<Vec<_>>()
                    .join(" ");
                if ENV_IO.iter().any(|h| diag.contains(h)) {
                    Self::Other
                } else {
                    match hint {
                        Self::SignatureRejected => Self::SignatureRejected,
                        _ => Self::DownloadNetwork,
                    }
                }
            }
            // 验签阶段：`download()` 在 `on_download_finish` 之后只做
            // `verify_signature`（上游 `:835-840`），这里失败只可能是验签失败。
            UpdateStage::Verifying => Self::SignatureRejected,
            // 安装阶段：字节已到位且已验签，失败只可能是交接安装器。
            UpdateStage::Installing => Self::Install,
            // 终态与重启不发生在这个返回面；真发生了也绝不冒充网络问题。
            UpdateStage::Restarting | UpdateStage::Completed => Self::Other,
        }
    }

    /// 对应的稳定错误码。
    pub fn code(self) -> &'static str {
        match self {
            Self::CheckNetwork => codes::UPDATE_CHECK_NETWORK,
            Self::DownloadNetwork => codes::UPDATE_DOWNLOAD_NETWORK,
            Self::Install => codes::UPDATE_INSTALL_FAILED,
            Self::SignatureRejected => codes::UPDATE_SIGNATURE_REJECTED,
            Self::Other => codes::UPDATER_UNAVAILABLE,
        }
    }

    /// 对应错误族（与 `codes` 模块的族号↔类别测试一致）。
    pub fn category(self) -> ErrorCategory {
        match self {
            Self::CheckNetwork | Self::DownloadNetwork => ErrorCategory::Network,
            Self::Install | Self::SignatureRejected | Self::Other => ErrorCategory::Environment,
        }
    }

    /// 该失败是否值得让用户「重试」。
    ///
    /// 单一真相：只有网络类（检查/下载连不上）可重试；签名被拒、安装失败、未细分都
    /// 重试无用（签名类要等新版本，装不上要查环境）。页面**不要**各自匹配错误码来猜。
    ///
    /// # 示例
    ///
    /// ```
    /// use dsh_host::update_failure::UpdateFailure;
    ///
    /// assert!(UpdateFailure::CheckNetwork.retryable());
    /// assert!(UpdateFailure::DownloadNetwork.retryable());
    /// assert!(!UpdateFailure::SignatureRejected.retryable());
    /// assert!(!UpdateFailure::Install.retryable());
    /// ```
    pub fn retryable(self) -> bool {
        matches!(self, Self::CheckNetwork | Self::DownloadNetwork)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 分类必须**保守**：网络信号命中、签名问题不得说成网络、未知归 Other。
    #[test]
    fn failure_classification_is_conservative() {
        assert_eq!(
            UpdateFailure::classify("request timed out after 30s"),
            UpdateFailure::CheckNetwork
        );
        assert_eq!(
            UpdateFailure::classify("error sending request for url"),
            UpdateFailure::CheckNetwork
        );
        assert_eq!(
            UpdateFailure::classify("Could not connect to the server"),
            UpdateFailure::CheckNetwork
        );
        assert_eq!(
            UpdateFailure::classify("signature verification failed"),
            UpdateFailure::SignatureRejected
        );
        assert_eq!(
            UpdateFailure::classify("minisign checksum mismatch"),
            UpdateFailure::SignatureRejected
        );
        // 归 Other 不得声称网络问题（判据：页面不能因此误导用户「检查网络」）。
        assert_eq!(
            UpdateFailure::classify("updater not configured"),
            UpdateFailure::Other
        );
    }

    /// 阶段是失败归因的**主判据**：同一段文本在不同阶段给出不同码。
    ///
    /// 这张表就是 CD05 / CD06 的验收清单——旧实现把「安装失败」判成「下载网络
    /// 失败」（`E1006`），把「检查阶段的签名失败」判成「网络可重试」（`E1005`）。
    #[test]
    fn failure_attribution_follows_stage_not_percent() {
        // ① 检查阶段：签名类不可重试 ⇒ E1008，不是 E1005。
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Checking, "signature verification failed")
                .code(),
            codes::UPDATE_SIGNATURE_REJECTED
        );
        // ② 检查阶段：网络类仍是可重试的 E1005。
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Checking, "request timed out after 30s").code(),
            codes::UPDATE_CHECK_NETWORK
        );
        // ③ 检查阶段：不认识的失败不得硬说成网络问题（旧实现无条件说网络）。
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Checking, "updater not configured").code(),
            codes::UPDATER_UNAVAILABLE
        );
        // ④ 传输阶段：传输层错误一律 E1006。
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Downloading, "connection reset by peer").code(),
            codes::UPDATE_DOWNLOAD_NETWORK
        );
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Downloading, "unexpected end of file").code(),
            codes::UPDATE_DOWNLOAD_NETWORK
        );
        // ⑤ 安装阶段：文本里一个网络关键词都没有，仍必须是 E1007（不是 E1006）。
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Installing, "failed to install the update")
                .code(),
            codes::UPDATE_INSTALL_FAILED
        );
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Installing, "NSIS returned exit code 2").code(),
            codes::UPDATE_INSTALL_FAILED
        );
        // ⑥ 验签阶段：只可能是验签失败。
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Verifying, "signature version mismatch").code(),
            codes::UPDATE_SIGNATURE_REJECTED
        );
        // ⑦ 终态与重启没有失败面；真发生也不冒充网络问题。
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Completed, "connection reset").code(),
            codes::UPDATER_UNAVAILABLE
        );
        assert_eq!(
            UpdateFailure::classify_at(UpdateStage::Restarting, "timed out").code(),
            codes::UPDATER_UNAVAILABLE
        );
    }

    /// 六个阶段必须**各自成态**（不是只有「下载中/装完了」两态）：
    /// 阶段名不得为空、不得重复，原子量往返不得错位——错位会让安装失败
    /// 又静默报成下载失败，正是本次修复的原始缺陷。
    #[test]
    fn every_stage_round_trips_and_is_named() {
        let probes = [
            UpdateStage::Checking,
            UpdateStage::Downloading,
            UpdateStage::Verifying,
            UpdateStage::Installing,
            UpdateStage::Restarting,
            UpdateStage::Completed,
        ];
        let mut names: Vec<&str> = Vec::new();
        for stage in probes {
            assert!(!stage.as_str().is_empty(), "{stage:?} 缺阶段名");
            assert_eq!(
                UpdateStage::from_u8(stage as u8),
                stage,
                "{stage:?} 的原子量往返错位"
            );
            names.push(stage.as_str());
        }
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), probes.len(), "阶段名必须两两不同");
    }

    /// 传输阶段的磁盘/临时目录/权限失败属环境问题，不得报成可重试的网络错误 E1006；
    /// 真正的传输截断仍必须是 E1006。
    #[test]
    fn download_environment_errors_are_not_network_retry() {
        for text in [
            "No space left on device",
            "failed to create temporary directory",
            "Permission denied (os error 13)",
            "read-only file system",
        ] {
            let failure = UpdateFailure::classify_at(UpdateStage::Downloading, text);
            assert_ne!(
                failure,
                UpdateFailure::DownloadNetwork,
                "文本 {text:?} 被误判为可重试的网络下载错误"
            );
            assert_eq!(
                failure.code(),
                codes::UPDATER_UNAVAILABLE,
                "文本 {text:?} 应落到环境类错误（非网络可重试）"
            );
        }
        // URL 路径里出现 `tempdir` 字样：reqwest 会把请求 URL 拼进错误文本，这仍是
        // 网络失败（E1006），不得被当作本地临时目录环境错误（E1003）。
        assert_eq!(
            UpdateFailure::classify_at(
                UpdateStage::Downloading,
                "error sending request for url (https://cdn.example.com/tempdir/update.zip)"
            )
            .code(),
            codes::UPDATE_DOWNLOAD_NETWORK,
            "URL 中的 tempdir 路径段不得被当作本地 I/O 环境错误"
        );
        // 真正的传输截断仍是网络可重试 E1006。
        for text in [
            "connection reset by peer",
            "unexpected end of file",
            "broken pipe",
        ] {
            assert_eq!(
                UpdateFailure::classify_at(UpdateStage::Downloading, text).code(),
                codes::UPDATE_DOWNLOAD_NETWORK,
                "文本 {text:?} 应判为网络下载错误 E1006"
            );
        }
    }

    /// 验签与安装必须给出**不同**的码，否则「阶段能定位失败」无从谈起。
    #[test]
    fn verify_and_install_are_distinguishable() {
        let same_text = "signature checksum mismatch";
        assert_ne!(
            UpdateFailure::classify_at(UpdateStage::Verifying, same_text).code(),
            UpdateFailure::classify_at(UpdateStage::Installing, same_text).code(),
        );
    }

    /// 更新源故障演练（M2）：`latest.json` 缺失/404 与端点不可达必须给出**可辨识的
    /// 错误**，而不是被静默当成「没有新版本」。
    ///
    /// 为什么这条要单独钉住：`check()` 返回「无更新」和「检查失败」在旧代码里可能
    /// 都表现为「页面没变化」——用户以为已是最新，实际是根本没连上。两者的区别
    /// 必须落在**错误码**上，页面才能说清「你没有更新」还是「检查更新失败」。
    #[test]
    fn missing_release_json_is_an_error_not_silent_no_update() {
        // tauri-plugin-updater 在端点返回 404 / 非 release JSON 时的典型文本。
        for text in [
            "Could not fetch a valid release JSON from the remote",
            "unexpected http status: 404 Not Found",
            "unexpected http status: 503 Service Unavailable",
            "unexpected http status: 403 Forbidden",
            "release json is missing required field: version",
        ] {
            let failure = UpdateFailure::classify_at(UpdateStage::Checking, text);
            // 不得归成网络可重试（那不是「连不上」，是「端点给的东西不对」）。
            assert_ne!(
                failure,
                UpdateFailure::CheckNetwork,
                "文本 {text:?} 被误判为网络问题"
            );
            // 但必须是一个**错误码**，绝不冒充「没有更新」。
            assert_eq!(
                failure.code(),
                codes::UPDATER_UNAVAILABLE,
                "文本 {text:?} 必须给出可辨识错误码"
            );
            // E1003 的类别是 Environment（端点给的东西不对），不是网络。
            assert_eq!(
                failure.category(),
                ErrorCategory::Environment,
                "文本 {text:?} 的类别应为 Environment"
            );
        }
    }

    /// 重试判定只有一个来源：网络类可重试，其余不可。
    #[test]
    fn retryability_is_single_sourced() {
        assert!(UpdateFailure::CheckNetwork.retryable());
        assert!(UpdateFailure::DownloadNetwork.retryable());
        assert!(!UpdateFailure::Install.retryable());
        assert!(!UpdateFailure::SignatureRejected.retryable());
        assert!(!UpdateFailure::Other.retryable());
    }

    /// 端点不可达属于可重试的网络错误：`E1005`，与「没有更新」明确区分。
    #[test]
    fn unreachable_update_endpoint_is_retryable_network_error() {
        for text in [
            "error sending request for url (https://example.invalid/latest.json)",
            "dns error: failed to lookup address information",
            "connection refused",
            "request timed out",
        ] {
            assert_eq!(
                UpdateFailure::classify_at(UpdateStage::Checking, text).code(),
                codes::UPDATE_CHECK_NETWORK,
                "文本 {text:?} 应判为可重试的网络错误 E1005"
            );
        }
    }

    /// 错误码与类别必须与 `codes` 的族号↔类别约定一致（否则 `gate -- ipc-surface`
    /// 的族号测试会红）。
    #[test]
    fn failure_codes_stay_in_family() {
        for failure in [
            UpdateFailure::CheckNetwork,
            UpdateFailure::DownloadNetwork,
            UpdateFailure::Install,
            UpdateFailure::SignatureRejected,
            UpdateFailure::Other,
        ] {
            let code = failure.code();
            assert!(
                code.starts_with("E1"),
                "{failure:?} 的码 {code} 必须是 E1 族"
            );
        }
        assert_eq!(
            UpdateFailure::CheckNetwork.category(),
            ErrorCategory::Network
        );
        assert_eq!(
            UpdateFailure::SignatureRejected.category(),
            ErrorCategory::Environment
        );
    }
}
