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

// ─── Entry point ─────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let schedule: SharedSchedule = Arc::new(Mutex::new(None));

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(schedule.clone())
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
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_schedule,
            cancel_schedule,
            toggle_enable,
            snooze,
            get_schedule,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
