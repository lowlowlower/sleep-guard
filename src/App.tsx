import { CSSProperties, ReactNode, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";
import AfternoonPanel from "./AfternoonPanel";
import "./App.css";

// ─── Types ────────────────────────────────────────────────────────────────────

interface CountdownInfo {
  total_seconds: number;
  hours: number;
  minutes: number;
  seconds: number;
  is_warning: boolean;
  action: string;
  enabled: boolean;
  target_hour: number;
  target_minute: number;
}

interface Schedule {
  hour: number;
  minute: number;
  action: string;
  warn_minutes: number;
  enabled: boolean;
}

interface BreakStatus {
  configured: boolean;
  enabled: boolean;
  mode: "working" | "resting";
  remaining_seconds: number;
  interval_minutes: number;
  rest_minutes: number;
}

type ActionKey = "lock" | "shutdown" | "restart";

// ─── Constants ────────────────────────────────────────────────────────────────

const ACTIONS: {
  key: ActionKey;
  label: string;
  icon: string;
  color: string;
  dimColor: string;
  border: string;
}[] = [
  {
    key: "lock",
    label: "锁屏",
    icon: "🔒",
    color: "rgba(99,102,241,0.18)",
    dimColor: "#818cf8",
    border: "rgba(99,102,241,0.55)",
  },
  {
    key: "shutdown",
    label: "关机",
    icon: "⏻",
    color: "rgba(239,68,68,0.18)",
    dimColor: "#f87171",
    border: "rgba(239,68,68,0.55)",
  },
  {
    key: "restart",
    label: "重启",
    icon: "↺",
    color: "rgba(245,158,11,0.18)",
    dimColor: "#fbbf24",
    border: "rgba(245,158,11,0.55)",
  },
];

const WARN_OPTS = [5, 10, 15, 30];
const SNOOZE_OPTS = [
  { label: "15 分钟", mins: 15 },
  { label: "30 分钟", mins: 30 },
  { label: "1 小时", mins: 60 },
];

const CIRC = 2 * Math.PI * 98;

const pad = (n: number) => String(n).padStart(2, "0");

// ─── Sub-components ───────────────────────────────────────────────────────────

function Label({ children }: { children: ReactNode }) {
  return (
    <p style={styles.label}>{children}</p>
  );
}

function Spinner({
  value,
  max,
  onChange,
}: {
  value: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
      <button style={styles.arrowBtn} onClick={() => onChange((value - 1 + max + 1) % (max + 1))}>
        ▲
      </button>
      <span style={styles.spinnerValue}>{pad(value)}</span>
      <button style={styles.arrowBtn} onClick={() => onChange((value + 1) % (max + 1))}>
        ▼
      </button>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function App() {
  const [now, setNow] = useState(new Date());
  const [countdown, setCountdown] = useState<CountdownInfo | null>(null);
  const [targetHour, setTargetHour] = useState(23);
  const [targetMinute, setTargetMinute] = useState(0);
  const [action, setAction] = useState<ActionKey>("lock");
  const [warnMins, setWarnMins] = useState(15);
  const [hasSchedule, setHasSchedule] = useState(false);
  const [showWarn, setShowWarn] = useState(false);
  const [warnPayload, setWarnPayload] = useState(0);

  // Break (work-rest cycle) state
  const [breakStatus, setBreakStatus] = useState<BreakStatus | null>(null);
  const [intervalMins, setIntervalMins] = useState(45);
  const [restMins, setRestMins] = useState(5);

  // Clock
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  // Countdown from backend
  useEffect(() => {
    let unsub: (() => void) | undefined;
    listen<CountdownInfo>("countdown", (e) => {
      setCountdown(e.payload);
      setHasSchedule(!!e.payload.action);
    }).then((fn) => { unsub = fn; });
    return () => unsub?.();
  }, []);

  // Warning toast
  useEffect(() => {
    let unsub: (() => void) | undefined;
    listen<number>("warning", (e) => {
      setWarnPayload(e.payload);
      setShowWarn(true);
      setTimeout(() => setShowWarn(false), 9000);
    }).then((fn) => { unsub = fn; });
    return () => unsub?.();
  }, []);

  // Init: notification permission + load saved schedule
  useEffect(() => {
    isPermissionGranted().then((ok) => { if (!ok) requestPermission(); });
    invoke<Schedule | null>("get_schedule").then((s) => {
      if (s) {
        setTargetHour(s.hour);
        setTargetMinute(s.minute);
        setAction(s.action as ActionKey);
        setWarnMins(s.warn_minutes);
        setHasSchedule(true);
      }
    });
    invoke<BreakStatus | null>("get_break").then((b) => {
      if (b) {
        setIntervalMins(b.interval_minutes);
        setRestMins(b.rest_minutes);
      }
    });
  }, []);

  // Break status listener
  useEffect(() => {
    let unsub: (() => void) | undefined;
    listen<BreakStatus>("break_status", (e) => {
      setBreakStatus(e.payload);
    }).then((fn) => { unsub = fn; });
    return () => unsub?.();
  }, []);

  const handleActivate = async () => {
    await invoke("set_schedule", {
      hour: targetHour,
      minute: targetMinute,
      action,
      warnMinutes: warnMins,
    });
    setHasSchedule(true);
  };

  const handleToggle = async () => {
    const newEnabled = !(countdown?.enabled ?? false);
    await invoke("toggle_enable", { enabled: newEnabled });
  };

  const handleCancel = async () => {
    await invoke("cancel_schedule");
    setHasSchedule(false);
    setCountdown(null);
  };

  const handleSnooze = async (mins: number) => {
    await invoke("snooze", { minutes: mins });
    setShowWarn(false);
  };

  const handleBreakStart = async () => {
    await invoke("set_break", {
      intervalMinutes: intervalMins,
      restMinutes: restMins,
    });
  };

  const handleBreakCancel = async () => {
    await invoke("cancel_break");
  };

  const handleBreakToggle = async () => {
    if (!breakStatus) return;
    await invoke("toggle_break", { enabled: !breakStatus.enabled });
  };

  const handleEndBreakNow = async () => {
    await invoke("end_break_now");
  };

  // Ring computation
  const secs = countdown?.total_seconds ?? 0;
  const isEnabled = countdown?.enabled ?? false;
  const isWarning = countdown?.is_warning ?? false;
  const fillRatio = hasSchedule && isEnabled && secs > 0
    ? Math.min(1, secs / 43200)
    : 0;
  const ringOffset = CIRC * (1 - fillRatio);
  const ringColor = isWarning ? "#ef4444" : isEnabled ? "#818cf8" : "#334155";

  const activeAction = ACTIONS.find(
    (a) => a.key === (countdown?.action || action)
  )!;

  return (
    <div style={styles.root}>
      {/* ── Warning toast ── */}
      {showWarn && (
        <div style={styles.toast}>
          <p style={styles.toastText}>
            ⚠️ 还有 <strong>{warnPayload} 分钟</strong>将执行
            <strong>{activeAction?.label}</strong>，请保存好工作！
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            {SNOOZE_OPTS.map((o) => (
              <button key={o.mins} onClick={() => handleSnooze(o.mins)} style={styles.snoozeBtn}>
                推迟 {o.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── Header ── */}
      <div style={styles.header}>
        <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
          <span style={{ fontSize: 20 }}>🌙</span>
          <span style={styles.appName}>睡眠守卫</span>
        </span>
        <span style={styles.clock}>
          {pad(now.getHours())}:{pad(now.getMinutes())}:{pad(now.getSeconds())}
        </span>
      </div>

      {/* ── Countdown ring ── */}
      <div style={styles.ringWrap}>
        <svg width="230" height="230" viewBox="0 0 230 230">
          {/* Background track */}
          <circle cx="115" cy="115" r="98" fill="none" stroke="#1e293b" strokeWidth="10" />
          {/* Progress arc */}
          <circle
            cx="115" cy="115" r="98"
            fill="none"
            stroke={ringColor}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={CIRC}
            strokeDashoffset={ringOffset}
            transform="rotate(-90 115 115)"
            style={{ transition: "stroke-dashoffset 1s linear, stroke 0.4s ease" }}
          />
          {/* Soft glow */}
          {isEnabled && (
            <circle
              cx="115" cy="115" r="98"
              fill="none"
              stroke={ringColor}
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={CIRC}
              strokeDashoffset={ringOffset}
              transform="rotate(-90 115 115)"
              opacity="0.25"
              style={{ filter: "blur(5px)", transition: "stroke-dashoffset 1s linear" }}
            />
          )}
          {/* Time text */}
          <text
            x="115" y="105"
            textAnchor="middle"
            style={{
              fill: isWarning ? "#fca5a5" : "#f1f5f9",
              fontSize: 38,
              fontFamily: "monospace",
              fontWeight: "bold",
            }}
          >
            {hasSchedule && countdown
              ? `${pad(countdown.hours)}:${pad(countdown.minutes)}:${pad(countdown.seconds)}`
              : "--:--:--"}
          </text>
          {/* Sub-label */}
          <text x="115" y="133" textAnchor="middle" style={{ fill: "#64748b", fontSize: 13 }}>
            {hasSchedule && countdown?.action
              ? `距 ${pad(countdown.target_hour)}:${pad(countdown.target_minute)} ${activeAction?.label}`
              : "未设定计划"}
          </text>
          {/* Status indicator */}
          {hasSchedule && (
            <circle
              cx="115" cy="156"
              r="4"
              fill={isEnabled ? "#4ade80" : "#475569"}
            />
          )}
        </svg>
        {/* Status badge */}
        {hasSchedule && (
          <div style={{
            ...styles.badge,
            background: isEnabled
              ? isWarning ? "rgba(239,68,68,0.15)" : "rgba(99,102,241,0.15)"
              : "rgba(71,85,105,0.3)",
            borderColor: isEnabled
              ? isWarning ? "rgba(239,68,68,0.4)" : "rgba(99,102,241,0.4)"
              : "rgba(71,85,105,0.4)",
            color: isEnabled
              ? isWarning ? "#fca5a5" : "#a5b4fc"
              : "#64748b",
          }}>
            {isEnabled ? (isWarning ? "⚠ 即将执行" : "● 守卫中") : "⏸ 已暂停"}
          </div>
        )}
      </div>

      {/* ── Settings panel ── */}
      <div style={styles.panel}>
        {/* Time picker */}
        <div>
          <Label>睡眠时间</Label>
          <div style={styles.card}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 16 }}>
              <Spinner value={targetHour} max={23} onChange={setTargetHour} />
              <span style={{ fontSize: 34, fontWeight: "bold", color: "#334155", marginBottom: 4 }}>:</span>
              <Spinner value={targetMinute} max={59} onChange={setTargetMinute} />
            </div>
          </div>
        </div>

        {/* Action selector */}
        <div>
          <Label>执行操作</Label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            {ACTIONS.map((a) => {
              const sel = action === a.key;
              return (
                <button
                  key={a.key}
                  onClick={() => setAction(a.key)}
                  style={{
                    display: "flex", flexDirection: "column", alignItems: "center",
                    gap: 6, padding: "12px 8px", borderRadius: 14, cursor: "pointer",
                    border: `1px solid ${sel ? a.border : "rgba(255,255,255,0.08)"}`,
                    background: sel ? a.color : "rgba(255,255,255,0.04)",
                    color: sel ? a.dimColor : "#475569",
                    transition: "all 0.2s",
                    fontSize: 12, fontWeight: 500,
                  }}
                >
                  <span style={{ fontSize: 22 }}>{a.icon}</span>
                  {a.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Warn options */}
        <div>
          <Label>提前提醒</Label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 8 }}>
            {WARN_OPTS.map((w) => {
              const sel = warnMins === w;
              return (
                <button
                  key={w}
                  onClick={() => setWarnMins(w)}
                  style={{
                    padding: "9px 0", borderRadius: 12, cursor: "pointer",
                    border: `1px solid ${sel ? "rgba(99,102,241,0.55)" : "rgba(255,255,255,0.08)"}`,
                    background: sel ? "rgba(99,102,241,0.15)" : "rgba(255,255,255,0.04)",
                    color: sel ? "#a5b4fc" : "#475569",
                    fontSize: 13, fontWeight: 500, transition: "all 0.2s",
                  }}
                >
                  {w} 分
                </button>
              );
            })}
          </div>
        </div>

        {/* Action buttons */}
        <div style={{ display: "flex", gap: 10 }}>
          <button onClick={handleActivate} style={styles.primaryBtn}>
            {hasSchedule ? "▶  更新计划" : "▶  启动守卫"}
          </button>
          {hasSchedule && (
            <>
              <button
                onClick={handleToggle}
                style={{
                  ...styles.iconBtn,
                  borderColor: isEnabled ? "rgba(245,158,11,0.45)" : "rgba(74,222,128,0.45)",
                  background: isEnabled ? "rgba(245,158,11,0.12)" : "rgba(74,222,128,0.12)",
                  color: isEnabled ? "#fbbf24" : "#4ade80",
                }}
              >
                {isEnabled ? "⏸" : "▶"}
              </button>
              <button onClick={handleCancel} style={styles.cancelBtn}>✕</button>
            </>
          )}
        </div>

        {/* Snooze row */}
        {hasSchedule && (
          <div>
            <Label>延迟计划</Label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
              {SNOOZE_OPTS.map((o) => (
                <button key={o.mins} onClick={() => handleSnooze(o.mins)} style={styles.snoozeRowBtn}>
                  +{o.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── Forced break cycle ── */}
        <div style={{ height: 1, background: "rgba(255,255,255,0.06)" }} />

        <div>
          <Label>强制休息（间隔 / 时长）</Label>
          <div style={styles.card}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-around", gap: 16 }}>
              <div style={{ textAlign: "center" }}>
                <Spinner value={intervalMins} max={240} onChange={(v) => setIntervalMins(Math.max(1, v))} />
                <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>工作 (分钟)</div>
              </div>
              <span style={{ fontSize: 22, color: "#334155" }}>/</span>
              <div style={{ textAlign: "center" }}>
                <Spinner value={restMins} max={60} onChange={(v) => setRestMins(Math.max(1, v))} />
                <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>休息 (分钟)</div>
              </div>
            </div>

            {breakStatus?.configured && (
              <div style={{ marginTop: 12, fontSize: 12, color: "#94a3b8", textAlign: "center" }}>
                {breakStatus.mode === "resting" ? "💤 休息中" : "💼 工作中"} · 剩余{" "}
                <span style={{ fontFamily: "monospace", color: "#a5b4fc" }}>
                  {pad(Math.floor(breakStatus.remaining_seconds / 60))}:
                  {pad(breakStatus.remaining_seconds % 60)}
                </span>
                {!breakStatus.enabled && " · ⏸ 已暂停"}
              </div>
            )}
          </div>

          <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
            <button onClick={handleBreakStart} style={styles.primaryBtn}>
              {breakStatus?.configured ? "↻  更新循环" : "▶  启动循环"}
            </button>
            {breakStatus?.configured && (
              <>
                <button
                  onClick={handleBreakToggle}
                  style={{
                    ...styles.iconBtn,
                    borderColor: breakStatus.enabled ? "rgba(245,158,11,0.45)" : "rgba(74,222,128,0.45)",
                    background: breakStatus.enabled ? "rgba(245,158,11,0.12)" : "rgba(74,222,128,0.12)",
                    color: breakStatus.enabled ? "#fbbf24" : "#4ade80",
                  }}
                >
                  {breakStatus.enabled ? "⏸" : "▶"}
                </button>
                <button onClick={handleBreakCancel} style={styles.cancelBtn}>✕</button>
              </>
            )}
          </div>
        </div>

        {/* ── Afternoon dip protection ── */}
        <div style={{ height: 1, background: "rgba(255,255,255,0.06)" }} />
        <AfternoonPanel />
      </div>

      {/* ── Forced rest overlay ── */}
      {breakStatus?.mode === "resting" && breakStatus.configured && (
        <div style={styles.restOverlay}>
          <div style={styles.restIcon}>☕</div>
          <div style={styles.restTitle}>强制休息中</div>
          <div style={styles.restSubtitle}>请离开屏幕，活动一下身体</div>
          <div style={styles.restCountdown}>
            {pad(Math.floor(breakStatus.remaining_seconds / 60))}:
            {pad(breakStatus.remaining_seconds % 60)}
          </div>
          <button onClick={handleEndBreakNow} style={styles.restSkipBtn}>
            提前结束休息
          </button>
        </div>
      )}

      <style>{`
        * { box-sizing: border-box; margin: 0; padding: 0; }
        button { outline: none; font-family: inherit; }
        button:hover { filter: brightness(1.2); }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 2px; }
      `}</style>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles: Record<string, CSSProperties> = {
  root: {
    minHeight: "100vh",
    background: "linear-gradient(160deg, #0d0d1c 0%, #0e1424 100%)",
    color: "#e2e8f0",
    display: "flex",
    flexDirection: "column",
    fontFamily: "'Inter', 'PingFang SC', system-ui, sans-serif",
    userSelect: "none",
    overflow: "hidden",
  },
  toast: {
    position: "fixed",
    top: 10,
    left: 10,
    right: 10,
    zIndex: 999,
    background: "rgba(245,158,11,0.12)",
    border: "1px solid rgba(245,158,11,0.5)",
    borderRadius: 16,
    padding: "14px 16px",
    backdropFilter: "blur(12px)",
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  toastText: {
    fontSize: 13,
    color: "#fde68a",
    lineHeight: 1.5,
  },
  snoozeBtn: {
    flex: 1,
    padding: "7px 4px",
    borderRadius: 10,
    border: "1px solid rgba(245,158,11,0.45)",
    background: "rgba(245,158,11,0.12)",
    color: "#fbbf24",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "18px 22px 4px",
  },
  appName: {
    fontWeight: 700,
    fontSize: 16,
    color: "#a5b4fc",
    letterSpacing: "0.02em",
  },
  clock: {
    fontFamily: "monospace",
    fontSize: 13,
    color: "#475569",
  },
  ringWrap: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 10,
    padding: "6px 0 4px",
  },
  badge: {
    fontSize: 12,
    fontWeight: 600,
    padding: "4px 14px",
    borderRadius: 999,
    border: "1px solid",
    letterSpacing: "0.03em",
  },
  panel: {
    flex: 1,
    overflowY: "auto",
    padding: "4px 20px 24px",
    display: "flex",
    flexDirection: "column",
    gap: 16,
  },
  label: {
    fontSize: 11,
    fontWeight: 600,
    color: "#475569",
    textTransform: "uppercase" as const,
    letterSpacing: "0.08em",
    marginBottom: 8,
  },
  card: {
    background: "rgba(255,255,255,0.04)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: 18,
    padding: "14px 20px",
  },
  arrowBtn: {
    width: 38,
    height: 28,
    borderRadius: 8,
    border: "1px solid rgba(255,255,255,0.1)",
    background: "rgba(255,255,255,0.06)",
    color: "#94a3b8",
    cursor: "pointer",
    fontSize: 11,
  },
  spinnerValue: {
    fontFamily: "monospace",
    fontSize: 38,
    fontWeight: "bold",
    width: 56,
    textAlign: "center" as const,
    color: "#e2e8f0",
  },
  primaryBtn: {
    flex: 1,
    padding: "13px 0",
    borderRadius: 16,
    border: "none",
    background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
    color: "#fff",
    fontWeight: 700,
    fontSize: 14,
    cursor: "pointer",
    letterSpacing: "0.04em",
  },
  iconBtn: {
    padding: "13px 18px",
    borderRadius: 16,
    cursor: "pointer",
    border: "1px solid",
    fontWeight: 700,
    fontSize: 16,
    transition: "all 0.2s",
  },
  cancelBtn: {
    padding: "13px 16px",
    borderRadius: 16,
    cursor: "pointer",
    border: "1px solid rgba(239,68,68,0.35)",
    background: "rgba(239,68,68,0.08)",
    color: "#f87171",
    fontWeight: 700,
    fontSize: 14,
  },
  snoozeRowBtn: {
    padding: "9px 0",
    borderRadius: 12,
    border: "1px solid rgba(255,255,255,0.08)",
    background: "rgba(255,255,255,0.04)",
    color: "#64748b",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
    transition: "all 0.2s",
  },
  restOverlay: {
    position: "fixed",
    inset: 0,
    zIndex: 9999,
    background: "linear-gradient(160deg, rgba(13,13,28,0.97), rgba(30,41,59,0.97))",
    backdropFilter: "blur(8px)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    padding: 24,
  },
  restIcon: {
    fontSize: 64,
  },
  restTitle: {
    fontSize: 24,
    fontWeight: 700,
    color: "#a5b4fc",
    letterSpacing: "0.05em",
  },
  restSubtitle: {
    fontSize: 13,
    color: "#94a3b8",
  },
  restCountdown: {
    fontFamily: "monospace",
    fontSize: 72,
    fontWeight: 700,
    color: "#f1f5f9",
    margin: "12px 0",
    letterSpacing: "0.04em",
  },
  restSkipBtn: {
    padding: "10px 22px",
    borderRadius: 14,
    border: "1px solid rgba(255,255,255,0.12)",
    background: "rgba(255,255,255,0.04)",
    color: "#64748b",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
  },
};
