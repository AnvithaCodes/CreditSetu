import { useMemo } from "react";
import { useTheme } from "../theme";

export interface ThemePalette {
  bg: string;
  surface: string;
  surface2: string;
  border: string;
  borderStrong: string;
  ink: string;
  inkMuted: string;
  inkSubtle: string;
  accent: string;
  accent2: string;
  accentSoft: string;
  onAccent: string;
  cyan: string;
  approve: string;
  approveBg: string;
  refer: string;
  referBg: string;
  reject: string;
  rejectBg: string;
  qrBg: string;
  qrInk: string;
  /** The chart palette (tokens --chart-*): the only colours a chart series may use. */
  chart: ChartPalette;
  /** The chart palette in series order: indigo, cyan, saffron, success. */
  series: string[];
}

export interface ChartPalette {
  indigo: string;
  cyan: string;
  saffron: string;
  success: string;
}

function cssVar(style: CSSStyleDeclaration | null, name: string): string {
  return style?.getPropertyValue(name).trim() || "";
}

export function readThemePalette(): ThemePalette {
  const style =
    typeof window !== "undefined" && typeof document !== "undefined"
      ? window.getComputedStyle(document.documentElement)
      : null;
  const accent = cssVar(style, "--accent");
  const cyan = cssVar(style, "--cyan");
  const approve = cssVar(style, "--approve");
  const refer = cssVar(style, "--refer");
  const accent2 = cssVar(style, "--accent-2");
  const reject = cssVar(style, "--reject");
  const inkMuted = cssVar(style, "--ink-muted");
  const borderStrong = cssVar(style, "--border-strong");
  const chart: ChartPalette = {
    indigo: cssVar(style, "--chart-indigo"),
    cyan: cssVar(style, "--chart-cyan"),
    saffron: cssVar(style, "--chart-saffron"),
    success: cssVar(style, "--chart-success"),
  };

  return {
    bg: cssVar(style, "--bg"),
    surface: cssVar(style, "--surface"),
    surface2: cssVar(style, "--surface-2"),
    border: cssVar(style, "--border"),
    borderStrong,
    ink: cssVar(style, "--ink"),
    inkMuted,
    inkSubtle: cssVar(style, "--ink-subtle"),
    accent,
    accent2,
    accentSoft: cssVar(style, "--accent-soft"),
    onAccent: cssVar(style, "--on-accent"),
    cyan,
    approve,
    approveBg: cssVar(style, "--approve-bg"),
    refer,
    referBg: cssVar(style, "--refer-bg"),
    reject,
    rejectBg: cssVar(style, "--reject-bg"),
    qrBg: cssVar(style, "--qr-bg"),
    qrInk: cssVar(style, "--qr-ink"),
    chart,
    series: [chart.indigo, chart.cyan, chart.saffron, chart.success],
  };
}

export function useThemePalette(): ThemePalette {
  const { theme } = useTheme();
  return useMemo(() => readThemePalette(), [theme]);
}
