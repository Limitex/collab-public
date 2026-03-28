import { useCallback, useEffect, useRef, useState } from "react";
import {
  GearSix,
  Keyboard,
  Palette,
  Sun,
  Moon,
  Monitor,
  Terminal,
  FolderOpen,
} from "@phosphor-icons/react";

type ThemeMode = "light" | "dark" | "system";

interface SettingsApi {
  getPref: (key: string) => Promise<unknown>;
  setPref: (key: string, value: unknown) => Promise<void>;
  setTheme: (mode: string) => Promise<void>;
  getAppVersion: () => Promise<string>;
  getAgents: () => Promise<AgentStatus[]>;
  installSkill: (agentId: string) => Promise<{ ok: boolean }>;
  uninstallSkill: (agentId: string) => Promise<{ ok: boolean }>;
  openFolder: () => Promise<string[] | null>;
  getConfig: () => Promise<any>;
  close: () => void;
}

const api = (window as unknown as { api: SettingsApi }).api;

const THEME_MODES: ThemeMode[] = ["light", "dark", "system"];

const THEME_ICONS: Record<ThemeMode, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor,
};

function Slider({
  value,
  min = 0,
  max = 100,
  onChange,
}: {
  value: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const pct = ((value - min) / (max - min)) * 100;

  const commit = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      onChange(Math.round(min + ratio * (max - min)));
    },
    [min, max, onChange],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      dragging.current = true;
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      commit(e.clientX);
    },
    [commit],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging.current) return;
      commit(e.clientX);
    },
    [commit],
  );

  const onPointerUp = useCallback(() => {
    dragging.current = false;
  }, []);

  return (
    <div
      ref={trackRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      className="relative h-5 w-full cursor-pointer select-none flex items-center"
    >
      <div
        className="absolute h-[3px] w-full rounded-full"
        style={{
          backgroundColor:
            "color-mix(in srgb, var(--foreground) 12%, transparent)",
        }}
      />
      <div
        className="absolute h-[3px] rounded-full"
        style={{
          width: `${pct}%`,
          backgroundColor: "var(--foreground)",
          opacity: 0.45,
        }}
      />
      <div
        className="absolute h-3.5 w-3.5 rounded-full border-2 shadow-sm"
        style={{
          left: `calc(${pct}% - 7px)`,
          backgroundColor: "var(--background)",
          borderColor: "var(--foreground)",
          opacity: 1,
        }}
      />
    </div>
  );
}

function ThemeToggle({
  value,
  onChange,
}: {
  value: ThemeMode;
  onChange: (mode: ThemeMode) => void;
}) {
  const idx = THEME_MODES.indexOf(value);

  return (
    <div
      className="relative inline-flex h-8 rounded-full p-0.5"
      style={{
        backgroundColor:
          "color-mix(in srgb, var(--foreground) 10%, transparent)",
      }}
    >
      {/* sliding pill */}
      <div
        className="absolute top-0.5 h-7 w-9 rounded-full transition-transform duration-150"
        style={{
          backgroundColor: "var(--accent)",
          transform: `translateX(${idx * 36}px)`,
        }}
      />
      {THEME_MODES.map((mode) => {
        const Icon = THEME_ICONS[mode];
        const active = mode === value;
        return (
          <button
            key={mode}
            type="button"
            aria-label={mode}
            onClick={() => onChange(mode)}
            className="relative z-10 flex h-7 w-9 items-center justify-center rounded-full cursor-pointer"
          >
            <Icon
              className="h-4 w-4 transition-colors duration-150"
              style={{
                color: active
                  ? "var(--foreground)"
                  : "var(--muted-foreground)",
              }}
              weight={active ? "fill" : "regular"}
            />
          </button>
        );
      })}
    </div>
  );
}

