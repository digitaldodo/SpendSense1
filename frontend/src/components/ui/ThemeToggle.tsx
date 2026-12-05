"use client";

import { useSyncExternalStore } from "react";

function subscribe(callback: () => void) {
  if (typeof window === "undefined") return () => {};

  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });
  window.addEventListener("storage", callback);
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", callback);

  return () => {
    observer.disconnect();
    window.removeEventListener("storage", callback);
    media.removeEventListener("change", callback);
  };
}

function getSnapshot(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const root = document.documentElement;
  if (root.classList.contains("dark") || root.getAttribute("data-theme") === "dark") return "dark";
  if (root.classList.contains("light") || root.getAttribute("data-theme") === "light") return "light";
  try {
    const saved = localStorage.getItem("theme");
    if (saved === "light") return "light";
    if (saved === "dark") return "dark";
  } catch {
    // ignore storage errors
  }
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

function getServerSnapshot(): "light" | "dark" {
  return "light";
}

export interface ThemeToggleProps {
  className?: string;
  compact?: boolean;
  disabled?: boolean;
}

export function ThemeToggle({ className = "", compact = false, disabled = false }: ThemeToggleProps) {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const setTheme = (targetTheme: "light" | "dark") => {
    if (disabled) return;
    const root = document.documentElement;
    if (targetTheme === "dark") {
      root.classList.remove("light");
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
      root.classList.add("light");
    }
    root.setAttribute("data-theme", targetTheme);
    root.style.colorScheme = targetTheme;

    const themeColor = targetTheme === "light" ? "#FBFBF9" : "#0C0A09";
    document.querySelectorAll('meta[name="theme-color"]').forEach((tag) => {
      tag.removeAttribute("media");
      tag.setAttribute("content", themeColor);
    });

    try {
      localStorage.setItem("theme", targetTheme);
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div
      role="group"
      aria-label="Appearance & Theme selection"
      aria-disabled={disabled || undefined}
      className={`${
        compact
          ? "inline-grid shrink-0 grid-cols-2"
          : "grid w-full min-w-0 grid-cols-1 min-[380px]:grid-cols-2"
      } items-stretch gap-1 p-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] ${
        compact ? "text-[11px]" : "text-xs"
      } font-medium ${disabled ? "opacity-60" : ""} ${className}`}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => setTheme("light")}
        aria-pressed={theme === "light"}
        className={`flex min-w-0 ${
          compact ? "min-h-8 px-3 py-1 whitespace-nowrap" : "min-h-9 px-3.5 py-2"
        } items-center justify-center gap-2 rounded-md text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 ${
          theme === "light"
            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs border border-[var(--border-strong)]"
            : "text-[var(--text-secondary)] border border-transparent hover:text-[var(--text-primary)] hover:bg-[var(--state-hover-overlay)]"
        }`}
      >
        <span
          className="w-2.5 h-2.5 rounded-full bg-[var(--brand-copper)] ring-1 ring-black/15 shrink-0"
          aria-hidden="true"
        />
        <span className="min-w-0 break-words leading-snug">
          {compact ? "Paper" : "Light (Warm Paper)"}
        </span>
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={() => setTheme("dark")}
        aria-pressed={theme === "dark"}
        className={`flex min-w-0 ${
          compact ? "min-h-8 px-3 py-1 whitespace-nowrap" : "min-h-9 px-3.5 py-2"
        } items-center justify-center gap-2 rounded-md text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 ${
          theme === "dark"
            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold shadow-xs border border-[var(--border-strong)]"
            : "text-[var(--text-secondary)] border border-transparent hover:text-[var(--text-primary)] hover:bg-[var(--state-hover-overlay)]"
        }`}
      >
        <span
          className="w-2.5 h-2.5 rounded-full bg-[#181615] dark:bg-[#6EE7B7] ring-1 ring-black/20 dark:ring-white/25 shrink-0"
          aria-hidden="true"
        />
        <span className="min-w-0 break-words leading-snug">
          {compact ? "Obsidian" : "Dark (Obsidian)"}
        </span>
      </button>
    </div>
  );
}
