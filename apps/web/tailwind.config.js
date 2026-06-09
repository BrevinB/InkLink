/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#0b0712',
          900: '#140d22',
          800: '#1e1436',
          700: '#2a1d4d',
          500: '#6d4bd1',
          300: '#a98bf0',
        },
        lore: '#f5c542',
      },
    },
  },
  plugins: [],
};
