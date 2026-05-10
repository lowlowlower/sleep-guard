use std::sync::{Arc, Mutex};

use chrono::{Duration, Local, Timelike};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

// ─── Data types ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Schedule {
    pub hour: u32,
    pub minute: u32,
    pub action: String,
    pub warn_minutes: u32,
    pub enabled: bool,
    pub triggered: bool,
    pub warning_sent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CountdownInfo {
    pub total_seconds: i64,
    pub hours: i64,
    pub minutes: i64,
    pub seconds: i64,
    pub is_warning: bool,
    pub action: String,
    pub enabled: bool,
    pub target_hour: u32,
    pub target_minute: u32,
}

type SharedSchedule = Arc<Mutex<Option<Schedule>>>;

// ─── Break (work-rest cycle) ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BreakConfig {
    pub interval_minutes: u32,
    pub rest_minutes: u32,
    pub enabled: bool,
    pub mode: String,           // "working" | "resting"
    pub remaining_seconds: i64, // remaining seconds in current mode
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BreakStatus {
    pub configured: bool,
    pub enabled: bool,
    pub mode: String,
    pub remaining_seconds: i64,
    pub interval_minutes: u32,
    pub rest_minutes: u32,
}

type SharedBreak = Arc<Mutex<Option<BreakConfig>>>;

// ─── Tauri commands ───────────────────────────────────────────────────────────

#[tauri::command]
fn set_schedule(
    state: State<'_, SharedSchedule>,
    hour: u32,
    minute: u32,
    action: String,
    warn_minutes: u32,
) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    *g = Some(Schedule {
        hour,
        minute,
        action,
        warn_minutes,
        enabled: true,
        triggered: false,
        warning_sent: false,
    });
    Ok(())
}

#[tauri::command]
fn cancel_schedule(state: State<'_, SharedSchedule>) -> Result<(), String> {
    *state.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
fn toggle_enable(state: State<'_, SharedSchedule>, enabled: bool) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut s) = *g {
        s.enabled = enabled;
        if enabled {
            s.triggered = false;
            s.warning_sent = false;
        }
    }
    Ok(())
}

#[tauri::command]
fn snooze(state: State<'_, SharedSchedule>, minutes: u32) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut s) = *g {
        let t = Local::now() + Duration::minutes(minutes as i64);
        s.hour = t.hour();
        s.minute = t.minute();
        s.triggered = false;
        s.warning_sent = false;
        s.enabled = true;
    }
    Ok(())
}

#[tauri::command]
fn get_schedule(state: State<'_, SharedSchedule>) -> Option<Schedule> {
    state.lock().ok()?.clone()
}

#[tauri::command]
fn set_break(
    state: State<'_, SharedBreak>,
    interval_minutes: u32,
    rest_minutes: u32,
) -> Result<(), String> {
    if interval_minutes == 0 || rest_minutes == 0 {
        return Err("interval and rest must be > 0".into());
    }
    let mut g = state.lock().map_err(|e| e.to_string())?;
    *g = Some(BreakConfig {
        interval_minutes,
        rest_minutes,
        enabled: true,
        mode: "working".into(),
        remaining_seconds: interval_minutes as i64 * 60,
    });
    Ok(())
}

#[tauri::command]
fn cancel_break(state: State<'_, SharedBreak>) -> Result<(), String> {
    *state.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
fn toggle_break(state: State<'_, SharedBreak>, enabled: bool) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut b) = *g {
        b.enabled = enabled;
    }
    Ok(())
}

#[tauri::command]
fn get_break(state: State<'_, SharedBreak>) -> Option<BreakConfig> {
    state.lock().ok()?.clone()
}

#[tauri::command]
fn end_break_now(state: State<'_, SharedBreak>) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut b) = *g {
        if b.mode == "resting" {
            b.mode = "working".into();
            b.remaining_seconds = b.interval_minutes as i64 * 60;
        }
    }
    Ok(())
}

