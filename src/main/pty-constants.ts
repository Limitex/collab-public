// src/main/pty-constants.ts
// Shared constants for PTY subsystem — eliminates magic numbers.

/** Maximum time (ms) to wait for the sidecar process to become ready. */
export const PTY_MAX_WAIT_MS = 5000;

/** Polling interval (ms) when waiting for the sidecar to start. */
export const PTY_POLL_INTERVAL_MS = 100;

/** Number of scrollback lines to capture when reconnecting a tmux session. */
export const TMUX_SCROLLBACK_LINES = 200000;

/** Timeout (ms) for killAllAndWait to give PTY processes time to exit. */
export const PTY_KILL_TIMEOUT_MS = 2000;

/** Debounce interval (ms) for foreground-process status checks. */
export const STATUS_DEBOUNCE_MS = 500;

/** Default terminal columns when none are specified. */
export const DEFAULT_COLS = 80;

/** Default terminal rows when none are specified. */
export const DEFAULT_ROWS = 24;
