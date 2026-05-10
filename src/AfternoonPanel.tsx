import { useEffect, useState, CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// ─── Types ────────────────────────────────────────────────────────────────────

interface AfternoonStatus {
  configured: boolean;
  enabled: boolean;
  in_window: boolean;
  idle_seconds: number;
  continuous_work_min: number;
  state: "idle" | "working" | "warning" | "grace";
  max_continuous_min: number;
  start_hour: number;
  deadline_hour: number;
  warned_today: number;
}

interface AfternoonConfig {
  enabled: boolean;
  start_hour: number;
  deadline_hour: number;
  max_continuous_min: number;
  grace_seconds: number;
  action_on_timeout: string;
  warned_count_today: number;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function AfternoonPanel() {
  const [status, setStatus] = useState<AfternoonStatus | null>(null);
  const [startHour, setStartHour] = useState(16);
  const [deadlineHour, setDeadlineHour] = useState(19);
  const [maxMin, setMaxMin] = useState(60);
  const [graceSec, setGraceSec] = useState(300);
  const [actionOnTimeout, setActionOnTimeout] = useState<"lock" | "notify_only">("lock");

  // 初始：拉历史配置
  useEffect(() => {
    invoke<AfternoonConfig | null>("get_afternoon").then((c) => {
      if (c) {
        setStartHour(c.start_hour);
        setDeadlineHour(c.deadline_hour);
        setMaxMin(c.max_continuous_min);
        setGraceSec(c.grace_seconds);
        setActionOnTimeout(c.action_on_timeout as "lock" | "notify_only");
      }
    });
  }, []);

  // 状态订阅
  useEffect(() => {
    let unsub: (() => void) | undefined;
    listen<AfternoonStatus>("afternoon_status", (e) => setStatus(e.payload))
      .then((fn) => { unsub = fn; });
    return () => unsub?.();
  }, []);

  const handleActivate = async () => {
    await invoke("set_afternoon", {
      startHour,
      deadlineHour,
      maxContinuousMin: maxMin,
      graceSeconds: graceSec,
      actionOnTimeout,
    });
  };

  const handleCancel = async () => {
    await invoke("cancel_afternoon");
  };

  const handleToggle = async () => {
    if (!status?.configured) return;
    await invoke("toggle_afternoon", { enabled: !status.enabled });
  };

  const handleMarkBreak = async () => {
    await invoke("mark_afternoon_break");
  };

  // 状态颜色
  const stateInfo: Record<string, { label: string; color: string }> = {
    idle:    { label: "💤 检测窗口外", color: "#64748b" },
    working: { label: "💼 工作中",     color: "#4ade80" },
    warning: { label: "⚠ 警告已触发",   color: "#fbbf24" },
    grace:   { label: "⏰ 宽限期中",    color: "#ef4444" },
  };
  const cur = status ? stateInfo[status.state] : stateInfo.idle;
  const progressPct = status && status.max_continuous_min > 0
    ? Math.min(100, (status.continuous_work_min / status.max_continuous_min) * 100)
    : 0;

  return (
    <div>
      <p style={styles.label}>下午衰退保护（post-lunch dip）</p>

      <div style={styles.card}>
        {/* 时间窗口 */}
        <div style={styles.row}>
          <div style={{ flex: 1 }}>
            <div style={styles.subLabel}>启动小时</div>
            <input
              type="number"
              min={12}
              max={22}
              value={startHour}
              onChange={(e) => setStartHour(Math.max(12, Math.min(22, +e.target.value)))}
              style={styles.input}
            />
          </div>
          <span style={styles.sep}>—</span>
          <div style={{ flex: 1 }}>
            <div style={styles.subLabel}>结束小时</div>
            <input
              type="number"
              min={13}
              max={23}
              value={deadlineHour}
              onChange={(e) => setDeadlineHour(Math.max(13, Math.min(23, +e.target.value)))}
              style={styles.input}
            />
          </div>
        </div>

        <div style={{ ...styles.row, marginTop: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={styles.subLabel}>最大连续工作 (分钟)</div>
            <input
              type="number"
              min={5}
              max={240}
              value={maxMin}
              onChange={(e) => setMaxMin(Math.max(5, +e.target.value))}
              style={styles.input}
            />
          </div>
          <div style={{ flex: 1 }}>
            <div style={styles.subLabel}>宽限期 (秒)</div>
            <input
              type="number"
              min={30}
              max={1800}
              value={graceSec}
              onChange={(e) => setGraceSec(Math.max(30, +e.target.value))}
              style={styles.input}
            />
          </div>
        </div>

        <div style={{ marginTop: 10 }}>
          <div style={styles.subLabel}>超时动作</div>
          <div style={{ display: "flex", gap: 6 }}>
            {[
              { key: "lock", label: "🔒 锁屏" },
              { key: "notify_only", label: "🔔 仅通知" },
            ].map((opt) => (
              <button
                key={opt.key}
                onClick={() => setActionOnTimeout(opt.key as "lock" | "notify_only")}
                style={{
                  ...styles.optBtn,
                  ...(actionOnTimeout === opt.key ? styles.optBtnActive : {}),
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 实时状态 */}
        {status?.configured && (
          <div style={styles.statusBox}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ color: cur.color, fontWeight: 600 }}>{cur.label}</span>
              <span style={{ color: "#64748b", fontSize: 11 }}>
                {status.in_window ? "✓ 在窗口内" : "✗ 窗口外"}
              </span>
            </div>

            <div style={{ marginTop: 8 }}>
              <div style={styles.progressBg}>
                <div
                  style={{
                    ...styles.progressFill,
                    width: `${progressPct}%`,
                    background: progressPct >= 100 ? "#ef4444" : progressPct >= 80 ? "#fbbf24" : "#4ade80",
                  }}
                />
              </div>
              <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 4, textAlign: "center" }}>
                连续工作 {status.continuous_work_min} / {status.max_continuous_min} 分钟
                ({status.idle_seconds}s idle)
              </div>
            </div>

            {status.warned_today > 0 && (
              <div style={{ fontSize: 11, color: "#fbbf24", marginTop: 4 }}>
                今日已触发 {status.warned_today} 次
              </div>
            )}
          </div>
        )}
      </div>

      {/* 控制按钮 */}
      <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
        <button onClick={handleActivate} style={styles.primaryBtn}>
          {status?.configured ? "↻  更新配置" : "▶  启用保护"}
        </button>
        {status?.configured && (
          <>
            <button onClick={handleMarkBreak} style={styles.markBtn} title="我去散步了，重置计时">
              🚶
            </button>
            <button onClick={handleToggle} style={styles.iconBtn}>
              {status.enabled ? "⏸" : "▶"}
            </button>
            <button onClick={handleCancel} style={styles.cancelBtn}>✕</button>
          </>
        )}
      </div>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles: Record<string, CSSProperties> = {
  label: {
    fontSize: 11,
    color: "#94a3b8",
    letterSpacing: 1.5,
    textTransform: "uppercase",
    margin: "0 0 8px",
  },
  subLabel: {
    fontSize: 10,
    color: "#64748b",
    marginBottom: 4,
  },
  card: {
    background: "rgba(15,23,42,0.55)",
    border: "1px solid rgba(255,255,255,0.06)",
    borderRadius: 10,
    padding: 12,
  },
  row: {
    display: "flex",
    gap: 10,
    alignItems: "flex-end",
  },
  sep: {
    color: "#334155",
    fontSize: 18,
    paddingBottom: 6,
  },
  input: {
    width: "100%",
    background: "rgba(0,0,0,0.3)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: 6,
    color: "#e2e8f0",
    padding: "6px 8px",
    fontSize: 13,
    fontFamily: "monospace",
  },
  optBtn: {
    flex: 1,
    background: "rgba(0,0,0,0.3)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: 6,
    color: "#94a3b8",
    padding: "6px 8px",
    fontSize: 12,
    cursor: "pointer",
  },
  optBtnActive: {
    background: "rgba(99,102,241,0.18)",
    borderColor: "rgba(99,102,241,0.55)",
    color: "#a5b4fc",
  },
  statusBox: {
    marginTop: 12,
    padding: 10,
    background: "rgba(0,0,0,0.25)",
    borderRadius: 6,
    fontSize: 12,
  },
  progressBg: {
    height: 4,
    background: "rgba(255,255,255,0.06)",
    borderRadius: 2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    transition: "width 0.5s ease, background 0.4s ease",
  },
  primaryBtn: {
    flex: 1,
    background: "rgba(99,102,241,0.18)",
    border: "1px solid rgba(99,102,241,0.55)",
    borderRadius: 8,
    color: "#a5b4fc",
    padding: "10px 14px",
    fontSize: 13,
    fontWeight: 600,
    cursor: "pointer",
  },
  iconBtn: {
    width: 42,
    background: "rgba(0,0,0,0.3)",
    border: "1px solid rgba(255,255,255,0.08)",
    borderRadius: 8,
    color: "#cbd5e1",
    fontSize: 14,
    cursor: "pointer",
  },
  markBtn: {
    width: 42,
    background: "rgba(74,222,128,0.12)",
    border: "1px solid rgba(74,222,128,0.45)",
    borderRadius: 8,
    color: "#4ade80",
    fontSize: 16,
    cursor: "pointer",
  },
  cancelBtn: {
    width: 42,
    background: "rgba(239,68,68,0.12)",
    border: "1px solid rgba(239,68,68,0.45)",
    borderRadius: 8,
    color: "#f87171",
    fontSize: 14,
    cursor: "pointer",
  },
};
