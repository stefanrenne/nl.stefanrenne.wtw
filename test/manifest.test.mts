import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const json = (path: string) => JSON.parse(fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const LANGUAGES = ['en', 'nl'];

/** Every object in a compose file that looks like a translation (has an `en` string). */
const translations = (node: unknown, path = ''): [string, Record<string, unknown>][] => {
  if (Array.isArray(node)) return node.flatMap((n, i) => translations(n, `${path}[${i}]`));
  if (!node || typeof node !== 'object') return [];
  const obj = node as Record<string, unknown>;
  const self: [string, Record<string, unknown>][] = typeof obj.en === 'string' ? [[path, obj]] : [];
  return [...self, ...Object.entries(obj).flatMap(([k, v]) => translations(v, `${path}.${k}`))];
};

const composeFiles = (): string[] => {
  const walk = (dir: string): string[] =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(`${dir}/${e.name}`) : e.name.endsWith('.json') ? [`${dir}/${e.name}`] : [])
      : [];
  return [...walk('.homeycompose'), ...walk('drivers').filter((f) => /driver.*\.compose\.json$/.test(f)),
    ...walk('widgets').filter((f) => f.endsWith('widget.compose.json'))];
};

const keys = (node: unknown, prefix = ''): string[] =>
  node && typeof node === 'object'
    ? Object.entries(node).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
    : [prefix];

describe('manifest', () => {
  it('has the same version in .homeycompose/app.json, app.json and package.json', () => {
    const version = json('.homeycompose/app.json').version;
    expect(json('app.json').version).toBe(version);
    expect(json('package.json').version).toBe(version);
    expect(json('package-lock.json').version).toBe(version);
  });

  it('translates every compose string into all languages', () => {
    for (const file of composeFiles()) {
      for (const [path, t] of translations(json(file))) {
        for (const lang of LANGUAGES) expect(t[lang], `${file}${path}.${lang}`).toEqual(expect.any(String));
      }
    }
  });

  it('has the same keys in every locale', () => {
    const [first, ...rest] = LANGUAGES.map((l) => keys(json(`locales/${l}.json`)).sort());
    for (const other of rest) expect(other).toEqual(first);
  });

  it('has an App Store description per language', () => {
    for (const file of ['README.txt', 'README.nl.txt']) {
      expect(fs.existsSync(file), file).toBe(true);
    }
  });
});

describe('capabilities', () => {
  it('has an icon file for every custom capability', () => {
    for (const file of fs.readdirSync('.homeycompose/capabilities')) {
      const { icon } = json(`.homeycompose/capabilities/${file}`);
      expect(fs.existsSync(`.${icon}`), `${file}: ${icon}`).toBe(true);
    }
  });

  it('only uses capabilities the app defines, or known system ones; sub-capabilities have a title', () => {
    const SYSTEM = ['measure_temperature', 'alarm_generic'];
    const defined = [...SYSTEM, ...fs.readdirSync('.homeycompose/capabilities').map((f) => f.replace(/\.json$/, ''))];
    for (const driver of fs.readdirSync('drivers')) {
      const compose = json(`drivers/${driver}/driver.compose.json`);
      for (const id of compose.capabilities as string[]) {
        expect(defined).toContain(id.split('.')[0]);
        if (id.includes('.')) expect(compose.capabilitiesOptions?.[id]?.title, id).toBeDefined();
      }
    }
  });
});

/** Width and height from a PNG header. */
const pngSize = (file: string) => {
  const b = fs.readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe('widgets', () => {
  it('has each widget in app.json with its api routes, a page and square previews', () => {
    for (const id of fs.readdirSync('widgets')) {
      const composed = json(`widgets/${id}/widget.compose.json`);
      expect(json('app.json').widgets?.[id]?.api, id).toEqual(composed.api);
      expect(fs.existsSync(`widgets/${id}/public/index.html`)).toBe(true);
      for (const theme of ['light', 'dark']) expect(pngSize(`widgets/${id}/preview-${theme}.png`)).toEqual([1024, 1024]);
    }
  });

  it('only uses locale keys that exist', () => {
    const known = keys(json('locales/en.json'));
    const page = fs.readFileSync('widgets/renovent/public/index.html', 'utf8');
    const used = [...page.matchAll(/Homey\.__\('([^']+)'/g)].map((m) => m[1]);
    const values = (capability: string, prefix: string): string[] =>
      json(`.homeycompose/capabilities/${capability}.json`).values.map((v: { id: string }) => prefix + v.id);
    expect(used.length).toBeGreaterThan(10);
    for (const key of [
      ...used,
      ...values('bypass_status', 'widget.bypass_'),
      ...values('fan_mode_control', 'widget.control_'),
      ...values('fan_mode', 'fan_mode.'),
    ]) expect(known).toContain(key);
  });
});

describe('images', () => {
  it('has the app and driver images in the sizes Homey expects', () => {
    const app = json('.homeycompose/app.json').images;
    expect(pngSize(`.${app.small}`)).toEqual([250, 175]);
    expect(pngSize(`.${app.large}`)).toEqual([500, 350]);
    expect(pngSize(`.${app.xlarge}`)).toEqual([1000, 700]);
    for (const driver of fs.readdirSync('drivers')) {
      const dir = `drivers/${driver}/assets`;
      expect(fs.existsSync(`${dir}/icon.svg`)).toBe(true);
      expect(pngSize(`${dir}/images/small.png`)).toEqual([75, 75]);
      expect(pngSize(`${dir}/images/large.png`)).toEqual([500, 500]);
      expect(pngSize(`${dir}/images/xlarge.png`)).toEqual([1000, 1000]);
    }
  });
});
