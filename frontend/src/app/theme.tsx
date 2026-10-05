import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type Theme = "light" | "dark";
type ThemeApi = {
  theme: Theme | null;
  toggle: () => void;
  /** null goes back to following the OS. */
  setTheme: (theme: Theme | null) => void;
};

const ThemeContext = createContext<ThemeApi | null>(null);

/** null means "follow the OS", which is what the stylesheet does with no data-theme set. */
function readStoredTheme(): Theme | null {
  try {
    const v = localStorage.getItem("theme");
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Applies the stored theme for the whole app, not just the pages inside Layout: /login and
 * the setup wizard render outside it, and used to ignore an explicit light choice entirely.
 * public/theme.js does the same thing before first paint to avoid the flash.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme | null>(() => readStoredTheme());

  useEffect(() => {
    if (theme) document.documentElement.setAttribute("data-theme", theme);
    else document.documentElement.removeAttribute("data-theme");
  }, [theme]);

  const choose = useCallback((next: Theme | null) => {
    try {
      if (next) localStorage.setItem("theme", next);
      else localStorage.removeItem("theme");
    } catch {
      /* storage unavailable */
    }
    setTheme(next);
  }, []);
  const toggle = useCallback(
    () => choose(theme === "dark" ? "light" : "dark"),
    [theme, choose],
  );

  const api = useMemo(
    () => ({ theme, toggle, setTheme: choose }),
    [theme, toggle, choose],
  );
  return <ThemeContext.Provider value={api}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeApi {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeProvider");
  return ctx;
}
