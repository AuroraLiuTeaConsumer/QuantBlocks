import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        // Surfaces
        surface: {
          DEFAULT: "var(--surface)",
          alt: "var(--surface-2)",
        },
        ink: {
          1: "var(--text-1)",
          2: "var(--text-2)",
          3: "var(--text-3)",
          4: "var(--text-4)",
        },
        line: {
          DEFAULT: "var(--border)",
          strong: "var(--border-2)",
          hair: "var(--hairline)",
        },
        sage: {
          DEFAULT: "var(--sage)",
          bg: "var(--sage-bg)",
          ink: "var(--sage-ink)",
          dot: "var(--sage-dot)",
        },
        secondary: {
          DEFAULT: "var(--secondary)",
          hover: "var(--secondary-hover)",
        },
        // Accents (TradingView-inspired)
        accent: {
          DEFAULT: "var(--accent)",
          ink: "var(--accent-ink)",
          line: "var(--accent-line)",
          bg: "var(--accent-bg)",
          border: "var(--accent-border)",
        },
        profit: {
          DEFAULT: "var(--green)",
          mark: "var(--green-mark)",
          bg: "var(--green-bg)",
        },
        loss: {
          DEFAULT: "var(--red)",
          mark: "var(--red-mark)",
          ink: "var(--red-ink)",
          bg: "var(--red-bg)",
        },
        indicator: {
          DEFAULT: "var(--purple)",
          bg: "var(--purple-bg)",
        },
        warn: {
          DEFAULT: "var(--amber)",
          bg: "var(--amber-bg)",
        },
      },
      fontFamily: {
        sans: ["var(--font-dm-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-dm-mono)", "system-ui", "sans-serif"],
        code: ["var(--font-code)", "ui-monospace", "monospace"],
      },
      boxShadow: {
        card: "0 1px 3px rgba(0,0,0,0.04)",
        "card-hover": "0 3px 12px rgba(4,6,12,0.06)",
        float: "0 8px 32px rgba(0,0,0,0.13), 0 1px 4px rgba(0,0,0,0.05)",
      },
      animation: {
        "fade-in": "fadeIn 0.15s ease",
        "soft-pulse": "softPulse 1.4s ease-in-out infinite",
      },
      keyframes: {
        fadeIn: {
          from: { opacity: "0", transform: "translateY(4px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        softPulse: {
          "0%, 100%": { opacity: "1" },
          "50%": { opacity: "0.3" },
        },
      },
    },
  },
  plugins: [],
};

export default config;
