const puppeteer = require('puppeteer');
const { exec } = require('child_process');

const GOTO_TIMEOUT_MS = 30000; // Max wait for a page to become network idle

// The reference page is measured with fixed settings, independent of the
// site's settings, so its result is comparable across all runs. Bump the
// version whenever public/reference.html or these settings change.
const REFERENCE_VERSION = 1;
const REFERENCE_SETTINGS = { duration: 10, scroll_speed: 50 };

/**
 * Runs the browser test.
 *
 * Measured segments, in order (B = baseline, R = reference, S = site):
 *   B R B S  B R B S  ...  B
 * Every R and S has a baseline right before and after it, so slow drift
 * (temperature) can be subtracted per segment. Without a reference it is
 * B S B S ... B.
 * @param {string} url - The URL to test
 * @param {object} options
 * @param {number} options.duration - Duration in seconds to stay on page
 * @param {number} options.iterations - Number of times to load the page
 * @param {boolean} options.auto_scroll - Whether to scroll the page
 * @param {number} options.scroll_speed - Scroll speed in pixels per second
 * @param {string} options.warmup_url - Static page shown while the browser warms up, also measured as baseline
 * @param {number} options.warmup_seconds - How long to wait after launch before measuring
 * @param {string} options.reference_url - Reference page; no reference segments if not set
 * @param {number} options.baseline_seconds - Length of each baseline segment
 * @param {number} options.settle_seconds - Unmeasured wait on the baseline page before each baseline
 * @param {function} onLog - Callback for log messages
 * @param {object} hooks
 * @param {function} hooks.onRecordStart - async (segment) => {}, called right before a segment
 * @param {function} hooks.onRecordStop - async (segment) => {}, called right after a segment
 *   Only the time between these calls is measured, so browser launch,
 *   navigation to the baseline page and clearing storage are not part of the
 *   results. segment = { seq, phase: 'baseline'|'reference'|'site', iteration }
 * @param {function} hooks.onBrowserVersion - (version) => {}
 */
