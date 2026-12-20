import { chromium, _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const desktop = process.argv.includes('--desktop');
let app, browser, context;
const external = [], errors = [];
try {
  if (desktop) {
    assert.ok(process.env.SONGSEAL_PACKAGED_EXECUTABLE, 'Packaged executable required');
    app = await electron.launch({executablePath: process.env.SONGSEAL_PACKAGED_EXECUTABLE, args:[], chromiumSandbox:true, timeout:60000});
  } else {
    browser = await chromium.launch();
    context = await browser.newContext();
  }
  const page = desktop ? await app.firstWindow() : await context.newPage();
  if (desktop) {
    assert.equal(await app.evaluate(({app}) => app.isPackaged), true);
    assert.equal(new URL(page.url()).protocol, 'file:');
  }
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    const u = new URL(req.url());
    if (['http:','https:','ws:','wss:'].includes(u.protocol) && !( !desktop && u.origin === 'http://127.0.0.1:43123')) external.push(req.url());
  });
  if (!desktop) await page.goto('http://127.0.0.1:43123');
  await page.locator('#tab-encrypt').waitFor({state:'visible'});
  await page.locator('#tab-decrypt').click();
  await page.locator('#panel-decrypt').waitFor({state:'visible'});
  await page.locator('#tab-encrypt').click();
  await page.locator('#generate-demo').click();
  await page.waitForFunction(() => !document.querySelector('#play-toggle').disabled, undefined, {timeout:30000});
  const blocked = await page.evaluate(async () => {
    const violation = new Promise(resolve => document.addEventListener('securitypolicyviolation', e => resolve(e.violatedDirective), {once:true}));
    try { await fetch('https://songseal-runtime.invalid/probe'); return false; } catch { return await Promise.race([violation,new Promise(resolve=>setTimeout(()=>resolve('no-csp-event'),3000))]); }
  });
  assert.equal(blocked,'connect-src');
  if (desktop) {
    const prefs = await app.evaluate(({BrowserWindow}) => {
      const p=BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
      return {contextIsolation:p.contextIsolation,nodeIntegration:p.nodeIntegration,sandbox:p.sandbox,spellcheck:BrowserWindow.getAllWindows()[0].webContents.session.isSpellCheckerEnabled()};
    });
    assert.deepEqual(prefs,{contextIsolation:true,nodeIntegration:false,sandbox:true,spellcheck:false});
  }
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({desktop,ui:true,demo:true,fetchRejected:true,cspDirective:blocked,observedExternalRequests:external.length,pageErrors:errors.length}));
} finally {
  await app?.close();
  await browser?.close();
}
