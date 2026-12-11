import React from 'react';
import { BookOpen, Bookmark, Compass, Download, Home, User } from 'lucide-react';

interface MobileBottomNavProps {
  currentPath: string;
  onNavigate: (path: string) => void;
}

const MOBILE_TABS = [
  { label: 'Home', path: '/', icon: Home },
  { label: 'Explore', path: '/anime', icon: Compass },
  { label: 'Read', path: '/manga', icon: BookOpen },
  { label: 'Downloads', path: '/downloads', icon: Download },
  { label: 'My List', path: '/my-list', icon: Bookmark },
  { label: 'Profile', path: '/profile', icon: User },
] as const;

export function MobileBottomNav({ currentPath, onNavigate }: MobileBottomNavProps) {
  const isTabActive = (path: string) => {
    if (path === '/') return currentPath === '/';
    if (path === '/anime') {
      return (
        currentPath.startsWith('/discover') ||
        currentPath.startsWith('/browse') ||
        currentPath.startsWith('/anime') ||
        currentPath.startsWith('/movies') ||
        currentPath.startsWith('/series') ||
        currentPath.startsWith('/genres')
      );
    }
    if (path === '/manga') {
      return (
        currentPath.startsWith('/manga') ||
        currentPath.startsWith('/read') ||
        currentPath.startsWith('/novel') ||
        currentPath.startsWith('/read-novel')
      );
    }
    return currentPath.startsWith(path);
  };

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="lg:hidden fixed bottom-0 inset-x-0 z-50 min-h-[56px] pb-[env(safe-area-inset-bottom)] bg-[#0A0F0D]/95 backdrop-blur-md border-t border-emerald-400/15 px-1 flex items-center"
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
            className={`flex-1 flex flex-col items-center justify-center gap-0.5 min-h-[48px] py-1.5 px-0.5 bg-transparent border-0 transition-colors cursor-pointer ${
              active ? 'text-madder-400' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon className={`w-5 h-5 shrink-0 ${active ? 'stroke-[2.4]' : ''}`} />
            <span className="text-[10px] font-medium tracking-tight leading-none truncate max-w-full">
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