#[tauri::command]
fn start_break_now(state: State<'_, SharedBreak>) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut b) = *g {
        b.mode = "resting".into();
        b.remaining_seconds = b.rest_minutes as i64 * 60;
        b.enabled = true;
    }
    Ok(())
}

// ─── Core logic ───────────────────────────────────────────────────────────────

fn do_action(action: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        match action {
            "lock" => {
                std::process::Command::new("rundll32.exe")
                    .arg("user32.dll,LockWorkStation")
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            "shutdown" => {
                std::process::Command::new("shutdown")
                    .args(["/s", "/t", "0"])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            "restart" => {
                std::process::Command::new("shutdown")
                    .args(["/r", "/t", "0"])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            _ => return Err(format!("unknown action: {action}")),
        }
    }
    Ok(())
}

fn calc_secs(hour: u32, minute: u32) -> i64 {
    let now = Local::now();
    let now_total =
        now.hour() as i64 * 3600 + now.minute() as i64 * 60 + now.second() as i64;
    let target = hour as i64 * 3600 + minute as i64 * 60;
    let diff = target - now_total;
    if diff < 0 { diff + 86400 } else { diff }
}

fn action_label(action: &str) -> &'static str {
    match action {
        "lock" => "锁屏",
        "shutdown" => "关机",
        "restart" => "重启",
        _ => "操作",
    }
}

fn start_ticker(app: AppHandle, state: SharedSchedule) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;

            let snap = state.lock().unwrap().clone();

            let Some(ref s) = snap else {
                let _ = app.emit("countdown", CountdownInfo {
                    total_seconds: 0, hours: 0, minutes: 0, seconds: 0,
                    is_warning: false, action: String::new(),
                    enabled: false, target_hour: 0, target_minute: 0,
                });
                continue;
            };

            let now = Local::now();
            let secs = calc_secs(s.hour, s.minute);
            let is_target = now.hour() == s.hour && now.minute() == s.minute;

            // Reset daily after action fires
            if s.triggered && !is_target {
                let mut g = state.lock().unwrap();
                if let Some(ref mut sc) = *g {
                    sc.triggered = false;
                    sc.warning_sent = false;
                }
            }

            if s.enabled {
                let warn_secs = s.warn_minutes as i64 * 60;

                // Warning notification (fires once)
                if !s.warning_sent && secs > 0 && secs <= warn_secs {
                    {
                        let mut g = state.lock().unwrap();
                        if let Some(ref mut sc) = *g { sc.warning_sent = true; }
                    }
                    let _ = app
                        .notification()
                        .builder()
                        .title("😴 睡眠守卫提醒")
                        .body(format!(
                            "{}分钟后将执行{}，请保存好工作！",
                            s.warn_minutes,
                            action_label(&s.action)
                        ))
                        .show();
                    let _ = app.emit("warning", s.warn_minutes);
                }

                // Execute at target time (fires once)
                if is_target && !s.triggered {
                    {
                        let mut g = state.lock().unwrap();
                        if let Some(ref mut sc) = *g { sc.triggered = true; }
                    }
                    let _ = do_action(&s.action);
                }
            }

            let display = if is_target && !s.triggered { 0 } else { secs };
            let is_warn = s.enabled && display > 0 && display <= s.warn_minutes as i64 * 60;

            let _ = app.emit("countdown", CountdownInfo {
                total_seconds: display,
                hours: display / 3600,
                minutes: (display % 3600) / 60,
                seconds: display % 60,
                is_warning: is_warn,
                action: s.action.clone(),
                enabled: s.enabled,
                target_hour: s.hour,
                target_minute: s.minute,
            });
        }
    });
}