function AppearancePane() {
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [canvasOpacity, setCanvasOpacity] = useState(0);

  useEffect(() => {
    api.getPref("theme")
      .then((v) => {
        if (v === "light" || v === "dark") setTheme(v);
        else setTheme("system");
      })
      .catch(() => { });
    api.getPref("canvasOpacity")
      .then((v) => {
        if (typeof v === "number") setCanvasOpacity(v);
      })
      .catch(() => { });
  }, []);

  async function handleThemeChange(mode: ThemeMode) {
    setTheme(mode);
    await api.setTheme(mode);
  }

  async function handleOpacityChange(value: number) {
    setCanvasOpacity(value);
    await api.setPref("canvasOpacity", value);
  }

  return (
    <div className="space-y-6 p-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Appearance</h2>
        <p className="text-sm text-muted-foreground">
          Customize how Collaborator looks.
        </p>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">Theme</p>
        <ThemeToggle
          value={theme}
          onChange={(m) => { void handleThemeChange(m); }}
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">Canvas opacity</p>
          <span className="text-xs tabular-nums text-muted-foreground">
            {canvasOpacity}%
          </span>
        </div>
        <Slider
          value={canvasOpacity}
          onChange={(v) => { void handleOpacityChange(v); }}
        />
      </div>
    </div>
  );
}

const IS_MAC =
  typeof navigator !== "undefined" &&
  /mac/i.test(navigator.userAgent);

const MOD = IS_MAC ? "\u2318" : "Ctrl+";
const SHIFT = IS_MAC ? "\u21E7" : "Shift+";
const CTRL = IS_MAC ? "\u2303" : "Ctrl+";

const SHORTCUTS: { label: string; keys: string }[] = [
  { label: "Settings", keys: `${MOD} ,` },
  { label: "Find", keys: `${MOD} K` },
  { label: "Toggle Navigator", keys: `${MOD} \\` },
  { label: "Toggle Terminal List", keys: `${MOD} \`` },
  { label: "Open Workspace", keys: `${SHIFT} ${MOD} O` },
  { label: "Zoom In", keys: `${MOD} =` },
  { label: "Zoom Out", keys: `${MOD} -` },
  { label: "Actual Size", keys: `${MOD} 0` },
  {
    label: "Toggle Full Screen",
    keys: IS_MAC ? "\u2303 \u2318 F" : "F11",
  },
];

const MOUSE_INPUTS: { label: string; keys: string }[] = [
  { label: "Pan Canvas", keys: "Two-Finger Swipe" },
  { label: "Pan Canvas", keys: "Middle Click + Drag" },
  { label: "Pan Canvas", keys: "Space + Drag" },
  { label: "Scroll Canvas Vertically", keys: "Scroll" },
  { label: "Scroll Canvas Horizontally", keys: `${SHIFT} Scroll` },
  { label: "Zoom", keys: `${CTRL} Scroll` },
  ...(IS_MAC
    ? [{ label: "Zoom", keys: `${MOD} Scroll` }]
    : []),
];

function Kbd({ children }: { children: string }) {
  return (
    <kbd
      className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-mono"
      style={{
        backgroundColor:
          "color-mix(in srgb, var(--foreground) 8%, transparent)",
        color: "var(--foreground)",
      }}
    >
      {children}
    </kbd>
  );
}

function ShortcutList({ items }: { items: { label: string; keys: string }[] }) {
  return (
    <div className="space-y-0">
      {items.map(({ label, keys }, i) => (
        <div
          key={`${label}-${i}`}
          className="flex items-center justify-between py-2"
          style={{
            borderBottom:
              "1px solid color-mix(in srgb, var(--foreground) 6%, transparent)",
          }}
        >
          <span className="text-sm">{label}</span>
          <Kbd>{keys}</Kbd>
        </div>
      ))}
    </div>
  );
}

type TerminalMode = "tmux" | "sidecar";

const TERMINAL_MODES: {
  value: TerminalMode;
  label: string;
  description: string;
  deprecated?: boolean;
}[] = [
  {
    value: "sidecar",
    label: "node-pty",
    description: "Clean scrollback rendering.",
  },
  {
    value: "tmux",
    label: "tmux",
    description: "May cause scrollback artifacts.",
    deprecated: true,
  },
];

