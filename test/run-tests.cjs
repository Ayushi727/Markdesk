// Run the regression suite with: npm test
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const pdf = fs.readFileSync(path.join(root, 'pdf-export.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const quietConsole = { error() {} };

function section(source, start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing source section: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing source section end: ${end}`);
  return source.slice(from, to);
}

function parseXML(xml) {
  const rootNode = { localName: '#document', children: [], attributes: [], _text: '' };
  Object.defineProperty(rootNode, 'textContent', { get() { return this._text + this.children.map(c => c.textContent).join(''); } });
  const stack = [rootNode];
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<[^>]+>|[^<]+/g;
  for (const token of xml.match(tokens) || []) {
    if (token.startsWith('<!--') || token.startsWith('<?')) continue;
    if (token.startsWith('</')) { stack.pop(); continue; }
    if (token.startsWith('<')) {
      const tag = token.match(/^<\s*([^\s/>]+)/)?.[1];
      if (!tag) continue;
      const node = { localName: tag.split(':').at(-1), children: [], attributes: [], _text: '' };
      Object.defineProperty(node, 'textContent', { get() { return this._text + this.children.map(c => c.textContent).join(''); } });
      const attrText = token.slice(tag.length + 1, token.length - (token.endsWith('/>') ? 2 : 1));
      for (const match of attrText.matchAll(/([^\s=]+)\s*=\s*(["'])(.*?)\2/g)) {
        node.attributes.push({ localName: match[1].split(':').at(-1), value: match[3] });
      }
      stack.at(-1).children.push(node);
      if (!token.endsWith('/>')) stack.push(node);
    } else {
      const value = token.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      const parent = stack.at(-1);
      parent._text += value;
    }
  }
  const visit = node => {
    if (!Object.hasOwn(node, 'textContent')) Object.defineProperty(node, 'textContent', { get() { return this.children.map(c => c.textContent).join(''); } });
    node.getElementsByTagName = name => {
      const out = [];
      const walk = current => { for (const child of current.children) { if (name === '*' || child.localName === name) out.push(child); walk(child); } };
      walk(node);
      return out;
    };
    for (const child of node.children) visit(child);
  };
  visit(rootNode);
  rootNode.getElementsByTagName = name => {
    const out = [];
    const walk = node => { for (const child of node.children) { if (name === '*' || child.localName === name) out.push(child); walk(child); } };
    walk(rootNode);
    return out;
  };
  return rootNode;
}

const FakeDOMParser = class { parseFromString(xml) { return parseXML(xml); } };

test('XLSX import formats date serials and preserves general numbers', async () => {
  const source = section(app, 'async function xlsxToMarkdown(file){', '\nfunction newDoc');
  const convert = new Function('DOMParser', 'zipEntry', `${source}\nreturn xlsxToMarkdown;`)(FakeDOMParser, async (_file, entry) => {
    const files = {
      'xl/workbook.xml': '<workbook><sheets><sheet name="Data" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>5</v></c><c r="B1" s="1"><v>45000</v></c><c r="C1" s="1"><v>45001</v></c></row></sheetData></worksheet>'
    };
    if (!(entry in files)) throw new Error(`unexpected ZIP entry: ${entry}`);
    return files[entry];
  });
  const output = await convert({});
  assert.match(output, /\| 5 \| 2023-03-15 \| 2023-03-16 \|/);
});

test('IndexedDB transactions are serialized and aborted transactions reject', async () => {
  const source = section(app, 'function request(stores,mode,fn){', '\nasync function loadAll');
  let active = 0, peak = 0;
  const db = { transaction() {
    active++;
    peak = Math.max(peak, active);
    const tx = {
      error: null,
      objectStore(name) { return { getAll: () => ({ result: [name] }), put: value => ({ result: value.id }), add: value => ({ result: value.id }) }; },
      abort() { this.error = new Error('transaction aborted'); queueMicrotask(() => { active--; this.onabort?.(); }); }
    };
    setTimeout(() => { if (!tx.error) { active--; tx.oncomplete?.(); } }, 5);
    return tx;
  } };
  const build = new Function('db', 'transactionQueue', 'toast', 'storageErrorMessage', 'console', `${source}\nreturn {request, getQueue:()=>transactionQueue};`);
  const ctx = build(db, Promise.resolve(), () => {}, () => 'storage error', quietConsole);
  const values = await Promise.all([
    ctx.request('documents', 'readonly', store => store.getAll()),
    ctx.request(['documents', 'collections'], 'readonly', stores => [stores.documents.getAll(), stores.collections.getAll()])
  ]);
  assert.deepEqual(values, [['documents'], [['documents'], ['collections']]]);
  assert.equal(peak, 1, 'read/write transactions must not overlap or reorder');

  const aborting = build({ transaction() {
    return { error: null, objectStore: () => ({}), abort() { queueMicrotask(() => this.onabort?.()); } };
  } }, Promise.resolve(), () => {}, () => 'storage error', quietConsole);
  await assert.rejects(aborting.request('documents', 'readwrite', () => { throw new Error('bad operation'); }), /bad operation/);
});

test('putDocs reports true after a successful write whose request callback returns undefined', async () => {
  const source=section(app,'function putDocs(ids){','function esc');
  const saved=[],doc={id:'doc-1',title:'Note',content:'',collectionId:'target',updated:1};
  const build=new Function('docs','currentId','sharedView','editRevision','timer','documentSnapshot','guardedPutDocuments','nextUpdated','$','editor','toast',`${source};return putDocs;`);
  const putDocs=build([doc],null,false,0,null,d=>({...d,updated:2}),async entries=>{entries.forEach(entry=>saved.push(entry.snapshot));return true},()=>2,()=>({classList:{remove(){}},innerHTML:''}),{value:''},()=>{});
  assert.equal(await putDocs(['doc-1']),true,'successful transaction should not be mistaken for a failed move');
  assert.equal(saved[0].collectionId,'target');
});

test('theme toggle is an icon beside search, and the library list owns sidebar scrolling', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const sidebar = section(html, '<aside class="sidebar"', '</aside>');
  assert.doesNotMatch(sidebar, /id="themeToggle"/);
  const actions = section(html, '<div class="top-actions">', '</div></header>');
  assert.ok(actions.indexOf('id="searchOpen"') < actions.indexOf('id="themeToggle"'));
  assert.doesNotMatch(actions, /theme-label|Dark mode|Light mode/);
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(css, /\.sidebar\s*\{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.doc-list\s*\{[^}]*overflow-y:\s*auto[^}]*\}/);
  assert.match(css, /\.doc-list\s*\{[^}]*min-height:\s*0[^}]*\}/);
});

test('MarkDesk branding moves to the topbar center only while the desktop sidebar is collapsed', () => {
  const topbar = section(indexHtml, '<header class="topbar"', '</header>');
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(topbar, /<a class="brand topbar-brand" href="#" aria-label="MarkDesk workspace">/);
  assert.match(css, /\.topbar-brand\{display:none;position:absolute;left:50%;top:50%/);
  assert.match(css, /@media\(min-width:701px\)\{\.app-shell\.sidebar-hidden \.topbar-brand\{display:flex\}\}/);
  assert.match(css, /@media\(max-width:700px\)\{\.app-shell\.sidebar-hidden \.topbar-brand\{display:none\}\}/);
});

test('Workspace is not marked as the current section while a document is open', () => {
  const source = section(app, 'function showView(view,preserveDocument=false,skipHistory=false){', '\nfunction smartDefaultCollectionName');
  const makeNode = () => ({ hidden:false, classList:{toggle(name,value){this[name]=value}}, setAttribute(name,value){this[name]=value}, removeAttribute(name){delete this[name]} });
  const nodes = new Map(['#crumbTitle','#dirtyDot','#saveState','#content','.main'].map(id=>[id,makeNode()]));
  const nav = ['workspace','documents','collections','settings'].map(view=>Object.assign(makeNode(),{dataset:{view}}));
  const welcome=makeNode(),editorView=makeNode(),libraryView=makeNode(),settingsView=makeNode();
  const mount=new Function('$','$$','welcome','editorView','libraryView','settingsView','nav',"let activeView='workspace',restoringNavigation=false,currentId='doc-1',sharedView=false,workspaceFlow={sync:()=>null};const rememberNavigation=()=>{},renderLibrary=()=>{},syncJourneyBack=()=>{};"+source+';return {showView,nav}')(id=>nodes.get(id),()=>nav,welcome,editorView,libraryView,settingsView,nav);
  mount.showView('workspace',true,true);
  assert.equal(nav.find(x=>x.dataset.view==='workspace').classList.active,false);
  assert.equal(nav.find(x=>x.dataset.view==='workspace')['aria-current'],undefined);
  assert.equal(nav.find(x=>x.dataset.view==='documents').classList.active,false);
});

test('Workspace navigation returns to the capture home and honors pending-save failure', async () => {
  const source = section(app, 'async function navigateHome(){', '\nfunction smartDefaultCollectionName');
  let flushResult=true,flushCalls=0,remembered=0,exited=0,sidebarRenders=0,shown=[];
  const ui={classList:{remove(){}},innerHTML:''};
  const build=new Function('currentId','activeView','sharedView','flushPendingSave','rememberNavigation','exitSharedView','$','showView','renderSidebar',`${source};return {navigateHome,getCurrent:()=>currentId};`);
  const home=build('doc-1','workspace',false,async()=>{flushCalls++;return flushResult},()=>{remembered++},()=>{exited++},()=>ui,(...args)=>shown.push(args),()=>{sidebarRenders++});
  assert.equal(await home.navigateHome(),true);
  assert.equal(home.getCurrent(),null);
  assert.equal(flushCalls,1);
  assert.equal(remembered,1);
  assert.equal(sidebarRenders,1);
  assert.deepEqual(shown,[['workspace',false,true]]);
  flushResult=false;shown=[];
  const blocked=build('doc-2','workspace',false,async()=>false,()=>{remembered++},()=>{},()=>ui,(...args)=>shown.push(args),()=>{sidebarRenders++});
  assert.equal(await blocked.navigateHome(),false);
  assert.equal(blocked.getCurrent(),'doc-2');
  assert.equal(sidebarRenders,1,'keep the current document highlighted when leaving is blocked');
  assert.deepEqual(shown,[],'do not leave the editor when saving fails');
  assert.match(app,/if\(b\.dataset\.view==='workspace'\)\{if\(!await navigateHome\(\)\)return\}/);
});

test('workspace uses a full-column procedural flow field, not a scene image, and respects reduced motion', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const design = fs.readFileSync(path.join(root, 'revamp.css'), 'utf8');
  const base = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(html, /<main class="main">\s*<canvas class="workspace-flow" aria-hidden="true"><\/canvas>\s*<span class="workspace-flow-hint" aria-hidden="true">MOVE TO SHAPE THE CURRENTS<\/span>/);
  assert.doesNotMatch(html, /<svg class="room-scene"|<img[^>]+(?:room|workspace)|workspace-depth/i);
  assert.match(design, /\.main\.workspace-active\{background:var\(--bg\);\}/);
  assert.match(design, /\.workspace-flow\{position:absolute;z-index:0;inset:0;width:100%;height:100%/);
  assert.match(design, /@media\(prefers-reduced-motion:reduce\)\{\.workspace-flow\{opacity:.5;\}\.workspace-flow-hint\{display:none;\}\}/);
  assert.doesNotMatch(design, /radial-gradient|linear-gradient|backdrop-filter:blur/);
  assert.doesNotMatch(`${base}\n${design}`, /backdrop-filter:blur/);
  assert.match(design, /--bg:#e8e2d7/);
  assert.match(design, /--surface:#f0eadf/);
  assert.match(app, /function initWorkspaceFlow\(\)/);
  assert.match(app, /length:132/);
  assert.match(app, /prefers-reduced-motion: reduce/);
  assert.match(app, /new IntersectionObserver/);
  const flow = section(app, 'function initWorkspaceFlow(){', 'function readThemePreference()');
  assert.match(flow, /main\.addEventListener\('pointerenter',event=>interact\(event\)/);
  assert.match(flow, /main\.addEventListener\('pointermove',event=>interact\(event\)/);
  assert.match(flow, /pointerInside\?\.95:pointerEnergy/);
  assert.match(flow, /const steps=Math\.max\(96,Math\.min\(200,Math\.ceil\(width\/8\)\)\)/);
  assert.match(flow, /nearPointer\?2\.2/);
  assert.match(flow, /function fieldPoint\(x,y,time\)/);
  assert.doesNotMatch(flow, /pointerdown|pulses|ring|ripple/i);
  assert.match(app, /document\.addEventListener\('visibilitychange',sync\)/);
  assert.match(app, /setTimeout\(\(\)=>\{timer=0;frame=requestAnimationFrame/);
  assert.match(app, /contentRoot\.classList\.toggle\('workspace-active',view==='workspace'\)/);
  assert.match(app, /workspaceFlow\?\.sync\(\)/);
});

test('The old capture avatar is replaced by a responsive companion perched on the capture card', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const design = fs.readFileSync(path.join(root, 'revamp.css'), 'utf8');
  assert.ok(!html.includes('id="capturePet"'), 'the previous capture avatar must be removed');
  assert.ok(!html.includes('class="pet-rig"'), 'the old inline SVG rig must be removed');
  assert.ok(html.includes('<div class="capture-stage"><div class="capture-box" id="dropZone">'));
  assert.ok(html.includes('<video class="capture-companion" autoplay loop muted playsinline'));
  assert.ok(html.includes('assets/markdesk-companion-seated-noscarf-loop-transparent.webm'));
  assert.ok(html.indexOf('class="capture-companion"') > html.indexOf('id="dropZone"'));
  assert.ok(html.indexOf('class="capture-companion"') < html.indexOf('class="quick-row"'));
  assert.ok(design.includes('.capture-stage{position:relative'));
  assert.ok(design.includes('bottom:calc(100% - clamp(8px,1vw,14px))'));
  assert.ok(design.includes('width:clamp(82px,10vw,122px)'));
  assert.ok(design.includes('@media(max-width:700px){.capture-stage'));
  assert.ok(design.includes('@media(max-width:360px){.capture-stage'));
  assert.ok(!html.includes('class="editor-companion"'), 'the animation belongs on the visible capture screen');
  assert.ok(!app.includes('setPetMood'), 'the removed capture avatar must have no stale event hooks');
});

test('cross-tab document writes reject stale revisions without replacing newer data', async () => {
  const source = section(app, 'function guardedPutDocuments(entries){', '\nfunction nextUpdated');
  const records = new Map([['doc-1', { id: 'doc-1', content: 'remote', updated: 2 }]]);
  const build = new Function('STORE', 'db', 'transactionQueue', `${source};return {guardedPutDocuments,getQueue:()=>transactionQueue};`);
  const db = { transaction() {
    let aborted = false;
    const tx = {
      error: null,
      objectStore() {
        return {
          get(id) { const req = {}; queueMicrotask(() => { req.result = records.get(id); req.onsuccess?.(); }); return req; },
          put(value) { records.set(value.id, value); }
        };
      },
      abort() { aborted = true; queueMicrotask(() => tx.onabort?.()); }
    };
    setTimeout(() => { if (!aborted) tx.oncomplete?.(); }, 0);
    return tx;
  } };
  const context = build('documents', db, Promise.resolve());
  await context.guardedPutDocuments([{ id:'doc-1', expectedUpdated:2, snapshot:{id:'doc-1',content:'local',updated:3} }]);
  assert.equal(records.get('doc-1').content, 'local');
  await assert.rejects(context.guardedPutDocuments([{ id:'doc-1', expectedUpdated:2, snapshot:{id:'doc-1',content:'stale',updated:4} }]), error => error.name === 'DocumentConflictError');
  assert.equal(records.get('doc-1').content, 'local', 'a stale tab must not overwrite the latest saved version');
});

test('conflict recovery keeps a persistent copy action and file imports stay attached to their starting document', () => {
  assert.match(indexHtml, /id="conflictBanner" role="alert"/);
  assert.match(indexHtml, /id="conflictCopy"/);
  assert.match(app, /if\(currentId!==targetId\).*?switched documents/s);
  assert.match(indexHtml, /Save my edits as a copy/);
});

test('Markdown link handling rejects script schemes after trimming and controls', () => {
  const source = section(app, 'function safeURL(value){', '\nfunction inline');
  const safeURL = new Function(`${source}; return safeURL;`)();
  for (const value of ['javascript:alert(1)', ' javascript:alert(1)', '\tdata:text/html,boom', 'vbscript:msgbox(1)', 'https:\\evil.example']) {
    assert.equal(safeURL(value), false, `unsafe link accepted: ${JSON.stringify(value)}`);
  }
  for (const value of ['https://example.com/path', 'mailto:hello@example.com', '/documents/one', '#section', 'relative/path']) {
    assert.equal(safeURL(value), true, `safe link rejected: ${value}`);
  }
});

test('Markdown heading IDs remain unique and match the generated table of contents', () => {
  const rendererSource = section(app, 'function renderMD(src,headingIds=new Set()){', '\nfunction sanitizeHTML');
  const renderMD = new Function('esc', 'slug', 'inline', 'sanitizeHTML', `${rendererSource}; return renderMD;`)(
    value => String(value).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]),
    value => value.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').trim().replace(/\s+/g, '-') || 'section',
    value => value,
    value => value
  );
  const rendered = renderMD('# Intro\n# Intro\n> # Intro\n# Intro-2');
  assert.match(rendered, /id="intro"/);
  assert.match(rendered, /id="intro-2"/);
  assert.match(rendered, /id="intro-3"/);
  assert.match(rendered, /id="intro-2-2"/);
  assert.match(app, /function toc\(md\)\{const seen=new Set\(\);return collectHeadings\(md\)/);
});

test('CSV parser handles quoted fields and rejects pathological row or column counts safely', () => {
  const source = section(app, 'function csvParse(text,delimiter=', '\nfunction jsonToMarkdown');
  const { csvParse, csvToMD } = new Function(`${source};return {csvParse,csvToMD};`)();
  assert.deepEqual(csvParse('name,note\r\nAda,"likes, commas"\r\nLin,"two\nlines"'), [
    ['name','note'], ['Ada','likes, commas'], ['Lin','two\nlines']
  ]);
  assert.match(csvToMD('a,b\n1,2'), /\| a \| b \|/);
  assert.throws(() => csvParse(Array(1001).fill('x').join(',')), /1,000 columns/);
  assert.throws(() => csvParse('x\n'.repeat(100001)), /100,000 rows/);
});

test('imports and backup restore bound untrusted file sizes and ZIP expansion', () => {
  assert.match(app, /maxFile=20\*1024\*1024,maxBatch=50\*1024\*1024/);
  assert.match(app, /Choose up to 50 files at a time/);
  assert.match(app, /readLimitedStream\(stream,25\*1024\*1024\)/);
  assert.match(app, /This backup is larger than the 50 MB restore limit/);
  assert.match(app, /backup\?\.version!==1/);
  assert.match(app, /let importedBytes=0/);
  const utf8Source = app.match(/function utf8ByteLength\(value,limit=Infinity\)\{[^\n]+\}/)?.[0];
  assert.ok(utf8Source, 'bounded UTF-8 byte counter should exist');
  const utf8ByteLength = new Function(`${utf8Source};return utf8ByteLength;`)();
  assert.equal(utf8ByteLength('hello'), 5);
  assert.equal(utf8ByteLength('café'), 5);
  assert.equal(utf8ByteLength('🌿'), 4);
  assert.equal(utf8ByteLength('🌿', 3), 4, 'byte counting should stop once the budget is exceeded');
  assert.match(app, /importedBytes\+contentBytes>40\*1024\*1024/);
  assert.match(app, /const MAX_PREVIEW_CHARS=500000,MAX_PREVIEW_LINES=8000/);
  assert.match(app, /let id=uid\(\);while\(used\.has\(id\)\)id=uid\(\)/);
  assert.match(app, /beforeunload',event=>\{if\(currentId&&!sharedView/);
  assert.match(app, /portal,fencedframe,object,embed,form,button,input,select,textarea/);
});

test('workspace layout stays fluid and theme follows system preference safely', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const design = fs.readFileSync(path.join(root, 'revamp.css'), 'utf8');
  assert.match(html, /matchMedia\?\.\('\(prefers-color-scheme: dark\)'\)/);
  assert.match(html, /aria-pressed="false"/);
  assert.match(design, /\.content\{width:100%;max-width:none/);
  assert.match(design, /scrollbar-width:none/);
  assert.match(design, /100dvh/);
  assert.match(design, /@media\(max-width:480px\)/);
  assert.match(app, /function readThemePreference\(\)\{try\{return localStorage\.getItem\('markdesk-theme'\)\}catch\{return null\}\}/);
  assert.match(app, /getComputedStyle\(document\.documentElement\)\.getPropertyValue\('--bg'\)/);
  assert.match(app, /themeMedia\?\.addEventListener\?\.\('change'/);
  assert.match(app, /if\(persist\)\{followSystemTheme=false/);
  assert.match(app, /if\(followSystemTheme\)setTheme\(e\.matches\?'dark':'light',false\)/);
});

test('collections show totals, support visible bulk selection, and preserve documents on bulk delete', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="collectionCount"/);
  assert.match(html, /id="libraryCount"/);
  assert.match(html, /id="libraryHeadingText"/);
  assert.match(app, /\$\('#libraryHeadingText'\)\.textContent/);
  assert.match(app, /selectedCollections=new Set\(\)/);
  const selectionStatus = section(app, 'function updateSelectionStatus(){', '\nfunction filterLibrary');
  assert.match(selectionStatus, /\$\('#selectedCount'\)\.textContent=`\$\{count\} selected`/);
  assert.doesNotMatch(selectionStatus, /choose one more to combine/);
  assert.match(app, /data-select-col=/);
  assert.match(app, /showDeleteCollectionsConfirmation\(\[\.\.\.selectedCollections\]\)/);
  assert.match(app, /affected=\(all\.result\|\|\[\]\)\.filter\(doc=>ids\.includes\(doc\.collectionId\)\)/);
  assert.match(app, /Deleted \$\{removed\.length\} collection/);
  assert.match(app, /toastAction\(`Deleted \$\{removed\.length\} collection/);
});

