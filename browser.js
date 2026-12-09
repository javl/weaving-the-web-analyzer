const puppeteer = require('puppeteer');
const { exec } = require('child_process');

const GOTO_TIMEOUT_MS = 30000; // Max wait for a page to become network idle

/**
 * Runs the browser test.
 * @param {string} url - The URL to test
 * @param {object} options
 * @param {number} options.duration - Duration in seconds to stay on page
 * @param {number} options.iterations - Number of times to load the page
 * @param {boolean} options.auto_scroll - Whether to scroll the page
 * @param {number} options.scroll_speed - Scroll speed in pixels per second
 * @param {string} options.warmup_url - Page shown (not measured) while the browser warms up
 * @param {number} options.warmup_seconds - How long to wait after launch before measuring
 * @param {function} onLog - Callback for log messages
 * @param {object} hooks
 * @param {function} hooks.onRecordStart - Called right before each page load
 * @param {function} hooks.onRecordStop - Called after each iteration's dwell time
 *   Only the time between these calls is measured, so browser launch and
 *   close are not part of the results.
 */
async function runBrowserTest(url, options = {}, onLog = console.log, hooks = {}) {
  const onRecordStart = hooks.onRecordStart || (() => { });
  const onRecordStop = hooks.onRecordStop || (() => { });
  const duration = options.duration || 10;
  const iterations = options.iterations || 1;
  const scroll_speed = options.scroll_speed ?? 50;
  const auto_scroll = options.auto_scroll !== false && scroll_speed > 0;

  onLog(`Starting browser test for ${url}. Iterations: ${iterations}, Duration: ${duration}s`);

  const browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium-browser',
    headless: false, // Do open the browser for us to see
    args: [
      // '--start-fullscreen',
      // '--no-sandbox',
      // '--disable-setuid-sandbox',
      // '--disable-infobars'
    ],
    ignoreDefaultArgs: ['--enable-automation'],
    defaultViewport: null
  });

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

    for (let i = 0; i < iterations; i++) {
      onLog(`Iteration ${i + 1}/${iterations}`);

      if (i > 0) {
        // Leave the page first so it can't write storage again (unload
        // handlers), then clear. Go back to the warm-up page so every
        // iteration starts from the same page as the first. Not measured.
        await page.goto(options.warmup_url || 'about:blank').catch(() => page.goto('about:blank'));
        await client.send('Network.clearBrowserCookies');
        for (const origin of origins) {
          await client.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
            .catch(err => onLog(`Could not clear storage for ${origin}: ${err.message}`));
        }
        origins.clear();
      }

      onRecordStart(i);
      try {
        // Wait until the page is idle. Pages with long polling, analytics
        // beacons or streaming never reach networkidle0; don't fail the
        // whole test for that, measure what loaded and go on.
        try {
          await page.goto(url, { waitUntil: 'networkidle0', timeout: GOTO_TIMEOUT_MS });
        } catch (err) {
          if (err.name !== 'TimeoutError') throw err;
          onLog(`Page did not become network idle within ${GOTO_TIMEOUT_MS / 1000}s, continuing`);
        }

        if (auto_scroll) {
          // Slowly scroll down the page to trigger any lazy loading
          const startTime = Date.now();
          while (Date.now() - startTime < duration * 1000) {
            await page.evaluate((scroll_speed) => window.scrollBy(0, scroll_speed / 10), scroll_speed);
            await new Promise(r => setTimeout(r, 100));
          }
        } else {
          await new Promise(r => setTimeout(r, duration * 1000));
        }
      } finally {
        onRecordStop(i);
      }
    }
  } catch (err) {
    onLog(`Browser test error: ${err.message}`);
    throw err;
  } finally {
    await browser.close();
  }
}

module.exports = { runBrowserTest };
