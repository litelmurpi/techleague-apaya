"use client";

import { THEME_SCRIPT } from "./theme-script";

/** Sets the theme before paint on a full page load. On a client-side navigation React would refuse to run it, and useThemeScope does the same job there. */
export function ThemeBoot() {
  return <script type={typeof window === "undefined" ? "text/javascript" : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />;
}
