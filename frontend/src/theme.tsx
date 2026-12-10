import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Role } from "./auth";

export type Theme = "day" | "night";

const STORAGE_KEY = "creditsetu-theme";

/** Officers (and admin, supervisor, compliance) work at night; applicants and researchers by
 *  day; the public landing and the sign-in pages (no role yet) are day-first, in the Bharat palette's peach-to-lavender wash.
 *  A theme the visitor chose always wins. */
export function defaultThemeForRole(role: Role | undefined): Theme {
  return role === "officer" ? "night" : "day";
}

function readStoredTheme(): Theme | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === "day" || value === "night" ? value : null;
  } catch {
    return null;
  }
}

interface ThemeContextValue {
  theme: Theme;
  /** True once the visitor has chosen a theme explicitly. */
  hasExplicitChoice: boolean;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ role, children }: { role: Role | undefined; children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => readStoredTheme() ?? defaultThemeForRole(role));
  const [hasExplicitChoice, setHasExplicitChoice] = useState<boolean>(() => readStoredTheme() !== null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    // The browser / WebView chrome colour follows the theme's --bg token (no raw colour here).
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    if (bg) {
      let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "theme-color";
        document.head.appendChild(meta);
      }
      meta.content = bg;
    }
  }, [theme]);

  // A role default only applies while the visitor has not overridden the theme.
  useEffect(() => {
    if (!hasExplicitChoice) setThemeState(defaultThemeForRole(role));
  }, [role, hasExplicitChoice]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    setHasExplicitChoice(true);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* storage can be unavailable in private mode */
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((current) => {
      const next: Theme = current === "day" ? "night" : "day";
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* ignore */
      }
      return next;
    });
    setHasExplicitChoice(true);
  }, []);

  const value = useMemo(
    () => ({ theme, hasExplicitChoice, setTheme, toggleTheme }),
    [theme, hasExplicitChoice, setTheme, toggleTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