async function runBrowserTest(url, options = {}, onLog = console.log, hooks = {}) {
  const onRecordStart = hooks.onRecordStart || (async () => { });
  const onRecordStop = hooks.onRecordStop || (async () => { });
  const duration = options.duration || 10;
  const iterations = options.iterations || 1;
  const scroll_speed = options.scroll_speed ?? 50;
  const auto_scroll = options.auto_scroll !== false && scroll_speed > 0;

  onLog(`Starting browser test for ${url}. Iterations: ${iterations}, Duration: ${duration}s`);

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium-browser',
    headless: false, // Do open the browser for us to see
    args: [
      // Puppeteer starts every run with a fresh profile, and Chromium then
      // downloads its components and models again (~20 MB per minute
      // from Google, also on an idle page). That traffic and the work
      // around it showed up as random jumps of ~500 mW in the baselines.
      // Puppeteer merges this --disable-features with its own list.
      '--disable-component-update',
      '--safebrowsing-disable-auto-update',
      '--disable-domain-reliability',
      '--no-pings',
      '--disable-features=OptimizationGuideModelDownloading,OptimizationHintsFetching,OptimizationTargetPrediction,AutofillServerCommunication,CertificateTransparencyComponentUpdater',
      // '--start-fullscreen',
      // '--no-sandbox',
      // '--disable-setuid-sandbox',
      // '--disable-infobars'
    ],
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: null
  });

  if (hooks.onBrowserVersion) hooks.onBrowserVersion(await browser.version());

  // hide and show the electron overlay to force it on top
  exec(`wmctrl -r "electron" -b add,hidden`);
  exec(`wmctrl -r "electron" -b remove,hidden`);

  try {
    // const page = await browser.newPage();
    const [page] = await browser.pages(); // get the default tab
    await page.setCacheEnabled(false); // Disable caching
    // Hide the cursor (we won't use it on the display). addStyleTag only
    // affects the current document, so inject it into every new document.
    await page.evaluateOnNewDocument(() => {
      const addStyle = () => {
        const style = document.createElement('style');
        style.textContent = '* { cursor: none !important; }';
        (document.head || document.documentElement).appendChild(style);
      };
      if (document.documentElement) addStyle();
      else document.addEventListener('DOMContentLoaded', addStyle);
    });

    // Chromium keeps using extra power for a moment after launch. Show a
    // static page and wait before measuring, so this isn't counted in the
    // first iteration.
    const warmup_seconds = options.warmup_seconds ?? 5;
    if (warmup_seconds > 0) {
      onLog(`Warming up browser (${warmup_seconds}s)...`);
      if (options.warmup_url) {
        try {
          await page.goto(options.warmup_url, { waitUntil: 'load' });
        } catch (err) {
          onLog(`Could not load warm-up page: ${err.message}`);
        }
      }
      await new Promise(r => setTimeout(r, warmup_seconds * 1000));
    }

    // Every iteration should load the page like a first visit. Remember all
    // origins the page talks to (third parties included) so their cookies
    // and storage can be cleared between iterations.
    const client = await page.createCDPSession();
    const origins = new Set();
    page.on('request', (req) => {
      try {
        const { origin } = new URL(req.url());
        if (origin.startsWith('http')) origins.add(origin);
      } catch { }
    });

    const sleep = (seconds) => new Promise(r => setTimeout(r, seconds * 1000));
    let seq = 0;

    async function record(phase, iteration, fn) {
      const segment = { seq: seq++, phase, iteration };
      await onRecordStart(segment);
      try {
        await fn();
      } finally {
        await onRecordStop(segment);
      }
    }

    // Go to the static baseline page and clear what the previous page left
    // behind, so the next page load is a first visit. Leave the page first
    // so it can't write storage again (unload handlers). Then let the power
    // settle and measure the baseline.
    async function baseline(iteration) {
      await page.goto(options.warmup_url || 'about:blank').catch(() => page.goto('about:blank'));
      await client.send('Network.clearBrowserCookies');
      for (const origin of origins) {
        await client.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
          .catch(err => onLog(`Could not clear storage for ${origin}: ${err.message}`));
      }
      origins.clear();
      await sleep(options.settle_seconds ?? 2);
      await record('baseline', iteration, () => sleep(options.baseline_seconds ?? 5));
    }

    // Load a page, wait until it is idle, then stay (and scroll) for duration
    async function visit(phase, iteration, pageUrl, duration, scroll_speed) {
      await record(phase, iteration, async () => {
        // Pages with long polling, analytics beacons or streaming never reach
        // networkidle0; don't fail the whole test for that, measure what
        // loaded and go on.
        try {
          await page.goto(pageUrl, { waitUntil: 'networkidle0', timeout: GOTO_TIMEOUT_MS });
        } catch (err) {
          if (err.name !== 'TimeoutError') throw err;
          onLog(`Page did not become network idle within ${GOTO_TIMEOUT_MS / 1000}s, continuing`);
        }

        if (scroll_speed > 0) {
          // Slowly scroll down the page to trigger any lazy loading
          const startTime = Date.now();
          while (Date.now() - startTime < duration * 1000) {
            await page.evaluate((scroll_speed) => window.scrollBy(0, scroll_speed / 10), scroll_speed);
            await sleep(0.1);
          }
        } else {
          await sleep(duration);
        }
      });
    }

    for (let i = 0; i < iterations; i++) {
      if (options.reference_url) {
        onLog(`Iteration ${i + 1}/${iterations}: baseline, reference`);
        await baseline(i);
        await visit('reference', i, options.reference_url, REFERENCE_SETTINGS.duration, REFERENCE_SETTINGS.scroll_speed);
      }
      onLog(`Iteration ${i + 1}/${iterations}: baseline, site`);
      await baseline(i);
      await visit('site', i, url, duration, auto_scroll ? scroll_speed : 0);
    }
    onLog('Final baseline');
    await baseline(iterations);
  } catch (err) {
    onLog(`Browser test error: ${err.message}`);
    throw err;
  } finally {
    await browser.close();
  }
}

module.exports = { runBrowserTest, REFERENCE_VERSION, REFERENCE_SETTINGS };
