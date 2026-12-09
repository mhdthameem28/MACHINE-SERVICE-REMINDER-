import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  ORTHO_WALLPAPER_PRESETS,
  WallpaperIntensity,
  WallpaperPresetId,
} from '../lib/wallpapers';

const STORAGE_KEY = 'forgeflow_ortho_wallpaper_v1';

export interface WallpaperPreferences {
  presetId: WallpaperPresetId;
  customImageUrl: string | null;
  customImageName: string | null;
  intensity: WallpaperIntensity;
  showInWorkspace: boolean;
  showOnLogin: boolean;
}

const DEFAULT_PREFERENCES: WallpaperPreferences = {
  presetId: 'titanium-studio',
  customImageUrl: null,
  customImageName: null,
  intensity: 'subtle',
  showInWorkspace: true,
  showOnLogin: true,
};

function loadStoredPreferences(): WallpaperPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<WallpaperPreferences>;
    const validPresetIds: WallpaperPresetId[] = [
      'none',
      'titanium-studio',
      'cad-blueprint',
      'stainless-tray',
      'anodized-dark',
      'custom',
    ];
    const presetId: WallpaperPresetId = validPresetIds.includes(
      parsed.presetId as WallpaperPresetId
    )
      ? (parsed.presetId as WallpaperPresetId)
      : DEFAULT_PREFERENCES.presetId;

    const validIntensities: WallpaperIntensity[] = ['subtle', 'balanced', 'rich'];
    const intensity: WallpaperIntensity = validIntensities.includes(
      parsed.intensity as WallpaperIntensity
    )
      ? (parsed.intensity as WallpaperIntensity)
      : DEFAULT_PREFERENCES.intensity;

    const customImageUrl =
      typeof parsed.customImageUrl === 'string' && parsed.customImageUrl.startsWith('data:image/')
        ? parsed.customImageUrl
        : null;

    return {
      presetId: presetId === 'custom' && !customImageUrl ? 'titanium-studio' : presetId,
      customImageUrl,
      customImageName:
        typeof parsed.customImageName === 'string' ? parsed.customImageName : null,
      intensity,
      showInWorkspace:
        typeof parsed.showInWorkspace === 'boolean' ? parsed.showInWorkspace : true,
      showOnLogin: typeof parsed.showOnLogin === 'boolean' ? parsed.showOnLogin : true,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export interface ActiveWallpaperInfo {
  presetId: WallpaperPresetId;
  imageUrl: string | null;
  label: string;
  tone: 'light' | 'dark';
}

interface WallpaperContextValue {
  preferences: WallpaperPreferences;
  activeWallpaper: ActiveWallpaperInfo;
  setPreset: (presetId: WallpaperPresetId) => void;
  setCustomWallpaper: (imageUrl: string, fileName: string) => void;
  setIntensity: (intensity: WallpaperIntensity) => void;
  setShowInWorkspace: (value: boolean) => void;
  setShowOnLogin: (value: boolean) => void;
  resetDefaults: () => void;
  storageWarning: string | null;
  clearStorageWarning: () => void;
}

const WallpaperContext = createContext<WallpaperContextValue | null>(null);

export const WallpaperProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [preferences, setPreferences] = useState<WallpaperPreferences>(() =>
    loadStoredPreferences()
  );
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      setStorageWarning(
        'Could not persist the custom wallpaper in browser storage because the image exceeded storage quota. Try a smaller photo.'
      );
    }
  }, [preferences]);

  const setPreset = useCallback((presetId: WallpaperPresetId) => {
    setStorageWarning(null);
    setPreferences((prev) => ({ ...prev, presetId }));
  }, []);

  const setCustomWallpaper = useCallback((imageUrl: string, fileName: string) => {
    setStorageWarning(null);
    setPreferences((prev) => ({
      ...prev,
      presetId: 'custom',
      customImageUrl: imageUrl,
      customImageName: fileName,
    }));
  }, []);

  const setIntensity = useCallback((intensity: WallpaperIntensity) => {
    setPreferences((prev) => ({ ...prev, intensity }));
  }, []);

  const setShowInWorkspace = useCallback((showInWorkspace: boolean) => {
    setPreferences((prev) => ({ ...prev, showInWorkspace }));
  }, []);

  const setShowOnLogin = useCallback((showOnLogin: boolean) => {
    setPreferences((prev) => ({ ...prev, showOnLogin }));
  }, []);

  const resetDefaults = useCallback(() => {
    setStorageWarning(null);
    setPreferences(DEFAULT_PREFERENCES);
  }, []);

  const clearStorageWarning = useCallback(() => {
    setStorageWarning(null);
  }, []);

  const activeWallpaper = useMemo<ActiveWallpaperInfo>(() => {
    if (preferences.presetId === 'none') {
      return {
        presetId: 'none',
        imageUrl: null,
        label: 'Neutral Slate',
        tone: 'light',
      };
    }
    if (preferences.presetId === 'custom' && preferences.customImageUrl) {
      return {
        presetId: 'custom',
        imageUrl: preferences.customImageUrl,
        label: preferences.customImageName || 'Custom Implant Photo',
        tone: 'dark',
      };
    }
    const preset =
      ORTHO_WALLPAPER_PRESETS.find((p) => p.id === preferences.presetId) ??
      ORTHO_WALLPAPER_PRESETS[0];
    return {
      presetId: preset.id,
      imageUrl: preset.imageUrl,
      label: preset.name,
      tone: preset.tone,
    };
  }, [preferences.customImageName, preferences.customImageUrl, preferences.presetId]);

  const value = useMemo<WallpaperContextValue>(
    () => ({
      preferences,
      activeWallpaper,
      setPreset,
      setCustomWallpaper,
      setIntensity,
      setShowInWorkspace,
      setShowOnLogin,
      resetDefaults,
      storageWarning,
      clearStorageWarning,
    }),
    [
      preferences,
      activeWallpaper,
      setPreset,
      setCustomWallpaper,
      setIntensity,
      setShowInWorkspace,
      setShowOnLogin,
      resetDefaults,
      storageWarning,
      clearStorageWarning,
    ]
  );

  return <WallpaperContext.Provider value={value}>{children}</WallpaperContext.Provider>;
};

export function useWallpaper(): WallpaperContextValue {
  const ctx = useContext(WallpaperContext);
  if (!ctx) {
    throw new Error('useWallpaper must be used inside WallpaperProvider');
  }
  return ctx;
}
