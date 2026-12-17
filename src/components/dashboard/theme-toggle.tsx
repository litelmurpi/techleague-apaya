"use client";

import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { Moon, Sun } from "lucide-react";
import { THEME_KEY } from "./theme-script";
import { cx } from "./ui";

type Theme = "light" | "dark";

function subscribe(cb: () => void) {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => mo.disconnect();
}
const read = (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

/**
 * Owns data-theme on <html> for the dashboard and login: set while shown, removed when hidden or left,
 * so the landing never inherits the dark theme after client-side navigation. Call once per page root.
 * (cacheComponents keeps a left route mounted but hidden, which runs this cleanup.)
 */
export function useThemeScope() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    let t: string | null = null;
    try {
      t = localStorage.getItem(THEME_KEY);
    } catch {}
    root.dataset.theme = t === "dark" || t === "light" ? t : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    return () => {
      delete root.dataset.theme;
    };
  }, []);
}

/** Follows the OS setting until the user picks a theme; the pick is a UI preference kept in localStorage. */
export function useTheme() {
  const theme = useSyncExternalStore(subscribe, read, () => "light" as Theme);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      if (!localStorage.getItem(THEME_KEY)) document.documentElement.dataset.theme = mq.matches ? "dark" : "light";
    };
    mq.addEventListener("change", follow);
    return () => mq.removeEventListener("change", follow);
  }, []);
  const set = (t: Theme) => {
    document.documentElement.dataset.theme = t;
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      // Private mode: the choice still applies to this page.
    }
  };
  return { theme, set };
}

export function ThemeToggle({ className, showLabel = false }: { className?: string; showLabel?: boolean }) {
  const { theme, set } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  const label = next === "dark" ? "Ganti ke tema gelap" : "Ganti ke tema terang";
  const Icon = theme === "dark" ? Sun : Moon;
  return (
    <button type="button" onClick={() => set(next)} aria-label={label} title={label} className={cx("inline-flex items-center gap-1.5", className)}>
      <Icon className="size-4" aria-hidden="true" />
      {showLabel ? <span>{next === "dark" ? "Gelap" : "Terang"}</span> : null}
    </button>
  );
}
