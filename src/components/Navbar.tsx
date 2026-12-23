import React, { useEffect, useRef, useState } from 'react';
import { Bell, HelpCircle, LogIn, Search, Shield, User, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import { BrandLogo } from './BrandLogo';
import { PWAInstallButton } from './PWAInstallUI';

interface NavbarProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  onOpenSearch: () => void;
  onOpenHelp?: () => void;
}

const NAV_LINKS = [
  { label: 'Home', path: '/' },
  { label: 'Series', path: '/series' },
  { label: 'Novels', path: '/novels' },
  { label: 'Manga', path: '/manga' },
  { label: 'Downloads', path: '/downloads' },
  { label: 'Profile', path: '/profile' },
];

export function Navbar({ currentPath, onNavigate, onOpenSearch, onOpenHelp }: NavbarProps) {
  const { firebaseUser, profile, canAccessAdminConsole, isVerifiedStudent, logout } = useAuth();
  const {
    notifications,
    markNotificationRead,
    markAllNotificationsRead,
    clearNotifications,
  } = useLibrary();
  const { offlineEpisodes, offlineChapters } = useOffline();
  const offlineCount = offlineEpisodes.length + offlineChapters.length;

  const [scrolled, setScrolled] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const notifRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const unreadCount = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (notifRef.current && !notifRef.current.contains(target)) {
        setNotifOpen(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(target)) {
        setUserMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNotifOpen(false);
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const isNavLinkActive = (path: string) => {
    if (path === '/') return currentPath === '/';
    if (path === '/series') {
      return (
        currentPath === '/series' ||
        currentPath === '/anime' ||
        currentPath === '/discover' ||
        currentPath === '/browse' ||
        currentPath === '/genres'
      );
    }
    if (path === '/profile') {
      return currentPath.startsWith('/profile') || currentPath.startsWith('/my-list');
    }
    if (path === '/novels') {
      return currentPath.startsWith('/novel') || currentPath.startsWith('/read-novel');
    }
    if (path === '/manga') {
      return currentPath.startsWith('/manga') || currentPath.startsWith('/read/');
    }
    return currentPath.startsWith(path);
  };

  return (
    <header
      className={`fixed top-0 inset-x-0 z-50 transition-colors duration-200 ${
        scrolled || currentPath !== '/'
          ? 'bg-[#071510]/85 backdrop-blur-xl border-b border-emerald-400/[0.14]'
          : 'bg-gradient-to-b from-[#07130F]/88 via-[#07130F]/45 to-transparent'
      }`}
    >
      <div className="max-w-[1440px] mx-auto px-3 sm:px-8 h-12 sm:h-14 lg:h-16 flex items-center justify-between gap-2 sm:gap-5">
        {/* Zone 1: Brand Wordmark */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('/');
          }}
          className="inline-flex items-center gap-2 text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500 rounded-md"
        >
          <BrandLogo size={30} />
          <span className="font-display text-lg sm:text-xl font-bold tracking-tight text-white">
            Sora Two
          </span>
        </a>

        {/* Zone 2: Primary MovieBox-Inspired Navigation Links */}
        <nav className="hidden lg:flex items-center gap-4 xl:gap-6" aria-label="Main navigation">
          {NAV_LINKS.map((link) => {
            const active = isNavLinkActive(link.path);
            return (
              <a
                key={link.path}
                href={link.path}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(link.path);
                }}
                className={`text-sm font-medium whitespace-nowrap shrink-0 transition-colors py-1 border-b-2 ${
                  active
                    ? 'text-white border-madder-500'
                    : 'text-slate-300 border-transparent hover:text-white'
                }`}
              >
                <span>{link.label}</span>
                {link.path === '/downloads' && offlineCount > 0 && (
                  <span className="ml-1 text-[10px] font-mono text-madder-400">
                    ({offlineCount})
                  </span>
                )}
              </a>
            );
          })}
          {canAccessAdminConsole && (
            <a
              href="/admin"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/admin');
              }}
              className={`inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors py-1 border-b-2 ${
                currentPath.startsWith('/admin')
                  ? 'text-emerald-300 border-emerald-400'
                  : 'text-madder-300 border-transparent hover:text-white'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Admin</span>
            </a>
          )}
        </nav>

        {/* Zone 3: Install App, Search Bar Trigger, Notifications, Auth / Profile */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <div className="hidden md:block shrink-0">
            <PWAInstallButton compact />
          </div>
          {/* Search Trigger */}
          <button
            type="button"
            aria-label="Search anime catalog"
            onClick={onOpenSearch}
            className="hidden sm:inline-flex items-center gap-2 h-8 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] text-xs text-[#98B5A8] hover:text-white transition-colors cursor-pointer"
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Search</span>
          </button>

          <button
            type="button"
            aria-label="Search anime"
            onClick={() => onNavigate('/search')}
            className="sm:hidden min-w-[36px] min-h-[36px] p-1.5 bg-transparent border-0 inline-flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
          >
            <Search className="w-4 h-4" />
          </button>

          {onOpenHelp && (
            <button
              type="button"
              aria-label="Help & About Sora Two (H)"
              title="Help & About Sora Two (H / F1)"
              onClick={onOpenHelp}
              className="min-w-[36px] min-h-[36px] p-1.5 bg-transparent border-0 inline-flex items-center justify-center text-slate-300 hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          )}

          {/* Notifications Popover */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
              aria-expanded={notifOpen}
              onClick={() => setNotifOpen((v) => !v)}
              className="relative min-w-[36px] min-h-[36px] p-1.5 bg-transparent border-0 inline-flex items-center justify-center text-slate-300 hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-madder-500" />
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-64 sm:w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-emerald-400/[0.16] bg-[#0B1D17]/95 backdrop-blur-xl shadow-2xl overflow-hidden z-50">
                <div className="px-3.5 py-2.5 border-b border-emerald-400/[0.12] flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">Notifications</span>
                  <div className="flex items-center gap-2.5">
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllNotificationsRead}
                        className="p-0 bg-transparent border-0 text-[11px] text-madder-400 hover:text-madder-300 font-medium cursor-pointer"
                      >
                        Mark all read
                      </button>
                    )}
                    {notifications.length > 0 && (
                      <button
                        type="button"
                        onClick={clearNotifications}
                        className="p-0 bg-transparent border-0 text-[11px] text-slate-400 hover:text-white font-medium cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      aria-label="Close notifications"
                      className="p-1 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="divide-y divide-white/[0.06] max-h-72 overflow-y-auto">
                  {notifications.length === 0 ? (
                    <div className="px-3 py-5 text-center">
                      <p className="text-xs font-medium text-slate-400">No notifications</p>
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          markNotificationRead(n.id);
                          setNotifOpen(false);
                          if (n.animeSlug && n.episodeId) {
                            onNavigate(`/watch/${n.animeSlug}/${n.episodeId}`);
                          } else if (n.animeSlug) {
                            onNavigate(`/anime/${n.animeSlug}`);
                          }
                        }}
                        className={`w-full text-left px-3 py-2 bg-transparent border-0 hover:text-madder-300 transition-colors cursor-pointer ${
                          n.read ? 'opacity-65' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-white">{n.title}</span>
                          <span className="text-[10px] text-slate-400 font-mono tabular-nums shrink-0">
                            {n.createdAt}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">{n.message}</p>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Auth / Profile Control */}
          {firebaseUser ? (
            <div className="relative" ref={userMenuRef}>
              <button
                type="button"
                aria-label="Open account menu"
                aria-expanded={userMenuOpen}
                onClick={() => setUserMenuOpen((v) => !v)}
                className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-slate-200 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {profile?.photoURL ? (
                  <img
                    src={profile.photoURL}
                    alt={profile.displayName}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 rounded-full object-cover"
                  />
                ) : (
                  <span className="w-7 h-7 rounded-full bg-madder-600/30 text-madder-200 flex items-center justify-center text-xs font-semibold">
                    {(profile?.displayName || 'M').slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="hidden sm:inline text-sm font-medium text-white max-w-[120px] truncate">
                  {profile?.displayName || 'Profile'}
                </span>
                {isVerifiedStudent && (
                  <span title="Verified Student" className="inline-flex items-center">
                    <BrandLogo size={18} />
                  </span>
                )}
              </button>

              {userMenuOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-xl border border-emerald-400/[0.16] bg-[#0B1D17]/95 backdrop-blur-xl shadow-2xl overflow-hidden z-50 py-1 divide-y divide-white/[0.06]">
                  <div className="px-4 py-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-semibold text-white truncate">
                          {profile?.displayName || 'Member'}
                        </p>
                        {isVerifiedStudent && (
                          <span title="Verified Student" className="inline-flex items-center shrink-0">
                            <BrandLogo size={18} />
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 truncate">{firebaseUser.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setUserMenuOpen(false)}
                      aria-label="Close account menu"
                      className="p-1 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="py-1 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        onNavigate('/profile');
                      }}
                      className="w-full text-left px-4 py-2 bg-transparent border-0 text-sm text-slate-200 hover:text-madder-300 flex items-center gap-2.5 cursor-pointer"
                    >
                      <User className="w-4 h-4 text-slate-400" />
                      <span>Profile</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        onNavigate('/profile?section=watchlist');
                      }}
                      className="w-full text-left px-4 py-2 bg-transparent border-0 text-sm text-slate-200 hover:text-madder-300 cursor-pointer"
                    >
                      Watchlist
                    </button>
                    {canAccessAdminConsole && (
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          onNavigate('/admin');
                        }}
                        className="w-full text-left px-4 py-2 bg-transparent border-0 text-sm text-madder-300 hover:text-madder-200 flex items-center gap-2 cursor-pointer"
                      >
                        <Shield className="w-4 h-4" />
                        <span>Admin</span>
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      setUserMenuOpen(false);
                      await logout();
                      onNavigate('/');
                    }}
                    className="w-full text-left px-4 py-2 bg-transparent border-0 text-sm text-amber-300 hover:text-amber-200 cursor-pointer"
                  >
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs sm:text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-400"
            >
              <LogIn className="hidden sm:inline w-4 h-4" />
              <span>Sign In</span>
            </button>
          )}

          {/* Admin Quick Access on Mobile/Tablet */}
          {canAccessAdminConsole && (
            <button
              type="button"
              aria-label="Open admin console"
              onClick={() => onNavigate('/admin')}
              className="lg:hidden min-w-[36px] min-h-[36px] p-1.5 bg-transparent border-0 inline-flex items-center justify-center text-madder-300 hover:text-white cursor-pointer"
            >
              <Shield className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