fn start_break_ticker(app: AppHandle, state: SharedBreak) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;

            // Snapshot + decrement
            let mut transition: Option<&'static str> = None;
            let mut rest_minutes_now: u32 = 0;

            let snap = {
                let mut g = state.lock().unwrap();
                let Some(ref mut b) = *g else {
                    let _ = app.emit("break_status", BreakStatus {
                        configured: false,
                        enabled: false,
                        mode: "working".into(),
                        remaining_seconds: 0,
                        interval_minutes: 0,
                        rest_minutes: 0,
                    });
                    continue;
                };

                if b.enabled {
                    if b.remaining_seconds > 0 {
                        b.remaining_seconds -= 1;
                    }
                    if b.remaining_seconds == 0 {
                        if b.mode == "working" {
                            b.mode = "resting".into();
                            b.remaining_seconds = b.rest_minutes as i64 * 60;
                            transition = Some("break_start");
                            rest_minutes_now = b.rest_minutes;
                        } else {
                            b.mode = "working".into();
                            b.remaining_seconds = b.interval_minutes as i64 * 60;
                            transition = Some("break_end");
                        }
                    }
                }
                b.clone()
            };

            if let Some(ev) = transition {
                if ev == "break_start" {
                    let _ = app
                        .notification()
                        .builder()
                        .title("☕ 强制休息时间")
                        .body(format!("请离开屏幕休息 {} 分钟", rest_minutes_now))
                        .show();
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.show();
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                        let _ = w.set_always_on_top(true);
                    }
                } else if ev == "break_end" {
                    let _ = app
                        .notification()
                        .builder()
                        .title("✅ 休息结束")
                        .body("可以继续工作了")
                        .show();
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.set_always_on_top(false);
                    }
                }
                let _ = app.emit(ev, ());
            }

            let _ = app.emit("break_status", BreakStatus {
                configured: true,
                enabled: snap.enabled,
                mode: snap.mode.clone(),
                remaining_seconds: snap.remaining_seconds,
                interval_minutes: snap.interval_minutes,
                rest_minutes: snap.rest_minutes,
            });
        }
    });
}

// ─── Afternoon Protection (post-lunch dip 防护) ───────────────────────────────
//
// 检测下午连续屏幕活动，强制介入。
// 科学依据: post-lunch dip — 14:00 后前额叶燃料告罄，但用户感觉不到，
//   等到 17:00 后表现为「刷手机停不下来 / 进食冲动 / 易怒」时已晚 3 小时。
// 此机制在崩溃前 1 小时强制散步介入。

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AfternoonConfig {
    pub enabled: bool,
    pub start_hour: u32,         // 启动检测的小时（默认 16）
    pub deadline_hour: u32,      // 结束检测的小时（默认 19）
    pub max_continuous_min: u32, // 连续工作最大分钟数（默认 60）
    pub grace_seconds: u32,      // 警告后宽限秒数，超时强制锁屏（默认 300=5min）
    pub idle_threshold_sec: u32, // 视为"已休息"的 idle 阈值（默认 300=5min）
    pub action_on_timeout: String, // "lock" | "notify_only"
    pub last_break_ts: i64,      // 最后一次休息（活跃→idle 切换）时间戳
    pub triggered_at: Option<i64>, // 警告弹出时间戳（None=未触发）
    pub warned_count_today: u32, // 今天已警告次数
    pub last_warn_date: String,  // 最后警告日期 "YYYY-MM-DD"，跨日清零
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AfternoonStatus {
    pub configured: bool,
    pub enabled: bool,
    pub in_window: bool,         // 当前在 [start_hour, deadline_hour]
    pub idle_seconds: u32,       // 用户当前 idle 秒数
    pub continuous_work_min: u32, // 连续工作分钟数
    pub state: String,           // "idle" | "working" | "warning" | "grace"
    pub max_continuous_min: u32,
    pub start_hour: u32,
    pub deadline_hour: u32,
    pub warned_today: u32,
}

type SharedAfternoon = Arc<Mutex<Option<AfternoonConfig>>>;

#[tauri::command]
fn set_afternoon(
    state: State<'_, SharedAfternoon>,
    start_hour: u32,
    deadline_hour: u32,
    max_continuous_min: u32,
    grace_seconds: u32,
    action_on_timeout: String,
) -> Result<(), String> {
    if start_hour >= deadline_hour {
        return Err("start_hour 必须小于 deadline_hour".into());
    }
    if max_continuous_min == 0 {
        return Err("max_continuous_min 必须 > 0".into());
    }
    let mut g = state.lock().map_err(|e| e.to_string())?;
    let now_ts = Local::now().timestamp();
    let today = Local::now().format("%Y-%m-%d").to_string();
    *g = Some(AfternoonConfig {
        enabled: true,
        start_hour,
        deadline_hour,
        max_continuous_min,
        grace_seconds,
        idle_threshold_sec: 300,
        action_on_timeout,
        last_break_ts: now_ts,
        triggered_at: None,
        warned_count_today: 0,
        last_warn_date: today,
    });
    Ok(())
}

#[tauri::command]
fn cancel_afternoon(state: State<'_, SharedAfternoon>) -> Result<(), String> {
    *state.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[tauri::command]
fn toggle_afternoon(state: State<'_, SharedAfternoon>, enabled: bool) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut a) = *g {
        a.enabled = enabled;
    }
    Ok(())
}

#[tauri::command]
fn get_afternoon(state: State<'_, SharedAfternoon>) -> Option<AfternoonConfig> {
    state.lock().ok()?.clone()
}

/// 用户主动标记"我去散步了/休息了" — 重置连续工作计时
#[tauri::command]
fn mark_afternoon_break(state: State<'_, SharedAfternoon>) -> Result<(), String> {
    let mut g = state.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut a) = *g {
        a.last_break_ts = Local::now().timestamp();
        a.triggered_at = None;
    }
    Ok(())
}

