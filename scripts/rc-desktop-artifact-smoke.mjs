// Temporary artifact qualification harness; not a production or protocol change.
import { chromium, _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const mode = process.env.QA_MODE;
const desktop = true;
const evidence = path.resolve(process.env.QA_EVIDENCE || 'qa-evidence');
await fs.mkdir(evidence, {recursive:true});
const fixturePassword = 'fixture-password-cross-format';
const fixtureMessage = 'Songseal cross-format fixture plaintext';
const master = 'QA-only-master-passphrase';
const label = 'QA-only persistent entry';
const password = 'QA-only-song-password';
const message = 'QA-only authenticated WAV roundtrip';
let app, browser, context, page;
const results = [];
const errors = [], requests = [], probe = 'http://127.0.0.1:43299/probe';
const origin = 'http://127.0.0.1:43123';
const record = (control, detail) => {
  results.push({control, outcome:'pass', detail});
  console.log(JSON.stringify(results.at(-1)));
};
const wait = async (pred, arg) => page.waitForFunction(pred, arg, {timeout:60000});
const visible = async (id) => page.locator('#'+id).waitFor({state:'visible',timeout:60000});
const hidden = async (id) => page.locator('#'+id).waitFor({state:'hidden',timeout:60000});
const text = (id, value) => wait(({id,value})=>document.querySelector('#'+id)?.textContent?.includes(value),{id,value});
const status = (id, css) => wait(({id,css})=>document.querySelector('#'+id)?.classList.contains(css),{id,css});
const click = (id) => page.locator('#'+id).click({timeout:60000});
const fill = (id, value) => page.locator('#'+id).fill(value);
const tab = async (id) => { await click('tab-'+id); await visible('panel-'+id); };
const upload = async (file) => {
  await page.locator('#decrypt-file').setInputFiles([]);
  await page.locator('#decrypt-file').setInputFiles(file);
  await text('decrypt-status','WAV loaded.');
};
const dec = async (file, key, plaintext) => {
  await upload(file);
  await fill('decrypt-password',key);
  await click('decrypt-run');
  if(plaintext === null){
    await status('decrypt-status','error');
    await hidden('decrypt-result');
    assert.equal(await page.locator('#decrypt-message').textContent(),'');
  } else {
    await visible('decrypt-result');
    assert.equal(await page.locator('#decrypt-message').textContent(),plaintext);
    await text('decrypt-status','Message recovered.');
  }
};
try {
  if(desktop){
    app=await electron.launch({executablePath:process.env.QA_EXECUTABLE,args:[],timeout:60000});
    page=await app.firstWindow();
    assert.equal(await app.evaluate(({app})=>app.isPackaged),true,'require packaged application');
    await page.waitForURL(/^file:/,{waitUntil:'domcontentloaded',timeout:60000});
    assert.ok(page.url().startsWith('file:'),'expected packaged file URL rather than Vite dev server');
    const prefs=await app.evaluate(({BrowserWindow})=>{
      const wc=BrowserWindow.getAllWindows()[0].webContents;
      const p=wc.getLastWebPreferences();
      const s=wc.session;
      return {contextIsolation:p.contextIsolation,nodeIntegration:p.nodeIntegration,sandbox:p.sandbox,spellcheck:p.spellcheck??null,sessionSpellcheck:typeof s.isSpellCheckerEnabled==='function'?s.isSpellCheckerEnabled():null};
    });
    assert.equal(prefs.contextIsolation,true);
    assert.equal(prefs.nodeIntegration,false);
    assert.equal(prefs.sandbox,true);
    assert.notEqual(prefs.spellcheck,true);
    assert.equal(prefs.sessionSpellcheck,false,'require effective disabled spellcheck in the packaged session');
    record('packaged renderer preferences and effective session spellcheck',prefs);
  } else {
    browser=await chromium.launch();
    context=await browser.newContext({acceptDownloads:true});
    // Exercise browser download fallback; native file picker is deliberately not tested.
    await context.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
    await context.route('**/*',route=>{
      const url=route.request().url();
      return url.startsWith(origin+'/') ? route.continue() : route.abort();
    });
    page=await context.newPage();
  }
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{
    const u=new URL(r.url());
    if(['http:','https:','ws:','wss:'].includes(u.protocol) && (desktop || u.origin!==origin)) requests.push(r.url());
  });
  if(!desktop) await page.goto(origin,{waitUntil:'load'});
  await tab('encrypt');
  await click('generate-demo');
  await wait(()=>!document.querySelector('#play-toggle')?.disabled);
  record('clean launch and demo rendering','verified '+mode+' artifact in disposable runner');
  const csp=await page.evaluate(async probe=>{
    let violation;
    const heard=new Promise(resolve=>window.addEventListener('securitypolicyviolation',e=>{
      if(e.blockedURI.includes('127.0.0.1:43299')){violation=e.effectiveDirective;resolve();}
    },{once:true}));
    let rejected=false;
    try{await fetch(probe)}catch{rejected=true}
    await Promise.race([heard,new Promise(resolve=>setTimeout(resolve,2000))]);
    return {rejected,violation};
  },probe);
  assert.ok(csp.rejected && csp.violation==='connect-src',JSON.stringify(csp));
  record('renderer CSP external fetch rejection',csp);
  if(!desktop){
    await fill('encrypt-message',message);
    await fill('encrypt-password',password);
    const downloaded=page.waitForEvent('download',{timeout:60000});
    await click('encrypt-save');
    const download=await downloaded;
    const out=path.join(evidence,'roundtrip.wav');
    await download.saveAs(out);
    const wav=await fs.readFile(out);
    assert.equal(wav.subarray(0,4).toString(),'RIFF');
    assert.equal(wav.subarray(8,12).toString(),'WAVE');
    await tab('decrypt');
    await dec(out,password,message);
    record('WAN-blocked exported WAV roundtrip',{bytes:wav.length,sha256:createHash('sha256').update(wav).digest('hex'),savePath:'browser fallback',note:'loopback static assets available; no claim of OS network isolation'});
  }
  await tab('decrypt');
  for(const version of [1,2,3,4]){
    await dec(path.resolve('spec/fixtures/v'+version+'-regression.wav'),fixturePassword,fixtureMessage);
    record('v'+version+' fixture recovery','exact historical fixture decoded in real renderer');
  }
  const v4=path.resolve('spec/fixtures/v4-regression.wav');
  await dec(v4,'incorrect-QA-password',null);
  record('wrong password rejection','result hidden and plaintext empty');
  const changed=await fs.readFile(v4);
  assert.equal(changed.subarray(36,40).toString(),'data');
  for(let i=44;i<changed.length;i+=2) changed[i]&=254;
  const bad=path.join(evidence,'corrupted-fixture.wav');
  await fs.writeFile(bad,changed);
  await dec(bad,fixturePassword,null);
  record('corrupted payload rejection','valid WAV with LSB plane cleared; no plaintext');
  await tab('vault');
  await fill('vault-master',master);
  await click('vault-create');
  await visible('vault-unlocked');
  await fill('vault-label',label);
  await fill('vault-password',password);
  await page.locator('#vault-form button[type=submit]').click();
  await text('vault-status','Password saved');
  await text('vault-list',label);
  await click('vault-lock');
  await visible('vault-locked');
  assert.ok(!(await page.locator('#vault-list').textContent()).includes(label));
  await page.reload({waitUntil:'load'});
  await tab('vault');
  await fill('vault-master',master);
  await click('vault-unlock');
  await visible('vault-unlocked');
  await text('vault-list',label);
  record('vault reload persistence','new profile, saved entry, lock + reload + unlock');
  await tab('decrypt');
  await dec(v4,fixturePassword,fixtureMessage);
  await tab('vault');
  await click('vault-lock');
  assert.equal(await page.locator('#decrypt-message').textContent(),'');
  assert.equal(await page.locator('#decrypt-password').inputValue(),'');
  assert.ok(!(await page.locator('#vault-list').textContent()).includes(label));
  record('no stale plaintext after manual lock','decrypted UI, password field, vault listing cleared');
  // Start decrypt and lock in a controlled same-event-loop interleaving.
  await fill('vault-master',master);
  await click('vault-unlock');
  await visible('vault-unlocked');
  await tab('decrypt');
  await upload(v4);
  await fill('decrypt-password',fixturePassword);
  await page.evaluate(()=>{
    document.querySelector('#decrypt-run').click();
    document.querySelector('#vault-lock').click();
  });
  await wait(()=>!document.querySelector('#decrypt-run')?.disabled);
  assert.equal(await page.locator('#decrypt-message').textContent(),'');
  await hidden('decrypt-result');
  record('lock during decryption','same-event-loop controlled interleaving; not proof of all races');
  await tab('vault');
  await fill('vault-master',master);
  await click('vault-unlock');
  await visible('vault-unlocked');
  await fill('vault-label','QA should not persist');
  await fill('vault-password','QA transient secret');
  await page.evaluate(()=>{
    document.querySelector('#vault-form').requestSubmit();
    document.querySelector('#vault-lock').click();
  });
  await visible('vault-locked');
  await page.waitForTimeout(1000); // Allow pending KDF/commit callbacks to settle before reopening.
  await fill('vault-master',master);
  await click('vault-unlock');
  await visible('vault-unlocked');
  await text('vault-list',label);
  assert.ok(!(await page.locator('#vault-list').textContent()).includes('QA should not persist'));
  record('lock during pending vault commit','controlled early-lock interleaving; prior entry retained and staged entry absent');
  if(desktop){
    const before=page.url();
    await page.evaluate(probe=>{window.open(probe,'_blank')},probe);
    await page.waitForTimeout(300);
    assert.equal(app.windows().length,1);
    assert.equal(page.url(),before);
    record('external popup denied','packaged renderer; main window unchanged');
  }
  assert.deepEqual(requests.filter(u=>u!==probe),[]);
  assert.deepEqual(errors,[]);
  record('renderer request observation and page errors',{externalUnexpected:0,pageErrors:0,scope:'post-listener only; not process DNS/TCP or cold-start proof'});
} catch(e){
  console.error(e);
  results.push({control:'harness',outcome:'fail',detail:String(e)});
  process.exitCode=1;
  if(page) await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});
} finally{
  await fs.writeFile(path.join(evidence,'runtime-results.json'),JSON.stringify({mode,results,requests,errors},null,2));
  await app?.close();
  await browser?.close();
}
