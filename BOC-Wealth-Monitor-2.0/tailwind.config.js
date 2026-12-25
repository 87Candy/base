/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          light: '#FF9A44',
          DEFAULT: '#FF7426',
          dark: '#FF5A1F',
        },
        up: '#E54335',
        down: '#0FA968',
        ink: '#1F232B',
        muted: '#8E96A3',
        page: '#F4F5F7',
      },
      boxShadow: {
        card: '0 1px 6px rgba(24, 30, 42, 0.05)',
        fab: '0 8px 20px rgba(255, 116, 38, 0.38)',
      },
    },
  },
  plugins: [],
};
