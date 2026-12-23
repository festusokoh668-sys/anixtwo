import React from 'react';
import { BookOpen, BookText, Download, Home, Tv, User } from 'lucide-react';

interface MobileBottomNavProps {
  currentPath: string;
  onNavigate: (path: string) => void;
}

const MOBILE_TABS = [
  { label: 'Home', path: '/', icon: Home },
  { label: 'Series', path: '/series', icon: Tv },
  { label: 'Manga', path: '/manga', icon: BookOpen },
  { label: 'Read', path: '/novels', icon: BookText },
  { label: 'Downloads', path: '/downloads', icon: Download },
  { label: 'Profile', path: '/profile', icon: User },
] as const;

export function MobileBottomNav({ currentPath, onNavigate }: MobileBottomNavProps) {
  const isTabActive = (path: string) => {
    if (path === '/') return currentPath === '/';
    if (path === '/series') {
      return (
        currentPath.startsWith('/discover') ||
        currentPath.startsWith('/browse') ||
        currentPath.startsWith('/anime') ||
        currentPath.startsWith('/series') ||
        currentPath.startsWith('/genres')
      );
    }
    if (path === '/profile') {
      return currentPath.startsWith('/profile') || currentPath.startsWith('/my-list');
    }
    if (path === '/manga') {
      return currentPath.startsWith('/manga') || currentPath.startsWith('/read/');
    }
    if (path === '/novels') {
      return currentPath.startsWith('/novel') || currentPath.startsWith('/read-novel');
    }
    return currentPath.startsWith(path);
  };

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="lg:hidden fixed bottom-0 left-0 right-0 z-[60] min-h-[56px] pb-[env(safe-area-inset-bottom)] bg-[#071510]/95 backdrop-blur-xl border-t border-emerald-400/[0.18] shadow-[0_-8px_24px_rgba(0,0,0,0.45)] px-1 flex items-center"
    >
      {MOBILE_TABS.map((tab) => {
        const Icon = tab.icon;
        const active = isTabActive(tab.path);
        return (
          <button
            key={tab.path}
            type="button"
            onClick={() => onNavigate(tab.path)}
            aria-current={active ? 'page' : undefined}
            className={`flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 min-h-[48px] py-1.5 px-0.5 bg-transparent border-0 transition-colors cursor-pointer ${
              active ? 'text-madder-400' : 'text-[#98B5A8] hover:text-white'
            }`}
          >
            <Icon className={`w-[18px] h-[18px] sm:w-5 sm:h-5 shrink-0 ${active ? 'stroke-[2.4]' : ''}`} />
            <span className="text-[9.5px] sm:text-[10px] font-medium tracking-tight leading-none truncate max-w-full">
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
