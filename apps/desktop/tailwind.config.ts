import type { Config } from 'tailwindcss';
import animate from 'tailwindcss-animate';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}', '../../packages/ui/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          blue: '#4F6BFF',
          violet: '#7C5CFF',
          teal: '#2DD4BF'
        },
        ink: {
          DEFAULT: '#1F2937',
          muted: '#4B5563',
          faint: '#9CA3AF'
        }
      },
      fontFamily: {
        sans: ['"Source Han Sans SC"', '"Noto Sans SC"', '"Microsoft YaHei"', 'sans-serif']
      },
      boxShadow: {
        glass: '0 16px 40px rgba(79,107,255,0.10)',
        glow: '0 14px 30px rgba(79,107,255,0.32)'
      },
      keyframes: {
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' }
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' }
        }
      },
      animation: {
        'fade-up': 'fade-up 0.35s ease-out both',
        shimmer: 'shimmer 2.4s linear infinite'
      }
    }
  },
  plugins: [animate]
} satisfies Config;
