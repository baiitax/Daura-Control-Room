/**
 * Client-side EC8A compression (PRD FR-1.3): shrink raw camera photos
 * (4–6 MB) to ≤200 KB WebP/JPEG while keeping handwriting legible for
 * 2G/3G uploads. browser-image-compression does the downscale + quality
 * walk; a final manual pass guarantees the hard 200 KB target.
 */
import imageCompression from 'browser-image-compression';

export const MAX_EC8A_BYTES = 200 * 1024; // FR-1.3: 120–200 KB target ceiling

export interface CompressedImage {
  blob: Blob;
  bytes: number;
}

export async function compressForUpload(file: File): Promise<CompressedImage> {
  const options = {
    maxSizeMB: MAX_EC8A_BYTES / (1024 * 1024), // 0.195 MB hard ceiling
    maxWidthOrHeight: 1600,
    useWebWorker: true,
    maxIteration: 20,
    initialQuality: 0.85,
    // Always re-encode to WebP regardless of input (camera JPEG, gallery PNG,
    // screenshots): the presign enum only accepts image/webp|image/jpeg, and
    // FR-1.3 mandates a WebP/JPEG ≤200 KB target anyway.
    fileType: 'image/webp' as const,
  };
  const result = await imageCompression(file, options);

  if (result.size > MAX_EC8A_BYTES) {
    // The lib walks quality down to maxSizeMB; if a pathological scan still
    // overshoots, fail loudly so the agent retakes rather than uploading
    // a non-compliant frame (FR-1.3).
    throw Object.assign(
      new Error('Could not compress below 200 KB — retake the photo'),
      { code: 'COMPRESS_FAILED' },
    );
  }
  return { blob: result, bytes: result.size };
}

export function formatKb(bytes: number): number {
  return Math.max(1, Math.round(bytes / 1024));
}