/// Windows: 取系统空闲秒数（最后一次键鼠输入到现在）
#[cfg(target_os = "windows")]
fn idle_seconds() -> u32 {
    #[repr(C)]
    struct LastInputInfo {
        cb_size: u32,
        dw_time: u32,
    }
    extern "system" {
        fn GetLastInputInfo(plii: *mut LastInputInfo) -> i32;
        fn GetTickCount() -> u32;
    }
    let mut info = LastInputInfo {
        cb_size: std::mem::size_of::<LastInputInfo>() as u32,
        dw_time: 0,
    };
    unsafe {
        if GetLastInputInfo(&mut info) != 0 {
            let tick = GetTickCount();
            // 处理 wrap-around（每 49.7 天）
            let diff = tick.wrapping_sub(info.dw_time);
            return diff / 1000;
        }
    }
    0
}

#[cfg(not(target_os = "windows"))]
fn idle_seconds() -> u32 {
    0 // 非 Windows 平台返回 0，等价于"始终活跃"
}

fn start_afternoon_ticker(app: AppHandle, state: SharedAfternoon) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;

            let now = Local::now();
            let now_ts = now.timestamp();
            let today = now.format("%Y-%m-%d").to_string();
            let cur_hour = now.hour();
            let idle = idle_seconds();

            // 拍快照 + 状态机推进
            let (status, side_effect) = {
                let mut g = state.lock().unwrap();
                let Some(ref mut a) = *g else {
                    let _ = app.emit(
                        "afternoon_status",
                        AfternoonStatus {
                            configured: false,
                            enabled: false,
                            in_window: false,
                            idle_seconds: 0,
                            continuous_work_min: 0,
                            state: "idle".into(),
                            max_continuous_min: 0,
                            start_hour: 0,
                            deadline_hour: 0,
                            warned_today: 0,
                        },
                    );
                    continue;
                };

                // 跨日重置
                if a.last_warn_date != today {
                    a.last_warn_date = today.clone();
                    a.warned_count_today = 0;
                    a.triggered_at = None;
                    a.last_break_ts = now_ts;
                }

                let in_window = cur_hour >= a.start_hour && cur_hour < a.deadline_hour;
                let user_idle = idle >= a.idle_threshold_sec;

                // idle 超阈值 → 视为已休息，重置计时
                if user_idle && a.triggered_at.is_none() {
                    a.last_break_ts = now_ts;
                }

                let continuous_secs = (now_ts - a.last_break_ts).max(0);
                let continuous_min = (continuous_secs / 60) as u32;

                let mut effect: Option<&'static str> = None;
                let state_str: &'static str;

                if !a.enabled || !in_window {
                    state_str = "idle";
                } else if let Some(triggered) = a.triggered_at {
                    // 已警告，进入宽限期
                    let elapsed = (now_ts - triggered) as u32;
                    if user_idle {
                        // 用户响应了，去散步了
                        a.triggered_at = None;
                        a.last_break_ts = now_ts;
                        state_str = "idle";
                        effect = Some("user_responded");
                    } else if elapsed >= a.grace_seconds {
                        // 超时未响应，强制行动
                        a.triggered_at = None;
                        a.last_break_ts = now_ts;
                        state_str = "idle";
                        effect = if a.action_on_timeout == "lock" {
                            Some("force_lock")
                        } else {
                            Some("notify_timeout")
                        };
                    } else {
                        state_str = "grace";
                    }
                } else if continuous_min >= a.max_continuous_min {
                    // 触发警告
                    a.triggered_at = Some(now_ts);
                    a.warned_count_today += 1;
                    state_str = "warning";
                    effect = Some("warn");
                } else {
                    state_str = "working";
                }

                let status = AfternoonStatus {
                    configured: true,
                    enabled: a.enabled,
                    in_window,
                    idle_seconds: idle,
                    continuous_work_min: continuous_min,
                    state: state_str.into(),
                    max_continuous_min: a.max_continuous_min,
                    start_hour: a.start_hour,
                    deadline_hour: a.deadline_hour,
                    warned_today: a.warned_count_today,
                };
                (status, effect)
            };

            // 副作用（在锁外执行）
            if let Some(ev) = side_effect {
                match ev {
                    "warn" => {
                        let _ = app
                            .notification()
                            .builder()
                            .title("⚠ 下午衰退检测")
                            .body(
                                "你已连续工作 ≥ 设定时长。\n\
                                 立即起身散步 ≥ 10 分钟（非协商）。\n\
                                 不响应将自动锁屏。",
                            )
                            .show();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                            let _ = w.set_always_on_top(true);
                        }
                        let _ = app.emit("afternoon_warn", ());
                    }
                    "force_lock" => {
                        let _ = do_action("lock");
                        let _ = app.emit("afternoon_force_lock", ());
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.set_always_on_top(false);
                        }
                    }
                    "notify_timeout" => {
                        let _ = app
                            .notification()
                            .builder()
                            .title("⏰ 散步超时未响应")
                            .body("已记录一次未执行。注意你的下午衰退累积。")
                            .show();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.set_always_on_top(false);
                        }
                    }
                    "user_responded" => {
                        let _ = app
                            .notification()
                            .builder()
                            .title("✓ 检测到你离开了")
                            .body("好。计时已重置。")
                            .show();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.set_always_on_top(false);
                        }
                    }
                    _ => {}
                }
            }

            let _ = app.emit("afternoon_status", status);
        }
    });
}

