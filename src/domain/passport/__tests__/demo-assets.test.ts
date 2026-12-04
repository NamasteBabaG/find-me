import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import sharp from 'sharp';
import assets from '../../../../content/demo/passport-v1-assets.json';
import { demoPassport } from '../demo';

it('binds every demo passport photograph and discovery to a decodable public hash-named asset', async () => {
  const urls = [...Object.values(assets.photos), ...Object.values(assets.discoveries)];
  expect(urls).toHaveLength(11);
  for (const url of urls) {
    expect(url).toMatch(/^\/demo\/passport-v1\/[a-f0-9]{64}\.webp$/);
    const bytes = readFileSync(`public${url}`);
    expect(url).toContain(createHash('sha256').update(bytes).digest('hex'));
    const image = await sharp(bytes).metadata();
    expect(image.format).toBe('webp'); expect(image.width).toBeGreaterThan(0);
    expect(bytes.length).toBeLessThan(500_000);
  }
  for (const locale of ['en', 'he'] as const) {
    const book = demoPassport(locale);
    const pages = book.worlds[0]!.pages;
    expect(pages).toHaveLength(9);
    expect(pages.map(page => page.discoveries.filter(item => item.collected).length)).toEqual([5, 2, 3, 4, 3, 0, 0, 0, 0]);
    const visited = pages.slice(0, 5);
    expect(new Set(visited.map(page => page.title)).size).toBe(5);
    expect(new Set(visited.map(page => page.photoUrl)).size).toBe(5);
    for (const page of visited) {
      expect(page.state).toBe('stamped');
      expect(page.finds).toBe(page.total);
      expect(Object.values(assets.photos)).toContain(page.photoUrl);
      for (const item of page.discoveries.filter(d => d.collected)) expect(Object.values(assets.discoveries)).toContain(item.imageUrl);
    }
    for (const page of pages.slice(5)) {
      expect(page).toMatchObject({ state: 'locked', finds: 0 });
      expect(page.photoUrl).toBeUndefined();
      expect(page.discoveries.every(item => !item.imageUrl && !item.description && !item.name)).toBe(true);
    }
  }
});
