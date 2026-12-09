import titaniumStudioImg from '../assets/images/ortho_titanium_plates_studio_1796794798513.jpg';
import cadBlueprintImg from '../assets/images/ortho_cad_blueprint_plates_1796794800235.jpg';
import stainlessTrayImg from '../assets/images/ortho_stainless_tray_cleanroom_1796794799559.jpg';
import anodizedDarkImg from '../assets/images/ortho_anodized_dark_titanium_1796794800790.jpg';

export type WallpaperPresetId =
  | 'none'
  | 'titanium-studio'
  | 'cad-blueprint'
  | 'stainless-tray'
  | 'anodized-dark'
  | 'custom';

export type WallpaperIntensity = 'subtle' | 'balanced' | 'rich';

export interface OrthoWallpaperPreset {
  id: Exclude<WallpaperPresetId, 'none' | 'custom'>;
  name: string;
  subtitle: string;
  spec: string;
  tone: 'light' | 'dark';
  imageUrl: string;
}

export const ORTHO_WALLPAPER_PRESETS: OrthoWallpaperPreset[] = [
  {
    id: 'titanium-studio',
    name: 'Titanium Locking Plates',
    subtitle: 'Volar distal radius & 12-hole contoured clavicle plates',
    spec: 'Ti-6Al-4V · Studio Alabaster',
    tone: 'light',
    imageUrl: titaniumStudioImg,
  },
  {
    id: 'cad-blueprint',
    name: 'Ortho CAD Schematic',
    subtitle: 'Clavicle & distal tibial locking plate engineering blueprint',
    spec: 'CLP-04 / DTP-07 · Technical Grid',
    tone: 'dark',
    imageUrl: cadBlueprintImg,
  },
  {
    id: 'stainless-tray',
    name: '316L Cleanroom Tray',
    subtitle: 'Mirror-polished osteosynthesis plates & cortical screws',
    spec: '316L SS · CNC Inspection Tray',
    tone: 'light',
    imageUrl: stainlessTrayImg,
  },
  {
    id: 'anodized-dark',
    name: 'Anodized Titanium Slate',
    subtitle: 'Cobalt-blue & gold anodized locking plates on dark slate',
    spec: 'Anodized Ti · Matte Graphite',
    tone: 'dark',
    imageUrl: anodizedDarkImg,
  },
];

export async function compressCustomWallpaperFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid PNG, JPG, or WebP image file.');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Image file is too large. Please select an image under 15 MB.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read the selected image file.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode this image file.'));
    el.src = dataUrl;
  });

  const maxWidth = 1920;
  const maxHeight = 1080;
  const scale = Math.min(1, maxWidth / img.width, maxHeight / img.height);
  const targetWidth = Math.max(1, Math.round(img.width * scale));
  const targetHeight = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas is unavailable for image processing.');
  }
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const compressed = canvas.toDataURL('image/jpeg', 0.84);
  if (compressed.length > 2_800_000) {
    return canvas.toDataURL('image/jpeg', 0.68);
  }
  return compressed;
}
