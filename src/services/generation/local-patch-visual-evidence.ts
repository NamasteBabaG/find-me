import sharp from 'sharp';
import { pngSize } from '../../domain/generation/visual-review-input-bound';

const MAX_BYTES=5*1024*1024;
const INPUT_LIMIT = { limitInputPixels: 25_000_000 };
const ADAPTIVE_PNG = { compressionLevel: 9, adaptiveFiltering: true };
/** Preserve every accepted historical byte. Oversized native PNG evidence is
 * encoded losslessly with adaptive filters, retaining dimensions, alpha and all
 * pixels. It must still fit the original admission bound; no resizing or lossy
 * fallback can hide seams or reduce face evidence. Purchases bind the final bytes.
 */
export async function boundedVisualEvidencePng(png:Buffer):Promise<Buffer>{
  if(png.length<=MAX_BYTES)return png;
  const metadata=await sharp(png, INPUT_LIMIT).metadata();
  if(metadata.format!=='png'||(metadata.pages??1)!==1||(metadata.orientation??1)!==1)throw Error('VISUAL_EVIDENCE: single native PNG required');
  const packed=await sharp(png, INPUT_LIMIT).png(ADAPTIVE_PNG).toBuffer();
  if(packed.length>MAX_BYTES)throw Error('VISUAL_EVIDENCE: native lossless context exceeds the original byte bound');
  return packed;
}

function isSceneContext(label: string): boolean {
  // Never rewrite the native proofs or the source and canonical identity
  // references. They may be bound elsewhere by their exact file bytes.
  if (label.includes(':native-original-source')) return false;
  return label.startsWith('REFERENCE BOARD:') ||
    /^EVIDENCE_ID=\S+:(?:before BEFORE:|after AFTER:)/.test(label) ||
    /\| ROLE=(?:REFERENCE_BOARD|BEFORE|AFTER|RETURN_BOUNDARY|NEIGHBOR_COMPARISON|JOIN_DETAIL) \|/.test(label);
}

/** The first v3 structured question uses adaptive PNG for scene context.
 * Keep the size, colour and alpha of every evidence pixel. Packing is before
 * the question's paid fingerprint, and old question versions retain their
 * exact bytes. */
export async function packPlayerArtSceneContext(images: readonly Buffer[], labels: readonly string[]): Promise<Buffer[]> {
  const packedImages: Buffer[] = [];
  for (const [index, png] of images.entries()) {
    const size = pngSize(png);
    if (!isSceneContext(labels[index] ?? '') || png.length < 64 * 1024 ||
      !size || size.width * size.height > INPUT_LIMIT.limitInputPixels) {
      packedImages.push(png);
      continue;
    }
    const original = sharp(png, INPUT_LIMIT);
    const meta = await original.metadata();
    if (meta.format !== 'png' || meta.space !== 'srgb' || meta.depth !== 'uchar' ||
      meta.hasProfile || meta.exif || (meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1) {
      packedImages.push(png);
      continue;
    }
    const packed = await original.clone().png(ADAPTIVE_PNG).toBuffer();
    if (packed.length >= png.length) {
      packedImages.push(png);
      continue;
    }
    const [before, after] = await Promise.all([
      original.ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
      sharp(packed, INPUT_LIMIT).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    ]);
    packedImages.push(before.info.width === after.info.width && before.info.height === after.info.height &&
      before.data.equals(after.data) ? packed : png);
  }
  return packedImages;
}