test('bulk collection deletion keeps documents and undo restores collection links', async () => {
  const source = section(app, 'async function deleteCollections(ids){', '\nasync function deleteDocuments');
  const collections = [{ id: 'c-1', name: 'Research' }];
  const docs = [{ id: 'd-1', title: 'Note', content: '# Keep me', collectionId: 'c-1', updated: 1 }];
  const selectedCollections = new Set(['c-1']);
  const box = { classList: { add() {} } };
  const stores = {
    documents: { getAll() { const req={result:docs.map(doc=>({...doc}))};queueMicrotask(()=>req.onsuccess?.());return req; }, put(value) { const i = docs.findIndex(d => d.id === value.id); i < 0 ? docs.push({ ...value }) : docs.splice(i, 1, { ...value }); } },
    collections: {
      put(value) { const i = collections.findIndex(c => c.id === value.id); i < 0 ? collections.push({ ...value }) : collections.splice(i, 1, { ...value }); },
      delete(id) { const i = collections.findIndex(c => c.id === id); if (i >= 0) collections.splice(i, 1); }
    }
  };
  let undo;
  const build = new Function('STORE','CSTORE','collections','docs','currentId','flushPendingSave','request','storageErrorMessage','$','selectedCollections','loadAll','activeView','renderLibrary','toastAction','nextUpdated','toast',`${source};return deleteCollections;`);
  const remove = build('documents','collections',collections,docs,null,async()=>true,async(_stores,_mode,fn)=>{const result=fn(stores);await new Promise(resolve=>setTimeout(resolve,0));return result},()=> 'storage error',selector=>selector==='#bulkDeleteConfirm'?box:null,selectedCollections,async()=>{},'collections',()=>{},(_message,_label,callback)=>{undo=callback},n=>n+1,()=>{});
  await remove(['c-1']);
  assert.equal(collections.length,0);
  assert.equal(docs[0].collectionId,null,'documents should remain in the library, unfiled');
  assert.equal(selectedCollections.size,0);
  await undo();
  assert.equal(collections[0].name,'Research');
  assert.equal(docs[0].collectionId,'c-1','undo should restore the original collection relationship');
});

