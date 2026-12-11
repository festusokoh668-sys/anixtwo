import React from 'react';
import { BookOpen, BookText, Film } from 'lucide-react';

interface MediaCategorySwitcherProps {
  active: 'anime' | 'manga' | 'novels';
  onNavigate: (path: string) => void;
}

export function MediaCategorySwitcher({ active, onNavigate }: MediaCategorySwitcherProps) {
  const tabs = [
    {
      id: 'anime' as const,
      label: 'Anime',
      to: '/anime',
      icon: Film,
    },
    {
      id: 'manga' as const,
      label: 'Manga',
      to: '/manga',
      icon: BookOpen,
    },
    {
      id: 'novels' as const,
      label: 'Novels',
      to: '/novels',
      icon: BookText,
    },
  ];

  return (
    <div
      className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/20 bg-[#0A0F0D]/95 p-1 backdrop-blur-md"
      aria-label="Unified Content Switcher"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const isActive = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onNavigate(tab.to)}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition-all cursor-pointer border-0 sm:text-sm ${
              isActive
                ? 'bg-[#059669] text-white shadow-md shadow-[#10B981]/25'
                : 'bg-transparent text-emerald-100/80 hover:bg-emerald-500/15 hover:text-white'
            }`}
          >
            <Icon className="h-4 w-4" />
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
