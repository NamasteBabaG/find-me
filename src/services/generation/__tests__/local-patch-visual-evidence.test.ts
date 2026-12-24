import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {it,expect} from 'vitest';
import { boundedVisualEvidencePng, packPlayerArtSceneContext } from '../local-patch-visual-evidence';
it('retains accepted evidence bytes exactly',async()=>{
  const png=await sharp({create:{width:128,height:128,channels:4,background:'#123456'}}).png().toBuffer();
  expect(await boundedVisualEvidencePng(png)).toBe(png);
});
it('admits the rich native Kingdom context without changing any pixel, alpha or dimension',async()=>{
  const source=await readFile('public/scenes/kingdom-underwater-detectives-v1/base.webp');
  const original=await sharp(source).extract({left:1124,top:416,width:1280,height:1466}).png().toBuffer();
  expect(original.length).toBeGreaterThan(5*1024*1024);
  const packed=await boundedVisualEvidencePng(original);expect(packed.length).toBeLessThanOrEqual(5*1024*1024);
  expect(await sharp(packed).metadata()).toMatchObject({width:1280,height:1466,format:'png'});
  expect((await sharp(packed).ensureAlpha().raw().toBuffer()).equals(await sharp(original).ensureAlpha().raw().toBuffer())).toBe(true);
},20000);

it('packs only scene context reproducibly without changing pixel data or bound image files', async () => {
  const width = 256, height = 240;
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < rgba.length; index++) rgba[index] = (index + Math.floor(index / (width * 4))) % 256;
  const original = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 0 }).toBuffer();
  const labels = [
    'REFERENCE BOARD: whole scene',
    'EVIDENCE_ID=hide:after AFTER: final scene',
    'EVIDENCE_ID=hide:return:left | ROLE=RETURN_BOUNDARY | join',
    'EVIDENCE_ID=hide:original-photo PHOTO: enrolled identity',
    'CANONICAL: illustrative face and hair identity.',
    'EVIDENCE_ID=hide:before | ROLE=BEFORE | ALSO EVIDENCE_ID=hide:native-original-source',
    'EVIDENCE_ID=hide:native-shipping-crown EXACT PLAYER CROP',
    'RAW: native provider crop',
  ];
  const images = labels.map(() => original);
  const packed = await packPlayerArtSceneContext(images, labels);
  expect(packed).toEqual(await packPlayerArtSceneContext(images, labels));
  for (const png of packed.slice(0, 3)) {
    expect(png.length).toBeLessThan(original.length);
    const decoded = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(decoded.info).toMatchObject({ width, height, channels: 4 });
    expect(decoded.data.equals(rgba)).toBe(true);
  }
  for (const png of packed.slice(3)) expect(png).toBe(original);
});
