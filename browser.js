const puppeteer = require('puppeteer');
const { exec } = require('child_process');

/**
 * Runs the browser test.
 * @param {string} url - The URL to test
 * @param {object} options
 * @param {number} options.duration - Duration in seconds to stay on page
 * @param {number} options.iterations - Number of times to load the page
 * @param {boolean} options.auto_scroll - Whether to scroll the page
 * @param {number} options.scroll_speed - Scroll speed in pixels per second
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
    // Hide the cursor (we won't use it on the display)
    await page.addStyleTag({ content: '* { cursor: none !important; }' });

    for (let i = 0; i < iterations; i++) {
      onLog(`Iteration ${i + 1}/${iterations}`);

      onRecordStart(i);
      try {
        // wait until the page is idle
        await page.goto(url, { waitUntil: 'networkidle0' });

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
