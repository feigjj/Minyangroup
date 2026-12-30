import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Public pages only, signed out. Nothing is submitted.
const brands = {
  'torahtales': { url: 'https://torahtales.app/', heading: 'h1' },
  'torah-games': { url: 'https://torahgames.app/', heading: 'h1', dark: true },
  'torah-everyday': { url: 'https://toraheveryday.app/', heading: 'h1' },
  'instayid': { url: 'https://instayid.com/', heading: 'h1', cutBefore: /what we.re talking about/i, matte: '#f8f7f4' },
  'oy-vey-daily': { url: 'https://oyveydaily.com/about', heading: 'h1' },
  'shukjeru': { url: 'https://shukjeru.com/', heading: 'h1', cutBefore: /community board|recent community posts/i, matte: '#f9f4e6' },
  'parnassah': { url: 'https://parnassah.org/', heading: 'h1', cutBefore: /open jobs|find your next job/i, matte: '#faf8f3' },
  'heimishe-helpers': { url: 'https://heimishehelpers.app/', heading: 'h1' },
  'atarah': { url: 'https://atarah.app/', heading: 'h1' },
  'my-guy-in-israel': { url: 'https://myguyinisrael.com/', heading: 'h1' },
  'ask-achi': { url: 'https://askachi.com/', heading: 'h1' },
  'heimishe-healers': { url: 'https://heimishehealers.com/', heading: 'h1' },
  'minyan-marketing': { url: 'https://marketing.minyangroup.com/', heading: 'h1' },
  'sitters': { url: 'https://sitters.heimishehelpers.com/', heading: 'h1' },
  'simcha-team': { url: 'https://simcha.minyangroup.com/', heading: 'h1' },
  'yiddle': { url: 'https://questionnaire.minyangroup.com/yiddle.html', heading: 'h1' },
  'aliyah': { url: 'https://aliyahisrael.com/', heading: 'h1' },
  'aliyah-israel': { url: 'https://land.aliyahisrael.com/', heading: 'h1' },
  'geula-energy': { url: 'https://geulahenergy.com/', heading: 'h1' },
  'pickup-note': { url: 'https://moving.heimishehelpers.com/', heading: 'h1' },
};
// The daily run rests on Yom Tov as well as Shabbos (Israel dates).
if (process.env.GITHUB_EVENT_NAME === 'schedule') {
  const today = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'long' }).format(new Date());
  if (/^(1|2|10|15|22) Tishri$|^(15|21) Nisan$|^6 Sivan$/.test(today)) { console.log(`Yom Tov (${today}): no pictures today`); process.exit(0); }
}
const [out, ...selected] = process.argv.slice(2);
if (!out || selected.some((id) => !(id in brands))) throw new Error('Give an output directory followed by optional brand IDs');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
const previews = join(out, 'brands');
await mkdir(previews, { recursive: true });
const results = {};
let refreshed = 0;
const blocked = /access denied|verify you are human|checking your browser|403 forbidden|page not found|sign in to continue|shabbos mode/i;
try {
  for (const [id, site] of Object.entries(brands)) {
    if (selected.length && !selected.includes(id)) continue;
    const context = await browser.newContext({ viewport: { width: 1280, height: 804 }, colorScheme: site.dark ? 'dark' : 'light', locale: 'en-US', timezoneId: 'Asia/Jerusalem' });
    const page = await context.newPage();
    const name = `${id}.webp`;
    const output = join(previews, name);
    try {
      const res = await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 16000 });
      if (!res?.ok() || new URL(page.url()).origin !== new URL(site.url).origin) throw new Error('unexpected HTTP status or redirected origin');
      const scope = site.frame ? page.frameLocator(site.frame) : page;
      const heading = scope.locator(site.heading).first();
      await heading.waitFor({ state: 'visible', timeout: 7000 });
      await page.evaluate(() => Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 1500))]));
      await page.waitForTimeout(3000);
      if (site.dark) {
        // The site may already be dark by now; only switch it if it is still light.
        const toggle = page.getByRole('button', { name: /switch to dark mode/i }).first();
        if (await toggle.isVisible()) { await toggle.click({ timeout: 5000 }); await page.waitForTimeout(800); }
      }
      const title = await page.title();
      const text = (await heading.innerText()).trim();
      if (!text || blocked.test(`${title} ${text}`)) throw new Error('the visible title was missing or the site showed a gate');
      if (await scope.locator('dialog[open], [role="dialog"][aria-modal="true"]').filter({visible:true}).count()) throw new Error('a modal covered the page');
      // Don't republish community posts, group names or job listings in automatic images.
      let clip;
      if (site.cutBefore) {
        const boundary = scope.getByRole('heading', { name: site.cutBefore }).first();
        await boundary.waitFor({ state: 'visible', timeout: 5500 });
        const bounds = await boundary.boundingBox();
        if (!bounds || bounds.y < 350) throw new Error('could not verify a safe crop above community content');
        clip = { x: 0, y: 0, width: 1280, height: Math.min(804, Math.floor(bounds.y) - 45) };
      }
      const screenshot = await page.screenshot({ animations: 'disabled', timeout: 6000, ...(clip && { clip }) });
      const image = sharp(screenshot).resize(1080, 678, clip
        ? { fit: 'contain', position: 'north', background: site.matte }
        : { fit: 'cover' });
      const { channels } = await image.clone().stats();
      if (channels.slice(0,3).every((c) => c.stdev < 4)) throw new Error('image looks blank');
      const data = await image.webp({ quality: 84 }).toBuffer();
      if (data.length < 9000) throw new Error('image has insufficient visible content');
      await writeFile(output, data);
      results[id] = 'captured';
      refreshed++;
      console.log(`${id}: captured (${data.length} bytes)`);
    } catch (err) {
      // The last good picture stays in the repository untouched.
      results[id] = 'kept last picture';
      console.log(`${id}: kept last picture: ${String(err.message).split('\n')[0]}`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
await writeFile(join(out, 'capture-status.json'), JSON.stringify({ capturedAt: new Date().toISOString(), results }));
if (!refreshed) throw new Error('No site could be captured, so every picture was left as it was.');
