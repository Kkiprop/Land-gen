'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { FiArrowRight, FiFileText, FiGrid, FiImage, FiLayout, FiLoader, FiLogOut, FiPlusSquare, FiRefreshCw, FiSearch, FiSettings } from 'react-icons/fi';

import { DashboardChrome } from './dashboard-chrome';

export interface DashboardUser {
  id: string;
  email: string;
  name?: string;
}

export interface DashboardSite {
  id: string;
  name: string;
  createdAt: string;
  previewUrl: string;
  adminUrl: string;
  template?: {
    id: string;
    label: string;
    source: 'user' | 'auto';
  };
}

export interface UserImageMeta {
  id: string;
  filename: string;
  mimetype?: string;
  name: string;
  alt: string;
}

type ActiveNav = 'overview' | 'sites' | 'assets';

interface DashboardContextValue {
  user: DashboardUser;
  sites: DashboardSite[];
  images: UserImageMeta[];
  error: string | null;
  refreshing: boolean;
  uploading: boolean;
  busyImageId: string | null;
  refreshDashboard: () => Promise<void>;
  logout: () => Promise<void>;
  uploadImage: (file: File, name: string, alt: string) => Promise<void>;
  deleteImage: (imageId: string) => Promise<void>;
  setError: (value: string | null) => void;
}

const DashboardContext = createContext<DashboardContextValue | null>(null);

function getDashboardMeta(pathname: string): { activeNav: ActiveNav; title: string; subtitle: string; sectionLabel: string } {
  if (pathname.startsWith('/dashboard/sites')) {
    return {
      activeNav: 'sites',
      title: 'Recent sites',
      subtitle: 'Browse generated projects and jump directly into preview or admin.',
      sectionLabel: 'Projects',
    };
  }

  if (pathname.startsWith('/dashboard/assets')) {
    return {
      activeNav: 'assets',
      title: 'Assets',
      subtitle: 'Upload and remove media available to your generated sites.',
      sectionLabel: 'Assets',
    };
  }

  return {
    activeNav: 'overview',
    title: 'Create site',
    subtitle: 'Build a new landing page from a structured prompt.',
    sectionLabel: 'New project',
  };
}

export function DashboardLoadingState() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-12 text-sm text-slate-500">
      <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2">
        <FiRefreshCw className="h-4 w-4 animate-spin text-sky-500" />
        <span>Loading dashboard&hellip;</span>
      </div>
    </main>
  );
}

export function DashboardSignedOutState() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-12">
      <section className="rounded-3xl border border-slate-200 bg-white p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">Authentication required</p>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight text-slate-950">Sign in to open your workspace</h1>
        <Link href="/" className="mt-6 inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-medium text-white">
          Go to sign in
          <FiArrowRight className="h-4 w-4" />
        </Link>
      </section>
    </main>
  );
}

