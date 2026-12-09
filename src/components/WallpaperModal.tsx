import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  Image as ImageIcon,
  Layers,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { useWallpaper } from '../context/WallpaperContext';
import {
  compressCustomWallpaperFile,
  ORTHO_WALLPAPER_PRESETS,
  WallpaperIntensity,
} from '../lib/wallpapers';

interface WallpaperModalProps {
  open: boolean;
  onClose: () => void;
}

const INTENSITY_OPTIONS: {
  id: WallpaperIntensity;
  label: string;
  hint: string;
}[] = [
  { id: 'subtle', label: 'Subtle', hint: 'Soft wash · Maximum table contrast' },
  { id: 'balanced', label: 'Balanced', hint: 'Clear implant backdrop' },
  { id: 'rich', label: 'Rich', hint: 'Prominent orthopedic showcase' },
];

export const WallpaperModal: React.FC<WallpaperModalProps> = ({ open, onClose }) => {
  const {
    preferences,
    setPreset,
    setCustomWallpaper,
    setIntensity,
    setShowInWorkspace,
    setShowOnLogin,
    resetDefaults,
    storageWarning,
    clearStorageWarning,
  } = useWallpaper();

  const [uploadError, setUploadError] = useState<string | null>(null);
  const [processingUpload, setProcessingUpload] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  if (!open) return null;

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    clearStorageWarning();
    setProcessingUpload(true);
    try {
      const compressed = await compressCustomWallpaperFile(file);
      setCustomWallpaper(compressed, file.name);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to process this image file.'
      );
    } finally {
      setProcessingUpload(false);
    }
  };

  const displayError = uploadError || storageWarning;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wallpaper-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
              <ImageIcon className="w-4 h-4 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <h2
                id="wallpaper-modal-title"
                className="text-base font-bold tracking-tight text-slate-900"
              >
                Orthopedic Implant Plate Wallpapers
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                Choose a curated bone-plate backdrop or upload your own implant photography
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
            aria-label="Close wallpaper selector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-6 overflow-y-auto flex-1">
          {displayError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2.5 text-xs text-red-800">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{displayError}</span>
            </div>
          )}

          {/* Wallpaper Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {ORTHO_WALLPAPER_PRESETS.map((preset) => {
              const selected = preferences.presetId === preset.id;
              const imgFailed = Boolean(brokenImages[preset.id]);

              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setPreset(preset.id)}
                  className={`group text-left rounded-xl border overflow-hidden transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
                    selected
                      ? 'border-indigo-600 ring-2 ring-indigo-600/20 bg-indigo-50/30'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm'
                  }`}
                >
                  <div className="relative aspect-video w-full bg-slate-100 overflow-hidden">
                    {!imgFailed ? (
                      <img
                        src={preset.imageUrl}
                        alt={preset.name}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenImages((prev) => ({ ...prev, [preset.id]: true }))
                        }
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-slate-200 to-slate-100 text-slate-500 p-3 text-center">
                        <Layers className="w-5 h-5 mb-1.5 text-slate-400" />
                        <span className="text-xs font-medium">{preset.name}</span>
                      </div>
                    )}

                    {selected && (
                      <span className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                        <Check className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </div>

                  <div className="p-3.5">
                    <div className="text-sm font-semibold text-slate-900 truncate">
                      {preset.name}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                      {preset.subtitle}
                    </p>
                    <div className="text-[11px] font-medium text-slate-400 mt-2">
                      {preset.spec}
                    </div>
                  </div>
                </button>
              );
            })}

            {/* Neutral Slate (No Wallpaper) */}
            <button
              type="button"
              onClick={() => setPreset('none')}
              className={`text-left rounded-xl border overflow-hidden transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
                preferences.presetId === 'none'
                  ? 'border-indigo-600 ring-2 ring-indigo-600/20 bg-indigo-50/30'
                  : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm'
              }`}
            >
              <div className="relative aspect-video w-full bg-[#F8FAFC] border-b border-slate-200 flex items-center justify-center">
                <div className="w-24 h-14 rounded-lg border border-slate-200 bg-white shadow-xs flex flex-col justify-center px-2.5 gap-1.5">
                  <div className="h-1.5 w-12 rounded-sm bg-slate-200" />
                  <div className="h-1.5 w-16 rounded-sm bg-slate-100" />
                </div>
                {preferences.presetId === 'none' && (
                  <span className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                    <Check className="w-3.5 h-3.5" />
                  </span>
                )}
              </div>
              <div className="p-3.5">
                <div className="text-sm font-semibold text-slate-900">
                  Clean Neutral Slate
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Standard solid surface with zero background imagery
                </p>
                <div className="text-[11px] font-medium text-slate-400 mt-2">
                  Default · Solid #F8FAFC
                </div>
              </div>
            </button>

            {/* Custom Ortho Photo Upload */}
            <div
              className={`rounded-xl border overflow-hidden transition-all flex flex-col ${
                preferences.presetId === 'custom' && preferences.customImageUrl
                  ? 'border-indigo-600 ring-2 ring-indigo-600/20 bg-indigo-50/30'
                  : 'border-slate-200 bg-white'
              }`}
            >
              <div className="relative aspect-video w-full bg-slate-100 overflow-hidden">
                {preferences.customImageUrl ? (
                  <button
                    type="button"
                    onClick={() => setPreset('custom')}
                    className="w-full h-full block text-left"
                    aria-label="Select custom uploaded wallpaper"
                  >
                    <img
                      src={preferences.customImageUrl}
                      alt={preferences.customImageName || 'Custom implant wallpaper'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    {preferences.presetId === 'custom' && (
                      <span className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                        <Check className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </button>
                ) : (
                  <label className="w-full h-full flex flex-col items-center justify-center cursor-pointer hover:bg-slate-50 transition-colors p-3 text-center">
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => handleFileSelected(e.target.files?.[0])}
                      className="hidden"
                      disabled={processingUpload}
                    />
                    <Upload className="w-5 h-5 text-slate-400 mb-1.5" />
                    <span className="text-xs font-medium text-slate-700">
                      {processingUpload ? 'Processing image...' : 'Upload Implant Photo'}
                    </span>
                    <span className="text-[11px] text-slate-400 mt-0.5">
                      PNG, JPG, or WebP
                    </span>
                  </label>
                )}
              </div>

              <div className="p-3.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 truncate">
                    Custom Upload
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 truncate">
                    {preferences.customImageName || 'Your own ortho plate photo'}
                  </p>
                </div>
                {preferences.customImageUrl && (
                  <label className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer shrink-0 whitespace-nowrap">
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => handleFileSelected(e.target.files?.[0])}
                      className="hidden"
                      disabled={processingUpload}
                    />
                    Replace
                  </label>
                )}
              </div>
            </div>
          </div>

          {/* Visibility & Backdrop Controls */}
          <div className="border-t border-slate-200 pt-5 grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <div className="text-xs font-semibold text-slate-900 mb-2">
                Backdrop Visibility
              </div>
              <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-lg">
                {INTENSITY_OPTIONS.map((opt) => {
                  const active = preferences.intensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setIntensity(opt.id)}
                      className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-slate-500 mt-1.5">
                {INTENSITY_OPTIONS.find((o) => o.id === preferences.intensity)?.hint}
              </p>
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-900 mb-2">
                Display Surfaces
              </div>
              <div className="space-y-2.5">
                <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-slate-50/70 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-slate-900">
                      Workspace Pages
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Show subtle plate backdrop behind dashboard and ledgers
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={preferences.showInWorkspace}
                    onChange={(e) => setShowInWorkspace(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-slate-50/70 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-slate-900">
                      Sign-In Screen
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Feature the orthopedic plate wallpaper on the login backdrop
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={preferences.showOnLogin}
                    onChange={(e) => setShowOnLogin(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                </label>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={resetDefaults}
            className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5 rounded-lg hover:bg-slate-200/60 transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Default</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm transition-colors whitespace-nowrap"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