function TerminalPane() {
  const [mode, setMode] = useState<TerminalMode>("sidecar");
  const [shellPath, setShellPath] = useState("");
  const [shellArgs, setShellArgs] = useState("");
  const [shellEnv, setShellEnv] = useState("");
  const [fontFamily, setFontFamily] = useState("");
  const [fontSize, setFontSize] = useState("");

  useEffect(() => {
    api.getPref("terminalMode")
      .then((v) => {
        if (v === "tmux" || v === "sidecar") setMode(v);
      })
      .catch(() => { });
    api.getPref("shellPath").then((v) => {
      if (typeof v === "string") setShellPath(v);
    }).catch(() => { });
    api.getPref("shellArgs").then((v) => {
      if (typeof v === "string") setShellArgs(v);
    }).catch(() => { });
    api.getPref("shellEnv").then((v) => {
      if (typeof v === "string") setShellEnv(v);
    }).catch(() => { });
    api.getPref("terminalFontFamily").then((v) => {
      if (typeof v === "string") setFontFamily(v);
    }).catch(() => { });
    api.getPref("terminalFontSize").then((v) => {
      if (typeof v === "number") setFontSize(String(v));
    }).catch(() => { });
  }, []);

  async function handleModeChange(value: TerminalMode) {
    setMode(value);
    await api.setPref("terminalMode", value);
  }

  const shellPathTimer = useRef<ReturnType<typeof setTimeout>>();
  const shellArgsTimer = useRef<ReturnType<typeof setTimeout>>();
  const shellEnvTimer = useRef<ReturnType<typeof setTimeout>>();
  const fontFamilyTimer = useRef<ReturnType<typeof setTimeout>>();
  const fontSizeTimer = useRef<ReturnType<typeof setTimeout>>();

  function handleShellPathChange(value: string) {
    setShellPath(value);
    clearTimeout(shellPathTimer.current);
    shellPathTimer.current = setTimeout(() => {
      void api.setPref("shellPath", value);
    }, 500);
  }

  function handleShellArgsChange(value: string) {
    setShellArgs(value);
    clearTimeout(shellArgsTimer.current);
    shellArgsTimer.current = setTimeout(() => {
      void api.setPref("shellArgs", value);
    }, 500);
  }

  function handleShellEnvChange(value: string) {
    setShellEnv(value);
    clearTimeout(shellEnvTimer.current);
    shellEnvTimer.current = setTimeout(() => {
      void api.setPref("shellEnv", value);
    }, 500);
  }

  function handleFontFamilyChange(value: string) {
    setFontFamily(value);
    clearTimeout(fontFamilyTimer.current);
    fontFamilyTimer.current = setTimeout(() => {
      void api.setPref("terminalFontFamily", value);
    }, 500);
  }

  function handleFontSizeChange(value: string) {
    setFontSize(value);
    clearTimeout(fontSizeTimer.current);
    fontSizeTimer.current = setTimeout(() => {
      const num = parseInt(value, 10);
      if (num > 0) {
        void api.setPref("terminalFontSize", num);
      } else if (value === "") {
        void api.setPref("terminalFontSize", null);
      }
    }, 500);
  }

  return (
    <div className="space-y-6 p-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Terminal</h2>
        <p className="text-sm text-muted-foreground">
          Changes take effect for new terminals.
        </p>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Terminal backend</p>
        <div className="space-y-1.5">
          {TERMINAL_MODES.map(({ value, label, description, deprecated }) => (
            <button
              key={value}
              type="button"
              onClick={() => { void handleModeChange(value); }}
              className="flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left cursor-pointer"
              style={{
                border: `1px solid ${mode === value
                  ? "var(--foreground)"
                  : "color-mix(in srgb, var(--foreground) 15%, transparent)"}`,
                backgroundColor: mode === value
                  ? "color-mix(in srgb, var(--foreground) 6%, transparent)"
                  : "transparent",
              }}
            >
              <div
                className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                style={{
                  borderColor: mode === value
                    ? "var(--foreground)"
                    : "var(--muted-foreground)",
                }}
              >
                {mode === value && (
                  <div
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: "var(--foreground)" }}
                  />
                )}
              </div>
              <div className="space-y-0.5">
                <p className="text-sm font-medium">{label}</p>
                <p className="text-xs text-muted-foreground">
                  {description}
                  {deprecated && (
                    <span style={{ color: "var(--destructive, #ef4444)" }}>
                      {" "}Deprecated — will be removed in a future release.
                    </span>
                  )}
                </p>
              </div>
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Font</h2>
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Font Family</label>
          <input
            type="text"
            value={fontFamily}
            onChange={(e) => handleFontFamilyChange(e.target.value)}
            placeholder={'Menlo, Monaco, "Courier New", monospace'}
            spellCheck={false}
            className="w-full rounded-md px-3 py-2 text-sm font-mono"
            style={{
              background: "transparent",
              border: "1px solid color-mix(in srgb, var(--foreground) 15%, transparent)",
              color: "var(--foreground)",
            }}
          />
          <p className="text-xs text-muted-foreground">
            CSS font-family value. Use a Nerd Font for icon support.
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Font Size</label>
          <input
            type="number"
            value={fontSize}
            onChange={(e) => handleFontSizeChange(e.target.value)}
            placeholder="12"
            min={6}
            max={32}
            className="w-24 rounded-md px-3 py-2 text-sm font-mono"
            style={{
              background: "transparent",
              border: "1px solid color-mix(in srgb, var(--foreground) 15%, transparent)",
              color: "var(--foreground)",
            }}
          />
        </div>
      </div>

      <div className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Shell</h2>
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Path</label>
          <input
            type="text"
            value={shellPath}
            onChange={(e) => handleShellPathChange(e.target.value)}
            placeholder="default ($SHELL)"
            spellCheck={false}
            className="w-full rounded-md px-3 py-2 text-sm font-mono"
            style={{
              background: "transparent",
              border: "1px solid color-mix(in srgb, var(--foreground) 15%, transparent)",
              color: "var(--foreground)",
            }}
          />
          <p className="text-xs text-muted-foreground">
            Absolute path to the shell binary. Leave empty to use the system default.
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Arguments</label>
          <input
            type="text"
            value={shellArgs}
            onChange={(e) => handleShellArgsChange(e.target.value)}
            placeholder="--login"
            spellCheck={false}
            className="w-full rounded-md px-3 py-2 text-sm font-mono"
            style={{
              background: "transparent",
              border: "1px solid color-mix(in srgb, var(--foreground) 15%, transparent)",
              color: "var(--foreground)",
            }}
          />
          <p className="text-xs text-muted-foreground">
            Space-separated arguments passed to the shell.
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Environment Variables</label>
          <textarea
            value={shellEnv}
            onChange={(e) => handleShellEnvChange(e.target.value)}
            placeholder={"STARSHIP_CONFIG=/path/to/config.toml\nEDITOR=vim"}
            spellCheck={false}
            rows={4}
            className="w-full rounded-md px-3 py-2 text-sm font-mono resize-y"
            style={{
              background: "transparent",
              border: "1px solid color-mix(in srgb, var(--foreground) 15%, transparent)",
              color: "var(--foreground)",
            }}
          />
          <p className="text-xs text-muted-foreground">
            One per line, KEY=VALUE format. Merged with system environment.
          </p>
        </div>
      </div>
    </div>
  );
}

function ControlsPane() {
  return (
    <div className="space-y-6 p-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Keyboard Shortcuts</h2>
      </div>
      <ShortcutList items={SHORTCUTS} />

      <div className="space-y-1 pt-2">
        <h2 className="text-base font-semibold">Mouse Controls</h2>
      </div>
      <ShortcutList items={MOUSE_INPUTS} />
    </div>
  );
}

function WorkspacesPane() {
  const [reposRoot, setReposRoot] = useState("");

  useEffect(() => {
    api.getPref("repos_root").then((v: unknown) => {
      if (typeof v === "string") setReposRoot(v);
    });
  }, []);

  async function handleChangePath() {
    const result = await api.openFolder();
    if (!result || result.length === 0) return;
    const newPath = result[0];
    await api.setPref("repos_root", newPath);
    setReposRoot(newPath);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">Repository Storage</h2>
        <p className="text-sm text-muted-foreground">
          Location where cloned repositories are stored.
        </p>
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium">Storage Path</label>
        <div className="flex items-center gap-2">
          <code className="flex-1 text-xs bg-muted/30 px-3 py-2 rounded-md font-mono truncate">
            {reposRoot || "~/.collaborator/repos/"}
          </code>
          <button
            type="button"
            onClick={handleChangePath}
            className="shrink-0 px-3 py-1.5 text-sm rounded-md bg-accent hover:bg-accent/80 text-foreground font-medium"
          >
            Change
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          New workspaces will be cloned to this directory. Existing workspaces are not moved.
        </p>
      </div>
    </div>
  );
}

type Pane = "appearance" | "terminal" | "workspaces" | "controls";

const NAV_ITEMS: {
  id: Pane;
  label: string;
  icon: typeof Palette;
}[] = [
    { id: "appearance", label: "Appearance", icon: Palette },
    { id: "terminal", label: "Terminal", icon: Terminal },
    { id: "workspaces", label: "Workspaces", icon: FolderOpen },
    { id: "controls", label: "Controls", icon: Keyboard },
  ];

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <div className="flex flex-col items-center gap-0.5">
      <button
        type="button"
        onClick={onClick}
        aria-label="Close"
        className="flex h-[22px] w-[22px] items-center justify-center rounded-full border border-foreground/25 bg-transparent p-0 text-foreground/25 transition-opacity duration-150 hover:text-foreground/60 hover:border-foreground/60 cursor-pointer"
      >
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M3 3L9 9M9 3L3 9"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <span className="text-[11px] tracking-[0.05em] text-foreground/25 select-none pointer-events-none font-mono">
        esc
      </span>
    </div>
  );
}

