import { chromium, _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const desktop = process.argv.includes('--desktop');
let app, browser, context, temp, profile;
const fs = require('node:fs');
const path = require('node:path');
const external = [], errors = [];
function removeSyntheticDirectory(directory, prefix) {
  const base = path.resolve(require('node:os').tmpdir());
  const resolved = path.resolve(directory);
  const relative = path.relative(base, resolved);
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep) || !path.basename(resolved).startsWith(prefix)) {
    throw new Error('Unsafe temporary-profile cleanup');
  }
  fs.rmSync(resolved, {recursive:true,force:true,maxRetries:10,retryDelay:100});
}
try {
  if (desktop) {
    assert.ok(process.env.SONGSEAL_PACKAGED_EXECUTABLE, 'Packaged executable required');
    profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'songseal-profile-'));
    app = await electron.launch({executablePath: process.env.SONGSEAL_PACKAGED_EXECUTABLE, args:[`--user-data-dir=${profile}`], chromiumSandbox:true, timeout:60000});
  } else {
    browser = await chromium.launch();
    context = await browser.newContext();
  }
  const page = desktop ? await app.firstWindow() : await context.newPage();
  if (desktop) {
    // The window can be reported before it starts loading, when its URL is still empty.
    await page.waitForURL(/^file:/, {timeout:60000});
    assert.equal(await app.evaluate(({app}) => app.isPackaged), true);
    assert.equal(new URL(page.url()).protocol, 'file:');
  }
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    const u = new URL(req.url());
    if (['http:','https:','ws:','wss:'].includes(u.protocol) && !( !desktop && u.origin === 'http://127.0.0.1:43123')) external.push(req.url());
  });
  if (!desktop) {
    await page.addInitScript(() => {
      Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true});
    });
    await page.goto('http://127.0.0.1:43123');
    // Preload lazy worker scripts before simulating network loss is not assumed.
  }
  await page.locator('#tab-encrypt').waitFor({state:'visible'});
  await page.locator('#tab-decrypt').click();
  await page.locator('#panel-decrypt').waitFor({state:'visible'});
  await page.locator('#tab-encrypt').click();
  await page.locator('#generate-demo').click();
  await page.waitForFunction(() => !document.querySelector('#play-toggle').disabled, undefined, {timeout:30000});
  {
    if (!desktop) {
      // Keep the local static application origin available for lazy worker assets.
      // Block every non-local network request; this is not full offline emulation.
      await context.route('**/*',route => {
        const u=new URL(route.request().url());
        return u.origin==='http://127.0.0.1:43123' ? route.continue() : route.abort();
      });
    }
    const message = 'Songseal synthetic offline qualification';
    const password = 'QA-only-passphrase-2026';
    await page.locator('#encrypt-message').fill(message);
    await page.locator('#encrypt-password').fill(password);
    await page.locator('#encrypt-track-outbox').uncheck();
    if (desktop) temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'songseal-qa-'));
    const sealAndSave = async name => {
      if (desktop) {
        const wav = path.join(temp,name);
        await app.evaluate(({dialog}, filePath) => { dialog.showSaveDialog = async () => ({canceled:false,filePath}); }, wav);
        await page.locator('#encrypt-save').click();
        const deadline = Date.now()+120000;
        while (!fs.existsSync(wav) || fs.statSync(wav).size < 44) {
          assert.ok(Date.now()<deadline,'WAV save timed out');
          await new Promise(r=>setTimeout(r,250));
        }
        await page.waitForFunction(()=>!document.querySelector('#encrypt-save').disabled,undefined,{timeout:120000});
        return wav;
      }
      const downloadPromise = page.waitForEvent('download', {timeout:120000});
      await page.locator('#encrypt-save').click();
      try {
        const wav = await (await downloadPromise).path();
        await page.waitForFunction(()=>!document.querySelector('#encrypt-save').disabled,undefined,{timeout:120000});
        return wav;
      } catch (error) {
        console.error(JSON.stringify({encryptStatus:await page.locator('#encrypt-status').textContent(),pageErrors:errors}));
        throw error;
      }
    };
    const wav = await sealAndSave('qualification.wav');
    assert.ok(wav);
    await page.locator('#tab-decrypt').click();
    await page.locator('#decrypt-file').setInputFiles({name:'qualification.wav',mimeType:'audio/wav',buffer:require('node:fs').readFileSync(wav)});
    await page.locator('#decrypt-password').fill(password);
    await page.locator('#decrypt-run').click();
    await page.waitForFunction(m=>document.querySelector('#decrypt-message').textContent===m,message,{timeout:120000});
    await page.locator('#tab-vault').click();
    await page.locator('#vault-master').fill(password);
    await page.locator('#vault-create').click();
    try {
      await page.locator('#vault-unlocked').waitFor({state:'visible',timeout:60000});
    } catch (error) {
      console.error(JSON.stringify({vaultStatus:await page.locator('#vault-status').textContent()}));
      throw error;
    }
    await page.locator('#tab-encrypt').click();
    await page.locator('#encrypt-track-outbox').check();
    const tracked = fs.readFileSync(await sealAndSave('outbox.wav'));
    const outbox = await page.evaluate(async () => {
      const done = request => new Promise((resolve,reject) => { request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error); });
      const db = await done(indexedDB.open('songseal-messenger-blobs'));
      const songs = await done(db.transaction('outbox').objectStore('outbox').getAll());
      db.close();
      return Promise.all(songs.map(async song => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',song)), b => b.toString(16).padStart(2,'0')).join('')));
    });
    assert.deepEqual(outbox,[require('node:crypto').createHash('sha256').update(tracked).digest('hex')],'The Outbox song must match the saved file byte for byte');
    await page.locator('#tab-vault').click();
    await page.locator('#vault-label').fill('Synthetic QA entry');
    await page.locator('#vault-password').fill(password);
    await page.locator('#vault-form button[type=submit]').click();
    await page.locator('#vault-list').getByText('Synthetic QA entry',{exact:true}).waitFor({timeout:60000});
    await page.locator('#vault-lock').click();
    await page.locator('#vault-locked').waitFor({state:'visible'});
    assert.equal(await page.locator('#vault-list').getByText('Synthetic QA entry',{exact:true}).count(),0);
    await page.locator('#vault-master').fill(password);
    await page.locator('#vault-unlock').click();
    await page.locator('#vault-list').getByText('Synthetic QA entry',{exact:true}).waitFor({timeout:60000});
    await page.locator('#vault-lock').click();
    if (!desktop) await context.unroute('**/*');
    console.log(JSON.stringify({desktop,roundtrip:true,outboxMatchesSavedFile:true,browserExternalNetworkBlocked:!desktop,vaultLockUnlock:true}));
  }
  const blocked = await page.evaluate(async () => {
    const violation = new Promise(resolve => document.addEventListener('securitypolicyviolation', e => resolve(e.violatedDirective), {once:true}));
    try { await fetch('https://songseal-runtime.invalid/probe'); return false; } catch { return await Promise.race([violation,new Promise(resolve=>setTimeout(()=>resolve('no-csp-event'),3000))]); }
  });
  assert.equal(blocked,'connect-src');
  if (desktop) {
    const popupResults = await page.evaluate(() => [
      'https://songseal-runtime.invalid/imported-link',
      'file://songseal-runtime.invalid/share/imported.html',
      'data:text/html,synthetic-popup'
    ].map(url => window.open(url) === null));
    assert.deepEqual(popupResults, [true,true,true]);
    assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length),1);
    const prefs = await app.evaluate(({BrowserWindow}) => {
      const p=BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
      return {contextIsolation:p.contextIsolation,nodeIntegration:p.nodeIntegration,sandbox:p.sandbox,spellcheck:BrowserWindow.getAllWindows()[0].webContents.session.isSpellCheckerEnabled()};
    });
    assert.deepEqual(prefs,{contextIsolation:true,nodeIntegration:false,sandbox:true,spellcheck:false});
    const permissions = await page.evaluate(async () => {
      const names = ['microphone','camera','geolocation','notifications','clipboard-read','midi','local-fonts','idle-detection','clipboard-write','persistent-storage'];
      const granted = [];
      for (const name of names) if ((await navigator.permissions.query({name})).state !== 'denied') granted.push(name);
      const listening = await navigator.mediaDevices.getUserMedia({audio:true}).then(() => true, () => false);
      const recordingScreen = await navigator.mediaDevices.getUserMedia({video:{mandatory:{chromeMediaSource:'desktop'}}}).then(() => true, () => false);
      return {granted, listening, recordingScreen, kept:await navigator.storage.persist()};
    });
    assert.deepEqual(permissions,{granted:['clipboard-write','persistent-storage'],listening:false,recordingScreen:false,kept:true});
  }
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({desktop,ui:true,demo:true,fetchRejected:true,cspDirective:blocked,observedExternalRequests:external.length,pageErrors:errors.length}));
} finally {
  await app?.close();
  await browser?.close();
  if (temp) removeSyntheticDirectory(temp,'songseal-qa-');
  if (profile) removeSyntheticDirectory(profile,'songseal-profile-');
}