test('sidebar collection delete icon confirms deletion and keeps its documents unfiled', async () => {
  const sidebar = section(app, 'function renderSidebar(revealDocumentId=null){', '\nfunction toggleSidebarCollection');
  const confirmation = section(app, 'function showSidebarCollectionDeleteConfirmation(id,trigger){', '\nasync function deleteCollections');
  const clickHandler = section(app, "$('#docList').addEventListener('click'", "$('#docList').addEventListener('keydown'");
  const sidebarStyles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(sidebar, /data-col-delete="\$\{esc\(c\.id\)\}"/);
  assert.match(sidebarStyles, /\.doc-group-actions button\{[\s\S]*?opacity:0/);
  assert.match(sidebarStyles, /\.doc-group-label:hover \.doc-group-actions button,.doc-group-actions button:focus\{opacity:1\}/);
  assert.match(sidebarStyles, /@media\(hover:none\)\{\.doc-group-actions button\{opacity:1\}\}/);
  assert.doesNotMatch(sidebarStyles, /button\[data-col-delete\]\{opacity:1/);
  assert.match(clickHandler, /showSidebarCollectionDeleteConfirmation\(deleteCol\.dataset\.colDelete,deleteCol\)/);
  const elements = new Map(['#genericPopover','#cancelSidebarCollectionDelete','#confirmSidebarCollectionDelete'].map(id => [id,{ onclick: null }]));
  const calls = [];
  const confirm = new Function('collections','docs','openPopover','$','esc','closePopover','deleteCollections', `${confirmation};return showSidebarCollectionDeleteConfirmation;`)(
    [{id:'c1',name:'Research'}], [{id:'d1',collectionId:'c1'}],
    (_trigger,html) => calls.push({html}), selector => elements.get(selector), String,
    () => calls.push({closed:true}), async ids => calls.push({deleted:ids})
  );
  confirm('c1',{});
  assert.match(calls[0].html,/document will stay in your library, unfiled/);
  await elements.get('#confirmSidebarCollectionDelete').onclick();
  assert.deepEqual(calls.find(call=>call.deleted)?.deleted,['c1']);
});

test('interactive document cards and row titles are keyboard reachable with visible focus', () => {
  const design = fs.readFileSync(path.join(root, 'revamp.css'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const documentMenu = section(app, 'function showDocMenu(', '\nfunction chooseCollection');
  assert.match(html, /id="genericPopover" role="group" aria-label="Actions" aria-hidden="true"/);
  assert.match(app, /requestAnimationFrame\(\(\)=>pop\.querySelector\(.*?\?\.focus\(\)\)/);
  assert.match(app, /function closePopover\(restoreFocus=true\)/);
  assert.match(documentMenu, /moveDocCollection/);
  assert.doesNotMatch(documentMenu, /deleteDoc/);
  assert.match(app, /class="recent-card" data-id="\$\{esc\(d\.id\)\}" role="button" tabindex="0"/);
  assert.match(app, /recentGrid'\)\.addEventListener\('keydown'/);
  assert.match(app, /data-open="\$\{esc\(d\.id\)\}" role="button" tabindex="0"/);
  assert.match(app, /libraryList'\)\.addEventListener\('keydown'/);
  assert.match(app, /class="doc-name" aria-label="Open document/);
  assert.match(design, /\.recent-card:focus-visible/);
  assert.match(design, /\.doc-group-actions button\{width:28px;height:28px/);
  assert.match(design, /\.row-actions button\{min-width:28px;min-height:28px/);
});

test('text and primary actions meet WCAG AA contrast in light and dark themes', () => {
  const design = fs.readFileSync(path.join(root, 'revamp.css'), 'utf8');
  const light = Object.fromEntries([...design.match(/:root\{([\s\S]*?)\}/)[1].matchAll(/(--[\w-]+):\s*(#[\da-f]{3,8})/gi)].map(([,key,value])=>[key,value]));
  const dark = Object.fromEntries([...design.match(/:root\[data-theme="dark"\]\{([\s\S]*?)\}/)[1].matchAll(/(--[\w-]+):\s*(#[\da-f]{3,8})/gi)].map(([,key,value])=>[key,value]));
  const luminance = hex => {
    let value=hex.slice(1);if(value.length===3)value=[...value].map(ch=>ch+ch).join('');
    const rgb=[0,2,4].map(i=>parseInt(value.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
    return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
  };
  const contrast=(a,b)=>{const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (hi+.05)/(lo+.05)};
  for (const [name,tokens,bg] of [['light',light,light['--surface']],['dark',dark,dark['--surface']]]) {
    for (const token of ['--ink','--ink-2','--ink-3','--ink-4','--accent']) assert.ok(contrast(tokens[token],bg)>=4.5,`${name} ${token} fails 4.5:1 against surface`);
    assert.ok(contrast('#ffffff',tokens['--accent-strong'])>=4.5,`${name} primary button label fails 4.5:1`);
  }
});

test('semantic danger and success surfaces adapt across light and dark themes', () => {
  const core = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const confirm = section(core, '.popover .pop-confirm{', '.popover .pop-confirm:not(.hidden)');
  assert.match(confirm, /background:var\(--err-soft\);[\s\S]*color:var\(--err\)/);
  assert.doesNotMatch(confirm, /#fee2e2|#7f1d1d/i);
  assert.match(core, /\.popover \.pop-confirm \.button\.subtle\{background:var\(--surface\)/);
  assert.match(core, /\.popover \.pop-confirm \.button\.danger\{background:var\(--err-strong\)/);
  assert.match(core, /\.status-pill\{[^}]*color:var\(--ok-text\)[^}]*background:var\(--ok-soft\)/);
  const design = fs.readFileSync(path.join(root, 'revamp.css'), 'utf8');
  assert.match(design, /--danger-surface:#fff1f0/);
  assert.match(design, /:root\[data-theme="dark"\]\s*\{[^}]*--danger-surface:#311d22/);
  assert.match(design, /\.inline-confirm\{background:var\(--danger-surface\)/);
  assert.match(design, /\.popover \.pop-confirm\{background:var\(--danger-surface\)/);
  assert.match(design, /--status-surface:#183126/);
});

test('sidebar document dragging uses pointer capture across input types and preserves external drops', async () => {
  const source = section(app, '// Move a sidebar document between collections', "$('#bulkDelete')");
  const sidebarMarkup = section(app, 'function renderSidebar(', '\nfunction toggleSidebarCollection');
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert.match(sidebarMarkup, /draggable="false"/);
  assert.match(sidebarMarkup, /scrollIntoView\(\{block:'nearest',behavior:'smooth'\}\)/);
  assert.match(css, /\.doc-entry\s*\{[^}]*user-select:\s*none/);
  assert.match(css, /\.doc-entry\.move-confirmed\s*\{[^}]*sidebarMoveConfirmed/);
  assert.match(css, /\.doc-drag-preview\s*\{[^}]*position:\s*fixed[^}]*pointer-events:\s*none/);
  assert.match(css, /\.doc-list\.drag-over-unfiled::after\s*\{[^}]*Drop here to unfile/);
  const handlers = {}, documentHandlers = {}, flags = new Set(), messages = [], persisted = [{ id: 'doc-1', title: 'Note', content: '', collectionId: 'source' }];
  const docs = persisted.map(d => ({ ...d })), expanded = new Set(), undo = [];
  let pointTarget, pointerDownPrevented = 0, capturedPointer = null;
  const docList = {
    classList: { add: x => flags.add(x), remove: (...xs) => xs.forEach(x => flags.delete(x)) },
    querySelectorAll: () => [], contains: el => el === dropGroup || el === sourceGroup || el === docList, closest: () => null,
    getBoundingClientRect: () => ({ left: 0, right: 280, top: 0, bottom: 500 }), scrollTop: 0,
    addEventListener: (name, fn) => { handlers[name] = fn; }
  };
  const previews=[];
  const document = {
    addEventListener: (name, fn) => { documentHandlers[name] = fn; }, elementFromPoint: () => pointTarget,
    createElement: () => ({ style: {}, className: '', innerHTML: '', setAttribute() {}, getBoundingClientRect() { return { width: parseFloat(this.style.width)||200, height: parseFloat(this.style.height)||34 }; }, remove() { this.removed=true; } }),
    body: { appendChild: element => previews.push(element) }
  };
  const $ = selector => selector === '#docList' ? docList : null;
  let renderCount=0;const actionMessages=[],renderCountAtWrite=[],revealedIds=[];
  const persist=async()=>{persisted.splice(0,persisted.length,...docs.map(d=>({...d})));return true};
  const setup = new Function('$','docs','putDocs','loadAll','toastAction','expandedCollections','document','handlers','window','toast','renderSidebar',`${source}\nreturn handlers;`);
  setup($, docs, async ids=>{assert.deepEqual(ids,['doc-1']);renderCountAtWrite.push(renderCount);return persist()}, async () => { docs.splice(0,docs.length,...persisted.map(d=>({...d}))); }, (message,_label,undoMove) => { actionMessages.push(message);undo.push(undoMove); }, expanded, document, handlers, { innerWidth: 1024, innerHeight: 768 }, message => messages.push(message), id => { renderCount++;revealedIds.push(id); });
  const dropGroup = { dataset: { dropTarget: 'destination' }, classList: { add() {}, remove() {} }, closest: selector => selector==='[data-drop-target]' ? dropGroup : null };
  const sourceGroup = { dataset: { dropTarget: 'source' }, classList: { add() {}, remove() {} }, closest: selector => selector==='[data-drop-target]' ? sourceGroup : null };
  const row = { dataset: { draggableDoc: 'doc-1' }, innerHTML: '<span>Note</span>', classList: { add() {}, remove() {} }, setPointerCapture(id) { capturedPointer=id; }, getBoundingClientRect: () => ({ left: 0, top: 80, width: 200, height: 34 }) };
  const pointerTarget = { closest: selector => selector==='[data-draggable-doc]' ? row : null };
  const outsideTarget = { closest: () => null };
  const movePointer = async (pointerType, pointerId, target, upTarget=target, end='pointerup') => {
    pointTarget = target;
    const handle = pointerType==='touch' ? {} : null;
    const eventTarget = handle ? { closest: selector => selector==='[data-draggable-doc]' ? row : selector==='[data-doc-drag-handle]'||selector==='button' ? handle : null } : pointerTarget;
    handlers.pointerdown({ target: eventTarget, button: pointerType==='mouse'?0:-1, isPrimary: true, pointerType, pointerId, clientX: 0, clientY: 100, cancelable: true, preventDefault() { pointerDownPrevented++; } });
    documentHandlers.pointermove({ pointerId, clientX: 12, clientY: 100, cancelable: true, preventDefault() {} });
    pointTarget=upTarget;
    await documentHandlers[end]({ pointerId, clientX: 12, clientY: 100 });
  };

  await movePointer('mouse', 4, dropGroup, sourceGroup);
  assert.equal(capturedPointer, 4, 'mouse and touchpad drags should capture the pointer');
  assert.equal(pointerDownPrevented, 1, 'mouse down should prevent text selection immediately');
  assert.equal(previews[0].style.left, '12px', 'the grabbed point should stay under the pointer horizontally');
  assert.equal(previews[0].style.top, '80px', 'the grabbed point should stay under the pointer vertically');
  assert.equal(previews[0].removed, true, 'the floating preview should be removed after drop');
  assert.equal(docs[0].collectionId, 'destination');
  assert.ok(expanded.has('destination'));
  assert.ok(renderCountAtWrite[0]>0, 'the sidebar should render the optimistic move before IndexedDB persistence');
  assert.equal(revealedIds[0], 'doc-1', 'the newly moved row should be scrolled into view immediately');
  assert.match(actionMessages[0], /Moved "Note" to this collection/);
  await undo[0]();
  assert.equal(docs[0].collectionId, 'source', 'undo must update the reloaded document object');

  await movePointer('mouse', 5, outsideTarget);
  assert.equal(docs[0].collectionId, null, 'mouse drop outside the sidebar should unfile the document');
  await movePointer('mouse', 6, dropGroup, dropGroup, 'pointercancel');
  assert.equal(docs[0].collectionId, 'destination', 'an active canceled pointer sequence should commit to its highlighted target');
  await movePointer('mouse', 7, outsideTarget);
  assert.equal(docs[0].collectionId, null, 'mouse drop outside the sidebar should unfile the document');
  await handlers.drop({ preventDefault(){}, dataTransfer: { getData: () => 'doc-1' }, target: dropGroup });
  assert.equal(docs[0].collectionId, 'destination', 'native drops from the Library view should remain supported');
  await movePointer('mouse', 8, dropGroup);
  assert.equal(messages.at(-1), 'Already in this collection', 'same-collection drops should explain the no-op');
  await movePointer('touch', 9, docList);
  assert.equal(docs[0].collectionId, null, 'touch handle drop outside a collection should unfile the document');
  assert.equal(pointerDownPrevented, 6, 'mouse and touch drags must prevent default selection/gestures');
});

test('document rename persists the editor title for active and inactive documents', async () => {
  const source = section(app, 'async function renameDocument(id,value){', '\nfunction showDocMenu');
  const run = new Function('$','docs','currentId','sharedView','markEdit','flushPendingSave','persist','toast',`${source}\nreturn renameDocument;`);
  const activeDoc = { id: 'active', title: 'Before', content: 'edited' }, activeFields = { '#docTitle': { value: '' }, '#crumbTitle': { textContent: '' } };
  let marked = 0, activeFlush = 0;
  const renameActive = run(selector => activeFields[selector], [activeDoc], 'active', false, () => { marked++; }, async id => { activeFlush++; assert.equal(id,'active'); return true; }, async () => { throw Error('active rename should flush the editor'); }, () => {});
  assert.equal(await renameActive('active','  Updated title  '), true);
  assert.equal(activeFields['#docTitle'].value, 'Updated title');
  assert.equal(activeFields['#crumbTitle'].textContent, 'Updated title');
  assert.equal(marked, 1);
  assert.equal(activeFlush, 1);

  const inactiveDoc = { id: 'inactive', title: 'Before', content: 'kept' }, stored = [];
  const renameInactive = run(() => ({}), [inactiveDoc], null, false, () => {}, async () => true, async doc => { stored.push({...doc}); return true; }, () => {});
  assert.equal(await renameInactive('inactive','Renamed'), true);
  assert.equal(stored[0].title, 'Renamed');
});

test('sidebar collections start collapsed and expand for the active document', () => {
  assert.match(app, /expandedCollections=new Set\(\)/);
  const sidebar = section(app, 'function renderSidebar(revealDocumentId=null){', '\nfunction toggleSidebarCollection');
  assert.match(sidebar, /expanded=expandedCollections\.has\(c\.id\)/);
  assert.match(sidebar, /const children=expanded\?/);
  assert.match(sidebar, /aria-expanded="\$\{expanded\}"/);
  const openDoc = section(app, 'async function openDoc(id){', '\nfunction setPaneMode');
  assert.match(openDoc, /if\(d\.collectionId\)expandedCollections\.add\(d\.collectionId\)/);
});

test('collection new-document menu handles clicks on nested button content', () => {
  const source = section(app, 'function addDocumentsToCollection(colId,trigger){', '\nfunction extractLinkTargets');
  assert.match(source, /e\.target\.closest\('#colNewBlankDoc'\)/);
  assert.match(source, /createDocument\('', 'Untitled document', \{collectionId:colId\}\)/);
});

test('new document creation writes before opening and reports storage failure', async () => {
  const source = section(app, "async function createDocument(content='',title='Untitled document',opts={}){", '\nasync function openDoc');
  function make({ fail = false } = {}) {
    const stored = [], docs = [], opened = [], messages = [];
    let id = 0;
    const loadAll = async () => { docs.splice(0, docs.length, ...stored.map(d => ({ ...d }))); };
    const request = async (_store, _mode, fn) => {
      if (fail) throw new Error('quota');
      return fn({ add(d) { stored.push({ ...d }); return { result: d.id }; } });
    };
    const run = new Function('STORE','newDoc','request','loadAll','openDoc','flushPendingSave','toast','storageErrorMessage','renderSidebar','renderRecent','docs','collections','console', `let currentId=null,creatingDocument=false;${source};return createDocument;`);
    return { create: run('documents', (title, content) => ({ id: `doc-${++id}`, title, content, collectionId: null, created: 1, updated: 1 }), request, loadAll, async id => opened.push(id), async () => true, message => messages.push(message), e => `Could not create: ${e.message}`, () => {}, () => {}, docs, [], quietConsole), stored, docs, opened, messages };
  }
  const ok = make();
  const id = await ok.create('content', 'First note');
  assert.equal(id, 'doc-1');
  assert.equal(ok.stored.length, 1);
  assert.equal(ok.docs[0].content, 'content');
  assert.deepEqual(ok.opened, [id]);

  const broken = make({ fail: true });
  assert.equal(await broken.create('', 'Cannot save'), null);
  assert.equal(broken.opened.length, 0);
  assert.ok(broken.messages.some(message => message.includes('quota')));
});

test('simple merge concatenates document bodies only, then asks whether to keep or discard originals', async () => {
  const builderSource = section(app, 'function buildMergedOutput(', '\nfunction mergeRowsHTML');
  const build = new Function(`${builderSource}\nreturn buildMergedOutput;`)();
  assert.equal(build(['  Body one  ', 'Body two']), 'Body one\n\nBody two');
  const merge = section(app, 'function mergeDialog(ids,trigger){', '\nfunction zipStore');
  assert.match(merge, /Continue/);
  assert.match(merge, /confirmMergeOriginals\(picked,trigger\|\|/);
  assert.doesNotMatch(merge, /preview|table of contents|common heading/i);
  const combine = section(app, 'async function combineDocuments(ids,discard=false){', '\nfunction confirmMergeOriginals');
  assert.match(combine, /buildMergedOutput\(docs\.filter\(d=>picked\.includes\(d\.id\)\)\.map\(d=>d\.content\)\)/);
  const choice=section(app,'function confirmMergeOriginals(ids,trigger){','\nfunction mergeDialog');
  assert.match(choice,/Keep originals/);
  assert.match(choice,/Discard originals/);
  assert.match(choice,/openPopover\(anchor/);
  assert.doesNotMatch(choice,/openSheet/);
  assert.match(choice,/combineDocuments\(ids,true\)/);
  const documents=[{id:'a',content:'Alpha body',title:'Alpha filename'},{id:'b',content:'Beta body',title:'Beta filename'}],created=[];
  const run=new Function('docs','currentId','sharedView','flushPendingSave','buildMergedOutput','createDocument','toast',`${combine};return combineDocuments;`)(documents,null,false,async()=>true,build,async(content,title)=>{created.push({content,title});return 'combined'},()=>{});
  await run(['b','a']);
  assert.deepEqual(created,[{content:'Alpha body\n\nBeta body',title:'Combined document'}]);
});

test('document titles are used as export filenames, not injected into export content', () => {
  const exporter = section(app, 'exportDoc=async function(type', '\nfunction download');
  assert.ok(exporter.includes("download(doc.content,base+'.md'"));
  assert.ok(exporter.includes("download(markdownPlain(doc.content),base+'.txt'"));
  assert.match(exporter, /renderMD\(doc\.content\)/);
  assert.doesNotMatch(pdf, /doc\.title/);
  const importSource = section(app, 'async function readFiles(files,mode=importMode){', '\nfunction startCollectionRename');
  assert.match(importSource, /imports\.map\(x=>x\.content\.trim\(\)\)\.filter\(Boolean\)\.join\(/);
  assert.doesNotMatch(importSource, /## \$\{x\.title\}/);
});

test('Move to uses direct pickers in Documents and bulk actions, with a branch-out submenu in document options', () => {
  const optionsSource = section(app, 'function collectionMoveOptions(ids){', '\nfunction closeMoveToPopover');
  const submenuSource = section(app, 'function openMoveToSubmenu(trigger,ids){', '\nfunction quickCreateCollection');
  const bulk = section(app, "$('#bulkMove').onclick=", "$('#renameCollection').onclick=");
  const sidebarMenu = section(app, 'function showDocMenu(id,trigger){', '\nfunction openDirectCollectionPicker');
  const directPicker = section(app, 'function openDirectCollectionPicker(ids,trigger){', '\nfunction chooseCollection');
  const choose = section(app, 'function chooseCollection(id,trigger){', '\nasync function moveDocumentsToCollection');
  const libraryClick = section(app, "$('#libraryList').addEventListener('click'", "$('#bulkExport').onclick=");
  const buildOptions = new Function('docs','collections','colHue','esc','nextCollectionName', `${optionsSource};return collectionMoveOptions;`)(
    [{id:'d1',collectionId:null}], [{id:'c1',name:'Research'}], () => 210, String, () => 'New collection 1'
  );
  const options = buildOptions(['d1']);
  assert.match(options.html, /data-set-col="c1"/);
  assert.match(options.html, /New collection/);
  assert.match(options.html, /Create & move/);
  assert.match(options.html, /value="New collection 1"/);
  assert.match(submenuSource, /positionMoveToPopover\(pop,trigger\)/);
  assert.match(submenuSource, /pop\.onpointerenter/);
  assert.match(submenuSource, /pop\.onfocusout/);
  assert.match(submenuSource, /e\.key==='Escape'\|\|e\.key==='ArrowLeft'/);
  assert.match(bulk, /openDirectCollectionPicker\(\[\.\.\.selected\]/);
  assert.doesNotMatch(app, /function openMoveToMenu\(/);
  assert.match(sidebarMenu, /openMoveToSubmenu\(moveButton,\[id\]\)/);
  assert.match(sidebarMenu, /addEventListener\('pointerenter',showMoveChoices\)/);
  assert.match(sidebarMenu, /addEventListener\('focus',showMoveChoices\)/);
  assert.match(directPicker, /collectionMoveOptions\(ids\)/);
  assert.match(directPicker, /data-set-col/);
  assert.match(choose, /openDirectCollectionPicker\(\[id\]/);
  assert.match(libraryClick, /chooseCollection\(mv,e\.target\.closest\('\[data-move\]'\)\)/);
  assert.doesNotMatch(directPicker, /openMoveToSubmenu/);
  assert.match(indexHtml, /id="moveToPopover" role="group" aria-label="Move document to collection" aria-hidden="true"/);
});

test('Move to files an unfiled single document through the same persisted path and supports undo', async () => {
  const moveSource = section(app, 'async function moveDocumentsToCollection(ids,collectionId){', '\nfunction collectionMoveOptions');
  const submenu = section(app, 'function openMoveToSubmenu(trigger,ids){', '\nfunction quickCreateCollection');
  const doc = { id: 'd1', title: 'Note', content: 'Keep this body', collectionId: null };
  const actions = [];
  const move = new Function('docs','collections','currentId','sharedView','flushPendingSave','persist','closePopover','toastAction','activeView','renderLibrary', `${moveSource};return moveDocumentsToCollection;`)(
    [doc], [{ id: 'c1', name: 'Research' }], null, false, async () => true,
    async d => { actions.push({ type: 'persist', id: d.id, collectionId: d.collectionId }); return true; },
    () => actions.push({ type: 'close' }),
    (message, label, undo) => actions.push({ type: 'toast', message, label, undo }),
    'documents', () => actions.push({ type: 'render' })
  );
  assert.match(submenu, /moveDocumentsToCollection\(ids,destination\.dataset\.setCol\|\|null\)/);
  assert.doesNotMatch(app, /data-doc-file|data-file-col|File under…/);
  assert.equal(await move(['d1'], 'c1'), true);
  assert.equal(doc.collectionId, 'c1');
  assert.deepEqual(actions.find(action => action.type === 'persist'), { type: 'persist', id: 'd1', collectionId: 'c1' });
  await actions.find(action => action.type === 'toast').undo();
  assert.equal(doc.collectionId, null);
  assert.equal(actions.filter(action => action.type === 'persist').length, 2);
});

test('Quick create suggests the next unused collection number and allows custom naming before creation', () => {
  const source=section(app,'function nextCollectionName(){','\nfunction renderRecent');
  const next=new Function('collections',`${source};return nextCollectionName;`);
  assert.equal(next([])(),'New collection 1');
  assert.equal(next([{name:'New collection 1'},{name:'New collection 2'}])(),'New collection 3');
  assert.match(app,/input\.value\.trim\(\)\|\|suggested/);
  assert.match(app,/id="quickColInput"/);
});

test('Quick create atomically creates a collection and files one or many documents without altering their content', async () => {
  const source = section(app, 'async function createCollectionAndFile(ids,name){', '\nfunction nextCollectionName');
  const docs=[{id:'a',title:'One',content:'alpha',collectionId:null},{id:'b',title:'Two',content:'beta',collectionId:null}],writes={documents:[],collections:[]},messages=[];
  const request=async(_stores,_mode,fn)=>fn({documents:{put:value=>writes.documents.push(value)},collections:{delete(){}}});
  const guardedCreateCollection=async(collection,entries)=>{writes.collections.push(collection);entries.forEach(entry=>writes.documents.push(entry.snapshot));return true};
  const create=new Function('STORE','CSTORE','docs','selected','currentId','sharedView','flushPendingSave','uid','request','guardedCreateCollection','nextUpdated','toast','storageErrorMessage','closePopover','loadAll','activeView','renderLibrary','toastAction',`${source};return createCollectionAndFile;`)('documents','collections',docs,new Set(['a','b']),null,false,async()=>true,()=> 'collection-1',request,guardedCreateCollection,()=>99,()=>{},e=>e.message,()=>{},async()=>{},'documents',()=>{},(message,action,undo)=>messages.push({message,action,undo}));
  const created=await create(['a','b'],'Group');
  assert.equal(created.name,'Group');
  assert.equal(writes.collections.length,1);
  assert.deepEqual(writes.documents.map(d=>[d.id,d.collectionId,d.content]),[['a','collection-1','alpha'],['b','collection-1','beta']]);
  assert.match(messages[0].message,/2 documents/);
  assert.equal(typeof messages[0].undo,'function');
});

test('editor title and actions stay aligned without wrapping unpredictably', () => {
  const design=fs.readFileSync(path.join(root,'revamp.css'),'utf8');
  assert.match(design,/\s*\.editor-heading>div:first-child\{flex:1 1 auto;min-width:0;\}/);
  assert.match(design,/\s*\.heading-actions\{flex:0 0 auto;flex-wrap:nowrap;white-space:nowrap;\}/);
  assert.match(design,/@media\(max-width:1100px\)\{\s*\.heading-actions\{width:100%;max-width:100%;flex:0 1 auto/);
  assert.match(design,/@media\(max-width:700px\)\{\s*\.heading-actions\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(design,/\s*\.heading-actions>\.button:nth-child\(4\)\{grid-column:1 \/ 3;\}/);
  assert.match(design,/\s*\.heading-actions>\.doc-menu-btn\{grid-column:3;grid-row:2/);
});

test('collection sidebar delete icon is singular and preserves the selection-based document delete path', () => {
  const sidebar = section(app, 'function renderSidebar(revealDocumentId=null){', '\nfunction toggleSidebarCollection');
  const libraryRows = section(app, 'function filterLibrary(){', '\nfunction format');
  const collectionsMarkup = section(app, "$('#libraryList').innerHTML=visible.map(c=>", '\n    updateSelectionStatus();');
  assert.equal((sidebar.match(/data-col-delete=/g)||[]).length,1);
  assert.doesNotMatch(sidebar, /data-delete-doc|data-doc-delete/);
  assert.doesNotMatch(libraryRows, /data-delete=/);
  assert.doesNotMatch(collectionsMarkup, /data-delete-col=/);
  assert.doesNotMatch(indexHtml, /id="clearAllDocs"|id="clearAllCollections"/);
  assert.match(app, /\$\('#bulkDelete'\)\.onclick=\(\)=>activeView==='collections'\?/);
  assert.match(app, /function showDeleteCollectionsConfirmation\(ids\)/);
});

test('CSV cells neutralize formula-leading values and quote safely', () => {
  const source = section(app, 'function csvSafeCell(value){', '\nfunction markdownTableRows');
  const csvSafeCell = new Function(`${source}\nreturn csvSafeCell;`)();
  assert.equal(csvSafeCell('=1+1'), '"\'=1+1"');
  assert.equal(csvSafeCell('  @SUM(A1:A2)'), '"\'  @SUM(A1:A2)"');
  assert.equal(csvSafeCell('normal "text"'), '"normal ""text"""');
  const exporter = section(app, 'exportDoc=async function(type', '\nfunction download');
  assert.match(exporter, /row\.map\(csvSafeCell\)/);
});

test('share links use persisted short snapshots and retain read-only preview compatibility', async () => {
  const codecSource=section(app,'const MAX_PORTABLE_SHARE_BYTES=','\nasync function shareDocument');
  const shareFlow=section(app,'async function shareDocument(){','\nfunction copyShareLink');
  const openFlow=section(app,'async function openSharedPreview(source,mode=\'local\'){','\n$(\'#shareBtn\').onclick=shareDocument;');
  const initFlow=section(app,'async function init(){','\ninit();');
  const codec=new Function(`${codecSource};return {encodePortableShare,decodePortableShare,MAX_PORTABLE_SHARE_BYTES};`)();
  const doc={title:'Résumé 🌿',content:'# Cross-device preview\\n\\nShared from another browser.'};
  const token=await codec.encodePortableShare(doc);
  assert.match(token,/^u\./);
  assert.ok(token.length<60000);
  assert.deepEqual(await codec.decodePortableShare(token),doc);
  await assert.rejects(codec.encodePortableShare({title:'Large',content:'x'.repeat(codec.MAX_PORTABLE_SHARE_BYTES+1)}),/size limit/);
  assert.match(shareFlow,/fetchWithTimeout\('\/api\/share'/);
  assert.match(shareFlow,/JSON\.stringify\(\{title:d\.title,content:d\.content\}\)/);
  assert.match(shareFlow,/new URL\('\/s\/'\+result\.id,location\.origin\)/);
  assert.match(shareFlow,/expires after one year/);
  assert.match(fs.readFileSync(path.join(root,'api/share.js'),'utf8'),/randomBytes\(16\)\.toString\('base64url'\)/);
  assert.match(fs.readFileSync(path.join(root,'api/share.js'),'utf8'),/ttlDays: 365/);
  assert.doesNotMatch(shareFlow,/encodePortableShare\(d\)/);
  assert.match(shareFlow,/text:'Open this read-only document snapshot in MarkDesk:/);
  assert.match(openFlow,/decodePortableShare\(source\)/);
  assert.match(openFlow,/fetchWithTimeout\('\/api\/share\?id='/);
  assert.match(openFlow,/currentId=sharedDoc\.id\|\|null/);
  assert.match(initFlow,/shortId\)await openSharedPreview\(shortId\[1\],'remote'\)/);
  assert.ok(initFlow.includes('[A-Za-z0-9_-]{22}'),'short URL ids must be recognized on direct loads');
  assert.match(app,/addEventListener\('hashchange'/,'hash-only links must open in an already-loaded tab');
  assert.match(app,/handleHashNavigation\(\)/);
  const routeSource=section(app,'async function handleHashNavigation(){','\nwindow.addEventListener');
  const routeHandler=new Function('location','currentId','sharedView','flushPendingSave','openSharedPreview','exitSharedView',`${routeSource};return handleHashNavigation;`);
  const routed=[];
  await routeHandler({hash:'#share=u.abc'},null,false,async()=>true,async(token,mode)=>routed.push({token,mode}),()=>{})();
  assert.deepEqual(routed,[{token:'u.abc',mode:'portable'}],'hash links should open in the already-loaded app');
  assert.match(initFlow,/location\.hash\.startsWith\('#share='\)/);
  assert.match(initFlow,/location\.hash\.startsWith\('#doc='\)/,'older same-browser links stay supported');
  assert.match(indexHtml,/id="shareCopy"/);
  assert.match(indexHtml,/Read-only preview/);
  assert.match(indexHtml,/anyone with the link can read it/);
  assert.match(indexHtml,/src="app\.js\?v=editor-loop-v1"/);
  assert.match(app,/\$\('#shareCopy'\)\.onclick=async/);
});

test('PDF export bounds page count and releases completed canvases', () => {
  assert.match(pdf, /pages\.length >= 30/);
  assert.match(pdf, /function finishPage\(\)/);
  assert.match(pdf, /canvas\.width = 0; canvas\.height = 0/);
  assert.match(pdf, /const images = pages/);
});

test('PDF export releases each canvas before allocating the next and returns valid PDF bytes', async () => {
  let activeCanvases = 0, peakCanvases = 0;
  const context = { measureText(text) { return { width:String(text).length*8 }; }, fillRect(){}, fillText(){} };
  const documentMock = {
    fonts:{ready:Promise.resolve()},
    createElement(name) {
      assert.equal(name,'canvas');activeCanvases++;peakCanvases=Math.max(peakCanvases,activeCanvases);
      let width=0,height=0,released=false;
      return {
        set width(value){width=value},get width(){return width},
        set height(value){height=value;if(width===0&&height===0&&!released){released=true;activeCanvases--}},get height(){return height},
        getContext(){return context},toDataURL(){return 'data:image/jpeg;base64,'+Buffer.from('jpeg-page').toString('base64')}
      };
    }
  };
  const windowMock={};
  new Function('window','document','atob','Uint8Array','Blob',pdf)(windowMock,documentMock,atob,Uint8Array,Blob);
  const result=await windowMock.createMarkDeskPdf({title:'Test',content:'# Page\n\nParagraph'});
  assert.ok(result instanceof Blob);
  assert.equal(result.type,'application/pdf');
  assert.ok(Buffer.from(await result.arrayBuffer()).subarray(0,8).toString().startsWith('%PDF-1.4'));
  assert.equal(peakCanvases,1,'only one high-resolution page canvas should be live at a time');
  assert.equal(activeCanvases,0,'the final page canvas should be released after encoding');
  await assert.rejects(windowMock.createMarkDeskPdf({title:'Long',content:'paragraph\n'.repeat(20000)}),/limited to 30 pages/);
  assert.equal(activeCanvases,0,'a page-limit error must also release the active canvas');
});

test('HTML metadata does not hard-code localhost and resolves the live origin', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /http:\/\/127\.0\.0\.1:4173/);
  assert.match(html, /new URL\('\.\/', location\.href\)/);
  assert.match(html, /<base href="\/">/,'short-link routes should resolve app assets from the site root');
  assert.match(html, /Turn rough material<br><em>into ready-to-use Markdown/);
  assert.match(html, /Creating a share link uploads a read-only snapshot/);
  assert.match(html, /anyone with the link/);
  assert.doesNotMatch(html, /documents never leave your device|No cloud/);
  assert.match(html, /og:image/);
});

test('Vercel builds the static site, exposes the share API, and rewrites short links', async () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  assert.equal(config.buildCommand, 'npm run build');
  assert.equal(config.outputDirectory, 'dist');
  assert.deepEqual(config.rewrites, [{ source: '/s/:id', destination: '/index.html' }]);
  assert.ok(fs.existsSync(path.join(root, 'api/share.js')));

  const result = spawn(process.execPath, ['build.mjs'], { cwd: root, stdio: 'ignore' });
  const [code] = await once(result, 'exit');
  assert.equal(code, 0);
  for (const file of ['index.html', 'styles.css', 'revamp.css', 'app.js', 'pdf-export.js', 'site.webmanifest', 'assets/favicon.svg']) {
    assert.ok(fs.existsSync(path.join(root, 'dist', file)), `missing build output: ${file}`);
  }
  for (const file of ['server.mjs', 'README.md', 'package.json', 'test/run-tests.cjs']) {
    assert.ok(!fs.existsSync(path.join(root, 'dist', file)), `unexpected published file: ${file}`);
  }
});

test('static server allows app files but hides repository helpers and rejects bad requests', async t => {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));

  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => child.kill('SIGTERM'));
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('server startup timed out')), 5000);
    child.stdout.on('data', chunk => { if (chunk.toString().includes('MarkDesk is running')) { clearTimeout(timeout); resolve(); } });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`server exited early (${code})`)); });
  });

  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await fetch(`${base}/assets/favicon.svg`)).status, 200);
  assert.equal((await fetch(`${base}/assets/markdown-pet.png`)).status, 404);
  const companionVideo = await fetch(`${base}/assets/markdesk-companion-seated-noscarf-loop-transparent.webm`);
  assert.equal(companionVideo.status, 200);
  assert.match(companionVideo.headers.get('content-type'), /^video\/webm/);
  assert.equal((await fetch(`${base}/revamp.css`)).status, 200);
  assert.equal((await fetch(`${base}/ambient.js`)).status, 404);
  assert.equal((await fetch(`${base}/vendor/three.module.js`)).status, 404);
  assert.equal((await fetch(`${base}/vendor/three.core.js`)).status, 404);
  assert.equal((await fetch(`${base}/assets/Fraunces-Variable.woff2`)).status, 200);
  assert.equal((await fetch(`${base}/s/AAAAAAAAAAAAAAAAAAAAAA`)).status, 200);
  assert.equal((await fetch(`${base}/api/share?id=invalid`)).status, 400);
  assert.equal((await fetch(`${base}/package.json`)).status, 404);
  assert.equal((await fetch(`${base}/test/run-tests.cjs`)).status, 404);
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
});