export function DashboardLayoutShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/dashboard';
  const meta = useMemo(() => getDashboardMeta(pathname), [pathname]);

  const [user, setUser] = useState<DashboardUser | null>(null);
  const [sites, setSites] = useState<DashboardSite[]>([]);
  const [images, setImages] = useState<UserImageMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busyImageId, setBusyImageId] = useState<string | null>(null);

  async function loadDashboard(showFullLoader = false) {
    if (showFullLoader) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);

    try {
      const [meRes, sitesRes, imagesRes] = await Promise.all([
        fetch('/api/auth/me', { cache: 'no-store' }),
        fetch('/api/user-sites', { cache: 'no-store' }),
        fetch('/api/user-images', { cache: 'no-store' }),
      ]);

      if (meRes.status === 401) {
        setUser(null);
        setSites([]);
        setImages([]);
        return;
      }

      if (!meRes.ok) {
        throw new Error('Failed to load your session.');
      }

      const meData = await meRes.json();
      setUser(meData.user || null);

      if (sitesRes.ok) {
        const siteData = await sitesRes.json();
        setSites(Array.isArray(siteData.sites) ? siteData.sites : []);
      } else {
        setSites([]);
      }

      if (imagesRes.ok) {
        const imageData = await imagesRes.json();
        setImages(Array.isArray(imageData.images) ? imageData.images : []);
      } else {
        setImages([]);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load dashboard.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void loadDashboard(true);
  }, []);

  async function refreshDashboard() {
    await loadDashboard(false);
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/';
  }

  async function uploadImage(file: File, name: string, alt: string) {
    setUploading(true);
    setError(null);

    const formData = new FormData();
    formData.append('file', file);

    try {
      const uploadRes = await fetch('/api/user-images/upload', {
        method: 'POST',
        body: formData,
      });

      if (!uploadRes.ok) {
        throw new Error('Upload failed');
      }

      const data = await uploadRes.json();
      const nextImages = [
        ...images,
        {
          id: data.id,
          filename: data.filename,
          mimetype: data.mimetype,
          name,
          alt,
        },
      ];

      setImages(nextImages);

      const syncRes = await fetch('/api/user-images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: nextImages }),
      });

      if (!syncRes.ok) {
        throw new Error('Failed to save image metadata');
      }
    } catch (err: any) {
      setError(err?.message || 'Image upload failed.');
      await loadDashboard(false);
    } finally {
      setUploading(false);
    }
  }

  async function deleteImage(imageId: string) {
    setBusyImageId(imageId);
    setError(null);

    try {
      const res = await fetch(`/api/user-images/${imageId}`, { method: 'DELETE' });
      if (!res.ok) {
        throw new Error('Failed to delete asset');
      }

      setImages((current) => current.filter((image) => image.id !== imageId));
    } catch (err: any) {
      setError(err?.message || 'Failed to delete asset.');
    } finally {
      setBusyImageId(null);
    }
  }

  const contextValue = useMemo<DashboardContextValue | null>(() => {
    if (!user) {
      return null;
    }

    return {
      user,
      sites,
      images,
      error,
      refreshing,
      uploading,
      busyImageId,
      refreshDashboard,
      logout,
      uploadImage,
      deleteImage,
      setError,
    };
  }, [user, sites, images, error, refreshing, uploading, busyImageId]);

  if (loading) {
    return <DashboardLoadingState />;
  }

  if (!user || !contextValue) {
    return <DashboardSignedOutState />;
  }

  return (
    <DashboardContext.Provider value={contextValue}>
      <DashboardChrome
        sidebarHeader={{
          title: user.name || 'Workspace',
          subtitle: user.email,
        }}
        navItems={[
          { href: '/dashboard', label: 'Overview', icon: <FiGrid className="h-4 w-4" />, active: meta.activeNav === 'overview' },
          { href: '/dashboard/sites', label: 'Sites', icon: <FiLayout className="h-4 w-4" />, badge: String(sites.length), active: meta.activeNav === 'sites' },
          { href: '/dashboard/assets', label: 'Assets', icon: <FiImage className="h-4 w-4" />, badge: String(images.length), active: meta.activeNav === 'assets' },
          { href: '/dashboard', label: 'Briefs', icon: <FiFileText className="h-4 w-4" /> },
          { href: '/dashboard', label: 'Settings', icon: <FiSettings className="h-4 w-4" /> },
        ]}
        quickAction={{ href: '/dashboard#prompt-builder', label: 'New site', icon: <FiPlusSquare className="h-4 w-4" /> }}
        sectionHeader={{
          label: meta.sectionLabel,
          title: meta.title,
          subtitle: meta.subtitle,
        }}
        metrics={[
          { label: 'Sites', value: String(sites.length), icon: <FiLayout className="h-4 w-4" /> },
          { label: 'Assets', value: String(images.length), icon: <FiImage className="h-4 w-4" /> },
        ]}
        error={error}
        refreshing={refreshing}
        onRefresh={() => void refreshDashboard()}
        onSignOut={() => void logout()}
      >
        {children}
      </DashboardChrome>
    </DashboardContext.Provider>
  );
}

export function useDashboardData() {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error('useDashboardData must be used within DashboardLayoutShell.');
  }

  return context;
}

