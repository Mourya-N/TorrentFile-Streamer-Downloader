/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', 'SF Pro Display', 'Inter', 'Segoe UI', 'sans-serif'],
        mono: ['SF Mono', 'JetBrains Mono', 'Menlo', 'monospace'],
      },
      colors: {
        cinema: {
          bg: '#09090b',
          surface: '#111115',
          elevated: '#18181d',
          border: 'rgba(255,255,255,0.08)',
          accent: '#3b82f6',
          glow: '#60a5fa',
        },
      },
    },
  },
  plugins: [],
};