export default function App() {
  const [activePane, setActivePane] =
    useState<Pane>("appearance");
  const [appVersion, setAppVersion] = useState("");
  const paneRef =
    useRef<HTMLDivElement>(null);

  useEffect(() => {
    const focusInitialControl = () => {
      paneRef.current?.focus();
    };
    focusInitialControl();
    window.addEventListener("focus", focusInitialControl);
    return () =>
      window.removeEventListener("focus", focusInitialControl);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        api.close();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () =>
      window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    api.getAppVersion()
      .then((v) => setAppVersion(v))
      .catch(() => { });
  }, []);

  return (
    <div
      ref={paneRef}
      tabIndex={-1}
      className="flex h-full w-full bg-background text-foreground focus:outline-none"
    >
      {/* Sidebar */}
      <div className="flex w-48 flex-col border-r border-border/50 bg-background p-3 pt-4">
        <div className="flex items-start gap-2 px-2">
          <CloseButton onClick={() => api.close()} />
        </div>

        <div className="px-2 mt-4">
          <h1 className="flex items-center gap-2 text-lg font-semibold">
            <GearSix className="h-5 w-5" />
            Settings
          </h1>
        </div>

        <nav className="mt-3 space-y-0.5">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActivePane(id)}
              className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium ${activePane === id
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
                }`}
            >
              <Icon className="h-4 w-4" />
              <span className="flex-1 text-left">
                {label}
              </span>
            </button>
          ))}
        </nav>

        <div className="flex-1" />

        {appVersion && (
          <div className="px-2">
            <span className="text-[11px] font-mono text-muted-foreground">
              v{appVersion}
            </span>
          </div>
        )}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto">
        {activePane === "appearance" && <AppearancePane />}
        {activePane === "terminal" && <TerminalPane />}
        {activePane === "workspaces" && <WorkspacesPane />}
        {activePane === "controls" && <ControlsPane />}
      </div>
    </div>
  );
}