// ─── Entry point ─────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let schedule: SharedSchedule = Arc::new(Mutex::new(None));
    let breaker: SharedBreak = Arc::new(Mutex::new(None));
    let afternoon: SharedAfternoon = Arc::new(Mutex::new(None));

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(schedule.clone())
        .manage(breaker.clone())
        .manage(afternoon.clone())
        .setup(move |app| {
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

            // System tray
            let show = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;

            let _tray = TrayIconBuilder::new()
                .tooltip("睡眠守卫")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            // Minimize to tray on close
            let handle = app.handle().clone();
            if let Some(win) = app.get_webview_window("main") {
                win.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        if let Some(w) = handle.get_webview_window("main") {
                            let _ = w.hide();
                        }
                    }
                });
            }

            start_ticker(app.handle().clone(), schedule.clone());
            start_break_ticker(app.handle().clone(), breaker.clone());
            start_afternoon_ticker(app.handle().clone(), afternoon.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_schedule,
            cancel_schedule,
            toggle_enable,
            snooze,
            get_schedule,
            set_break,
            cancel_break,
            toggle_break,
            get_break,
            end_break_now,
            start_break_now,
            set_afternoon,
            cancel_afternoon,
            toggle_afternoon,
            get_afternoon,
            mark_afternoon_break,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
