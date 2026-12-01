import { twMerge } from 'tailwind-merge';

export const theme = {
  primary: ['#4F6BFF', '#7C5CFF', '#2DD4BF'],
  background: ['#F6F7FB', '#FFFFFF', '#111827'],
  text: ['#1F2937', '#4B5563', '#9CA3AF'],
  functional: ['#16A34A', '#F59E0B', '#EF4444', '#0EA5E9']
} as const;

export function cn(...classes: Array<string | false | null | undefined>): string {
  return twMerge(classes.filter(Boolean).join(' '));
}

export const glassCardClass =
  'rounded-2xl border border-white/70 bg-white/75 shadow-[0_16px_40px_rgba(79,107,255,0.10)] backdrop-blur-xl';

export const primaryButtonClass =
  'inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#4F6BFF] to-[#7C5CFF] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_10px_24px_rgba(79,107,255,0.24)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_rgba(79,107,255,0.32)] active:translate-y-0 focus:outline-none focus:ring-2 focus:ring-[#7C5CFF]/40 disabled:cursor-not-allowed disabled:opacity-60';

export const ghostButtonClass =
  'inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#4F6BFF]/15 bg-white/60 px-4 py-2.5 text-sm font-medium text-[#4B5563] transition-all duration-200 hover:border-[#4F6BFF]/40 hover:bg-white hover:text-[#4F6BFF] focus:outline-none focus:ring-2 focus:ring-[#4F6BFF]/20 disabled:cursor-not-allowed disabled:opacity-60';

export const inputClass =
  'w-full rounded-xl border border-[#4F6BFF]/15 bg-white/80 px-3.5 py-2.5 text-sm text-[#1F2937] outline-none transition-all placeholder:text-[#9CA3AF] focus:border-[#4F6BFF]/50 focus:ring-2 focus:ring-[#4F6BFF]/10';

export const badgeClass =
  'inline-flex items-center gap-1.5 rounded-full border border-white/70 bg-white/70 px-2.5 py-1 text-xs font-medium text-[#4B5563] backdrop-blur';
