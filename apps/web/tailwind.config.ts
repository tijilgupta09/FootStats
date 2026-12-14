import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: ['class'],
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-space-grotesk)', 'Space Grotesk', 'system-ui', 'sans-serif'],
        mono: ['var(--font-jetbrains-mono)', 'JetBrains Mono', 'ui-monospace', 'monospace'],
      },
      colors: {
        obsidian: '#070B0E',
        surface: '#0C1217',
        'surface-elevated': '#111A22',
        'pitch-emerald': '#10B981',
        'pitch-neon': '#00E599',
        'away-cyan': '#38BDF8',
        'flash-gold': '#F59E0B',
      },
    },
  },
  plugins: [],
};

export default config;
