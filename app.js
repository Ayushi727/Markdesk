/* MarkDesk: local-first Markdown workbench. */
(()=>{'use strict';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const DB='markdesk', VERSION=3, STORE='documents', CSTORE='collections'; /* Database name for MarkDesk */
let workspaceFlow=null;
let db,currentId=null,docs=[],collections=[],timer,transactionQueue=Promise.resolve(),editRevision=0,creatingDocument=false,clearingData=false,expandedCollections=new Set(),undoStack=[],redoStack=[],savedState='',selected=new Set(),selectedCollections=new Set(),activeView='workspace',mergeSelection=new Set(),importMode='combine',sharedView=false,sharedDoc=null,navigationStack=[],restoringNavigation=false,activeURLImportController=null,conflictedDocuments=new Map();
const welcome=$('#welcome'),editorView=$('#editorView'),libraryView=$('#libraryView'),settingsView=$('#settingsView'),editor=$('#editor'),toastEl=$('#toast');
function uid(){return crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2)}
function openDB(){return new Promise((resolve,reject)=>{if(!('indexedDB'in window)){reject(new Error('This browser does not support local IndexedDB storage.'));return}const req=indexedDB.open(DB,VERSION);let settled=false;const fail=error=>{if(settled)return;settled=true;reject(error||new Error('Could not open local storage.'))};req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains(STORE)){const s=d.createObjectStore(STORE,{keyPath:'id'});s.createIndex('updated','updated')}if(!d.objectStoreNames.contains(CSTORE))d.createObjectStore(CSTORE,{keyPath:'id'})};req.onblocked=()=>fail(new Error('Another MarkDesk tab is blocking the local database upgrade. Close other MarkDesk tabs and reload.'));req.onerror=()=>fail(req.error);req.onsuccess=()=>{const opened=req.result;if(settled){opened.close();return}settled=true;db=opened;db.onversionchange=()=>{db.close();db=null;toast('MarkDesk storage changed in another tab. Reload this page to continue.')};resolve(db)}})}
function request(stores,mode,fn){const operation=transactionQueue.catch(()=>{}).then(()=>new Promise((resolve,reject)=>{let tx,result,settled=false;const fail=error=>{if(settled)return;settled=true;const cause=error||new Error('The local storage transaction failed.');reject(cause);console.error('MarkDesk IndexedDB transaction failed',cause);toast(storageErrorMessage(cause,mode==='readonly'?'read the library':'update the library'))};try{if(!db)throw new Error('Local storage is not available. Reload the page and try again.');const names=Array.isArray(stores)?stores:[stores];tx=db.transaction(names,mode);tx.oncomplete=()=>{if(settled)return;settled=true;const valueOf=x=>x&&typeof x==='object'&&'result'in x?x.result:x;resolve(Array.isArray(result)?result.map(valueOf):valueOf(result))};tx.onerror=()=>fail(tx.error);tx.onabort=()=>fail(tx.error||new Error('The local storage transaction was aborted.'));const handles=Array.isArray(stores)?Object.fromEntries(names.map(name=>[name,tx.objectStore(name)])):tx.objectStore(stores);try{result=fn(handles)}catch(error){try{tx.abort()}catch{}fail(error)}}catch(error){fail(error)}}));transactionQueue=operation.catch(()=>{});return operation}
function guardedPutDocuments(entries){
  const operation=transactionQueue.catch(()=>{}).then(()=>new Promise((resolve,reject)=>{
    let tx,conflictId=null,settled=false;
    const finish=(error)=>{if(settled)return;settled=true;if(error)reject(error);else resolve(true)};
    try{
      if(!db)throw new Error('Local storage is not available. Reload the page and try again.');
      tx=db.transaction(STORE,'readwrite');const store=tx.objectStore(STORE);
      tx.oncomplete=()=>finish();
      tx.onabort=()=>{const error=conflictId?Object.assign(new Error('This document was changed or removed in another tab.'),{name:'DocumentConflictError',documentId:conflictId}):tx.error||new Error('The local storage transaction was aborted.');finish(error)};
      tx.onerror=()=>{};
      for(const entry of entries){
        const get=store.get(entry.id);
        get.onerror=()=>{try{tx.abort()}catch{}};
        get.onsuccess=()=>{
          if(!get.result||get.result.updated!==entry.expectedUpdated){conflictId=entry.id;try{tx.abort()}catch{};return}
          store.put(entry.snapshot);
        };
      }
    }catch(error){finish(error)}
  }));
  transactionQueue=operation.catch(()=>{});
  return operation;
}
function guardedCreateCollection(collection,entries){
  const operation=transactionQueue.catch(()=>{}).then(()=>new Promise((resolve,reject)=>{
    let tx,conflictId=null,settled=false;const finish=error=>{if(settled)return;settled=true;if(error)reject(error);else resolve(true)};
    try{
      if(!db)throw new Error('Local storage is not available. Reload the page and try again.');
      tx=db.transaction([STORE,CSTORE],'readwrite');const documents=tx.objectStore(STORE);tx.objectStore(CSTORE).add(collection);
      tx.oncomplete=()=>finish();
      tx.onabort=()=>finish(conflictId?Object.assign(new Error('A selected document changed in another tab.'),{name:'DocumentConflictError',documentId:conflictId}):tx.error||new Error('The local storage transaction was aborted.'));
      tx.onerror=()=>{};
      for(const entry of entries){const get=documents.get(entry.id);get.onerror=()=>{try{tx.abort()}catch{}};get.onsuccess=()=>{if(!get.result||get.result.updated!==entry.expectedUpdated){conflictId=entry.id;try{tx.abort()}catch{};return}documents.put(entry.snapshot)}}
    }catch(error){finish(error)}
  }));
  transactionQueue=operation.catch(()=>{});return operation;
}
function nextUpdated(previous){return Math.max(Date.now(),(Number(previous)||0)+1)}
function reportDocumentConflict(doc){
  if(!doc?.id||conflictedDocuments.has(doc.id))return;
  if(currentId!==doc.id||sharedView){toast('This document changed in another tab. Reload the library before editing it again.');return}
  const local={title:$('#docTitle').value.trim()||doc.title||'Untitled document',content:editor.value};
  conflictedDocuments.set(doc.id,local);$('#conflictBanner').classList.remove('hidden');
  clearTimeout(timer);timer=null;$('#dirtyDot').classList.add('on');$('#saveState').textContent='Conflict';
  toastAction('Another tab changed this document. Your unsaved edits are still here.','Save a copy',()=>saveConflictCopy(doc.id));
}
async function saveConflictCopy(id){
  const draft=conflictedDocuments.get(id);if(!draft)return;
  const copy=newDoc(`${draft.title.slice(0,460)} (conflict copy)`,draft.content);
  try{await request(STORE,'readwrite',store=>store.add(copy))}catch(error){toast(storageErrorMessage(error,'save a conflict copy'));return}
  conflictedDocuments.delete(id);$('#conflictBanner').classList.add('hidden');clearTimeout(timer);timer=null;currentId=null;
  try{await loadAll()}catch(error){docs=[copy,...docs.filter(doc=>doc.id!==copy.id)];renderSidebar();renderRecent();console.error('Conflict copy saved but the library refresh failed',error)}
  await openDoc(copy.id);toast('Your unsaved edits were saved as a separate copy. The other tab’s version was left unchanged.');
}
async function loadAll(){const loaded=await request([STORE,CSTORE],'readonly',stores=>[stores[STORE].getAll(),stores[CSTORE].getAll()]);docs=loaded[0]||[];collections=loaded[1]||[];for(const id of selected)if(!docs.some(d=>d.id===id))selected.delete(id);for(const id of selectedCollections)if(!collections.some(c=>c.id===id))selectedCollections.delete(id);docs.sort((a,b)=>b.updated-a.updated);renderSidebar();if(currentId&&!docs.some(d=>d.id===currentId))currentId=null;renderRecent()}
function toast(s){toastEl.classList.remove('has-action');toastEl.textContent=s;toastEl.classList.add('show');clearTimeout(toast._t);toast._t=setTimeout(()=>toastEl.classList.remove('show'),2400)}
function toastAction(msg,label,fn){clearTimeout(toast._t);const text=document.createElement('span');text.textContent=msg;text.style.minWidth='0';text.style.overflowWrap='anywhere';const b=document.createElement('button');b.type='button';b.className='toast-undo';b.textContent=label;b.onclick=()=>{toastEl.classList.remove('show','has-action');fn()};toastEl.replaceChildren(text,b);toastEl.classList.add('show','has-action');toast._t=setTimeout(()=>toastEl.classList.remove('show','has-action'),6500)}
function colHue(c){let h=7;const s=(c&&c.id)||'';for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))%360;return h}
function relTime(ts){const s=(Date.now()-ts)/1e3;if(s<60)return'just now';const m=s/60;if(m<60)return Math.floor(m)+' min ago';const hr=m/60;if(hr<24)return Math.floor(hr)+' hr ago';const d=hr/24;if(d<7)return Math.floor(d)+' day ago';return new Date(ts).toLocaleDateString()}
function documentSnapshot(d){const snapshot={...d};if(currentId===d.id&&!sharedView){snapshot.content=editor.value;snapshot.title=$('#docTitle').value.trim()||snapshot.title||'Untitled document'}snapshot.updated=Date.now();return snapshot}
function putDocs(ids){const unique=[...new Set(ids)],current=unique.includes(currentId)&&!sharedView?docs.find(x=>x.id===currentId):null,revision=editRevision;if(current){clearTimeout(timer);timer=null}const entries=unique.map(id=>docs.find(x=>x.id===id)).filter(Boolean).map(doc=>{const expectedUpdated=doc.updated,snapshot=documentSnapshot(doc);snapshot.updated=nextUpdated(expectedUpdated);return{doc,id:doc.id,expectedUpdated,snapshot}});return guardedPutDocuments(entries).then(()=>{entries.forEach(entry=>Object.assign(entry.doc,entry.snapshot));if(current&&currentId===current.id&&revision===editRevision&&current.content===editor.value){$('#dirtyDot').classList.remove('on');$('#saveState').innerHTML='<i></i>'}return true}).catch(error=>{if(error?.name==='DocumentConflictError'){reportDocumentConflict(current||docs.find(doc=>doc.id===error.documentId));return false}toast(storageErrorMessage(error,'save'));if(currentId&&unique.includes(currentId))$('#saveState').textContent='Save failed';return false})}
function esc(s=''){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function slug(s){return s.toLowerCase().trim().replace(/[^\p{L}\p{N} -]/gu,'').replace(/\s+/g,'-')||'section'}
function safeURL(value){const u=String(value??'').trim();if(!u||/[\u0000-\u0020\u007f\\]/.test(u))return false;return /^(https?:|mailto:|tel:|\/|#)/i.test(u)||! /^[a-z][a-z0-9+.-]*:/i.test(u)}
function utf8ByteLength(value,limit=Infinity){let bytes=0;for(let i=0;i<value.length;i++){const code=value.charCodeAt(i);bytes+=code<=0x7f?1:code<=0x7ff?2:code>=0xd800&&code<=0xdbff&&i+1<value.length&&value.charCodeAt(i+1)>=0xdc00&&value.charCodeAt(i+1)<=0xdfff?(i++,4):3;if(bytes>limit)return limit+1}return bytes}
function inline(s){let t=esc(s);t=t.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|[^\s)]+)(?:\s+"([^"]*)")?\)/g,(_,a,u)=>safeURL(u)?`<a class="image-reference" href="${esc(u)}" target="_blank" rel="noopener noreferrer">▧ ${a||'Open referenced image'}</a>`:(a||'Image'));t=t.replace(/\[([^\]]+)\]\(([^\s)]+)(?:\s+"([^"]*)")?\)/g,(_,a,u,title)=>safeURL(u)?`<a href="${esc(u)}"${title?` title="${esc(title)}"`:''} target="_blank" rel="noopener noreferrer">${a}</a>`:a);t=t.replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*(.+?)\*\*|__(.+?)__/g,'<strong>$1$2</strong>').replace(/\*(.+?)\*|_(.+?)_/g,'<em>$1$2</em>').replace(/~~(.+?)~~/g,'<del>$1</del>');return t}
function renderMD(src,headingIds=new Set()){const lines=src.replace(/\r\n?/g,'\n').split('\n'),out=[];let i=0;while(i<lines.length){let l=lines[i];if(!l.trim()){i++;continue}if(/^\s*(```|~~~)/.test(l)){const m=l.match(/^\s*(```|~~~)\s*([^\s]*)/),mark=m[1],lang=m[2];i++;let code=[];while(i<lines.length&&!new RegExp('^\\s*'+mark).test(lines[i]))code.push(lines[i++]);if(i<lines.length)i++;out.push(`<pre><code${lang?` class="language-${esc(lang)}"`:''}>${esc(code.join('\n'))}</code></pre>`);continue}if(/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(l)){out.push('<hr>');i++;continue}const hm=l.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);if(hm){let n=hm[1].length,t=hm[2],base=slug(t.replace(/[`*_]/g,'')),id=base,suffix=2;while(headingIds.has(id))id=base+'-'+suffix++;headingIds.add(id);out.push(`<h${n} id="${id}">${inline(t)}</h${n}>`);i++;continue}if(i+1<lines.length&&/^\s*\|?\s*:?-{3,}/.test(lines[i+1])){const cells=x=>x.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim());const heads=cells(l);i+=2;let rows=[];while(i<lines.length&&lines[i].includes('|'))rows.push(cells(lines[i++]));out.push(`<table><thead><tr>${heads.map(c=>`<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${heads.map((_,j)=>`<td>${inline(r[j]||'')}</td>`).join('')}</tr>`).join('')}</tbody></table>`);continue}if(/^\s*>/.test(l)){let q=[];while(i<lines.length&&/^\s*>/.test(lines[i]))q.push(lines[i++].replace(/^\s*>\s?/,''));out.push(`<blockquote>${renderMD(q.join('\n'),headingIds)}</blockquote>`);continue}if(/^\s*(?:[-+*]|\d+[.)])\s+/.test(l)){const first=!!l.match(/^\s*\d+[.)]/),tag=first?'ol':'ul',items=[];let base=(l.match(/^\s*/)||[''])[0].length;while(i<lines.length){let m=lines[i].match(/^(\s*)([-+*]|\d+[.)])\s+(.*)$/);if(!m||m[1].length<base)break;if(m[1].length>base&&items.length){items[items.length-1]+= '\n'+lines[i++];continue}items.push(m[3]);i++}out.push(`<${tag}>${items.map(x=>{const task=x.match(/^\[([ xX])\]\s*(.*)$/);return `<li>${task?`<input type="checkbox" disabled ${task[1].toLowerCase()==='x'?'checked':''}> `:''}${inline(task?task[2]:x)}</li>`}).join('')}</${tag}>`);continue}if(/^\s*</.test(l)&&/<\/?(?:div|p|h[1-6]|ul|ol|li|table|blockquote|pre|br)\b/i.test(l)){let html=[];while(i<lines.length&&lines[i].trim())html.push(lines[i++]);out.push(sanitizeHTML(html.join('\n')));continue}let p=[l.trim()];i++;while(i<lines.length&&lines[i].trim()&&!/^\s*(#{1,6}\s|>|```|~~~|[-+*]\s|\d+[.)]\s|\|)/.test(lines[i]))p.push(lines[i++].trim());out.push(`<p>${inline(p.join(' '))}</p>`)}return out.join('\n')}
function sanitizeHTML(s){const d=new DOMParser().parseFromString(s,'text/html');d.querySelectorAll('script,style,link,meta,base,iframe,frame,frameset,portal,fencedframe,object,embed,form,button,input,select,textarea,option,fieldset,details,summary,dialog,template,slot,audio,video,source,track,svg,math').forEach(x=>x.remove());d.querySelectorAll('*').forEach(el=>[...el.attributes].forEach(a=>{if(/^on/i.test(a.name)||a.name==='style'||['src','srcset','poster'].includes(a.name.toLowerCase())||(a.name.toLowerCase()==='href'&&!safeURL(a.value)))el.removeAttribute(a.name)}));d.querySelectorAll('a').forEach(anchor=>{anchor.removeAttribute('target');anchor.removeAttribute('ping');anchor.removeAttribute('download');anchor.removeAttribute('rel')});d.querySelectorAll('img').forEach(img=>{const a=d.createElement('span');a.textContent='▧ '+(img.alt||'Image');img.replaceWith(a)});return d.body.innerHTML}
function htmlToMD(html){const d=new DOMParser().parseFromString(html,'text/html');d.querySelectorAll('script,style,iframe,svg,nav,footer,header').forEach(e=>e.remove());function node(n){if(n.nodeType===3)return n.nodeValue.replace(/\s+/g,' ');if(n.nodeType!==1)return '';let tag=n.tagName.toLowerCase(),c=[...n.childNodes].map(node).join('');switch(tag){case'h1':case'h2':case'h3':case'h4':case'h5':case'h6':return '\n'+ '#'.repeat(+tag[1])+' '+c.trim()+'\n\n';case'p':case'div':case'article':case'section':return c.trim()+'\n\n';case'br':return '\n';case'strong':case'b':return '**'+c+'**';case'em':case'i':return '*'+c+'*';case'del':case's':return '~~'+c+'~~';case'a':return '['+c.trim()+']('+(n.getAttribute('href')||'')+')';case'code':return n.parentElement?.tagName.toLowerCase()==='pre'?c:'`'+c+'`';case'pre':return '\n```'+(n.querySelector('code')?.className.match(/language-([\w+-]+)/)?.[1]||'')+'\n'+n.textContent.trim()+'\n```\n\n';case'blockquote':return c.trim().split('\n').map(x=>'> '+x).join('\n')+'\n\n';case'ul':case'ol':return [...n.children].map((li,i)=>(tag==='ol'?(i+1)+'. ':'- ')+node(li).trim().replace(/\n/g,'\n  ')).join('\n')+'\n\n';case'li':return c;case'table':{const rows=[...n.querySelectorAll('tr')].map(r=>[...r.querySelectorAll('th,td')].map(x=>x.textContent.trim().replace(/\|/g,'\\|')));if(!rows.length)return '';return '\n| '+rows[0].join(' | ')+' |\n| '+rows[0].map(()=> '---').join(' | ')+' |\n'+rows.slice(1).map(r=>'| '+r.join(' | ')+' |').join('\n')+'\n\n'}case'hr':return '\n---\n\n';case'img':return '!['+(n.getAttribute('alt')||'')+']('+(n.getAttribute('src')||'')+')';default:return c}}return node(d.body).replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim()}
function normalize(md,clean=false){let s=md.replace(/\r\n?/g,'\n').replace(/[\u00a0\u2007\u202f]/g,' ').replace(/[ \t]+$/gm,m=>m.length>=2?'  ':'').replace(/^(#{1,6})([^ #\n])/gm,'$1 $2').replace(/^(#{1,6})[ \t]+(.+?)[ \t]*#+[ \t]*$/gm,'$1 $2').replace(/^([ \t]*)(?:\*|\+)([ \t]+)/gm,'$1-$2').replace(/^([ \t]*)(\d+)[)]([ \t]+)/gm,'$1$2.$3').replace(/^([ \t]*(?:[-*+] |\d+\. ).*)\n{2,}(?=[ \t]*(?:[-*+] |\d+\. ))/gm,'$1\n');s=s.replace(/\n{3,}/g,'\n\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g,'');if(!clean)return s+'\n';return s+'\n'}
function detectAndConvert(text,html){if(html&&/<(h[1-6]|p|ul|ol|table|blockquote|pre|strong|a)\b/i.test(html)){const r=htmlToMD(html);if(r.trim())return r}if(/^\s*<[a-z][\s\S]*>/i.test(text))return htmlToMD(text);const lines=text.trim().split(/\r?\n/);if(lines.length>1){const delimiter=lines.some(x=>x.includes('\t'))?'\t':',';let rows;try{rows=csvParse(text,delimiter)}catch{return text}if(rows.length>1&&rows[0].length>1&&rows.every(r=>r.length===rows[0].length)&&rows[0].every(c=>c.trim()))return csvToMD(text,delimiter)}return text}
function csvParse(text,delimiter=','){
  if(typeof text!=='string'||text.length>20*1024*1024)throw new RangeError('CSV is larger than the safe conversion limit.');
  const rows=[];let row=[],cell='',quoted=false,totalCells=0;
  const finishRow=()=>{row.push(cell);if(row.length>1000)throw new RangeError('CSV rows may contain at most 1,000 columns.');if(row.some(value=>value!=='')){totalCells+=row.length;if(rows.length>=100000||totalCells>250000)throw new RangeError('CSV is too large to convert safely (limit: 100,000 rows or 250,000 cells).');rows.push(row)}row=[];cell=''};
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'&&quoted&&text[i+1]==='"'){cell+='"';i++}else if(c==='"')quoted=!quoted;else if(c===delimiter&&!quoted){row.push(cell);if(row.length>=1000)throw new RangeError('CSV rows may contain at most 1,000 columns.');cell=''}else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;finishRow()}else cell+=c}
  row.push(cell);if(row.length>1000)throw new RangeError('CSV rows may contain at most 1,000 columns.');if(row.some(value=>value!=='')){totalCells+=row.length;if(rows.length>=100000||totalCells>250000)throw new RangeError('CSV is too large to convert safely (limit: 100,000 rows or 250,000 cells).');rows.push(row)}return rows
}
function csvToMD(txt,delimiter=','){const rows=csvParse(txt,delimiter);if(!rows.length)return '';let n=0;for(const row of rows)n=Math.max(n,row.length);const fmt=r=>'| '+Array.from({length:n},(_,i)=>(r[i]||'').replace(/\|/g,'\\|').replace(/\n/g,' ')).join(' | ')+' |';return [fmt(rows[0]),fmt(Array(n).fill('---')),...rows.slice(1).map(fmt)].join('\n')+'\n'}
function jsonToMarkdown(value){if(value&&typeof value==='object'&&!Array.isArray(value)){if(typeof value.content==='string')return value.content;if(typeof value.markdown==='string')return value.markdown;const blocks=[];for(const [key,v]of Object.entries(value)){blocks.push('## '+key);if(Array.isArray(v))blocks.push(v.map(x=>'- '+(typeof x==='object'?JSON.stringify(x):String(x))).join('\n'));else if(v&&typeof v==='object')blocks.push('```json\n'+JSON.stringify(v,null,2)+'\n```');else blocks.push(String(v??''))}return blocks.join('\n\n')}if(Array.isArray(value))return value.map((x,i)=>'- '+(typeof x==='object'?JSON.stringify(x):String(x))).join('\n');return '```json\n'+JSON.stringify(value,null,2)+'\n```'}
const zipBuffers=new WeakMap();
async function zipEntry(file,entryName){if(file.size>20*1024*1024)throw Error('This Office file is larger than the 20 MB import limit.');let pending=zipBuffers.get(file);if(!pending){pending=file.arrayBuffer();zipBuffers.set(file,pending)}const buffer=await pending,view=new DataView(buffer),bytes=new Uint8Array(buffer),decoder=new TextDecoder();let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65558);i--)if(view.getUint32(i,true)===0x06054b50){end=i;break}if(end<0)throw Error('This Office file is not a valid ZIP package.');const count=view.getUint16(end+10,true),directory=view.getUint32(end+16,true);let p=directory;for(let i=0;i<count;i++){if(p<0||p+46>bytes.length||view.getUint32(p,true)!==0x02014b50)throw Error('Invalid Office file directory.');const method=view.getUint16(p+10,true),compressed=view.getUint32(p+20,true),uncompressed=view.getUint32(p+24,true),nameLen=view.getUint16(p+28,true),extraLen=view.getUint16(p+30,true),commentLen=view.getUint16(p+32,true),local=view.getUint32(p+42,true),name=decoder.decode(bytes.slice(p+46,p+46+nameLen));if(name===entryName){if(uncompressed>25*1024*1024)throw Error('This document is too large to import safely.');if(local<0||local+30>bytes.length||view.getUint32(local,true)!==0x04034b50)throw Error('Invalid Office file entry.');const at=local+30+view.getUint16(local+26,true)+view.getUint16(local+28,true);if(at+compressed>bytes.length)throw Error('Incomplete Office file entry.');const raw=bytes.slice(at,at+compressed);if(method===0){if(raw.length!==uncompressed)throw Error('Invalid uncompressed Office file entry.');return decoder.decode(raw)}if(method!==8)throw Error('This Office file uses an unsupported compression method.');if(!('DecompressionStream'in globalThis))throw Error('This browser cannot unpack Office documents.');const stream=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));const result=await readLimitedStream(stream,25*1024*1024);if(result.length!==uncompressed)throw Error('Incomplete Office file entry.');return decoder.decode(result)}p+=46+nameLen+extraLen+commentLen}throw Error(`Missing ${entryName} inside the Office file.`)}
function docxToMarkdown(xml){const doc=new DOMParser().parseFromString(xml,'application/xml'),all=(el,name)=>[...el.getElementsByTagName('*')].filter(x=>x.localName===name),attr=(el,name)=>[...el.attributes].find(a=>a.localName===name)?.value||'';if(all(doc,'parsererror').length)throw Error('Word document content could not be read.');const body=all(doc,'body')[0];if(!body)throw Error('Word document has no readable body.');const textRun=r=>[...r.childNodes].map(n=>n.localName==='t'?n.textContent:n.localName==='tab'?'\t':n.localName==='br'?'  \n':'').join('');function para(p){const ppr=all(p,'pPr')[0],style=ppr?attr(all(ppr,'pStyle')[0]||{attributes:[]},'val'):'',level=+(style.match(/heading\s*(\d)/i)?.[1]||0),isList=!!(ppr&&all(ppr,'numPr').length),runs=[...p.children].filter(x=>x.localName==='r').map(r=>{let t=textRun(r),props=all(r,'rPr')[0];if(props&&all(props,'b').length)t='**'+t+'**';if(props&&all(props,'i').length)t='*'+t+'*';return t}).join('');return (level?'#'.repeat(level)+' ':isList?'- ':'')+runs.trim()}function table(t){const rows=[...t.children].filter(x=>x.localName==='tr').map(r=>[...r.children].filter(x=>x.localName==='tc').map(c=>all(c,'p').map(para).join(' ').replace(/\|/g,'\\|')));return rows.length?'| '+rows[0].join(' | ')+' |\n| '+rows[0].map(()=> '---').join(' | ')+' |\n'+rows.slice(1).map(r=>'| '+r.join(' | ')+' |').join('\n'):''}return [...body.children].map(n=>n.localName==='p'?para(n):n.localName==='tbl'?table(n):'').filter(Boolean).join('\n\n')}
async function xlsxToMarkdown(file){
  const all=(el,name)=>[...el.getElementsByTagName('*')].filter(x=>x.localName===name),attr=(el,name)=>[...el.attributes].find(a=>a.localName===name)?.value||'';
  const [wb,rels,shared,styles]=await Promise.all([
    zipEntry(file,'xl/workbook.xml'),zipEntry(file,'xl/_rels/workbook.xml.rels'),
    zipEntry(file,'xl/sharedStrings.xml').catch(()=> ''),zipEntry(file,'xl/styles.xml').catch(()=> '')
  ]);
  const wbDoc=new DOMParser().parseFromString(wb,'application/xml'),relDoc=new DOMParser().parseFromString(rels,'application/xml'),sharedDoc=shared?new DOMParser().parseFromString(shared,'application/xml'):null,stylesDoc=styles?new DOMParser().parseFromString(styles,'application/xml'):null;
  const strings=sharedDoc?all(sharedDoc,'si').map(si=>all(si,'t').map(t=>t.textContent).join('')):[],targets=new Map(all(relDoc,'Relationship').map(r=>[attr(r,'Id'),attr(r,'Target')]));
  const customFormats=new Map((stylesDoc?all(stylesDoc,'numFmt'):[]).map(f=>[Number(attr(f,'numFmtId')),attr(f,'formatCode')]));
  const cellFormats=stylesDoc?all(stylesDoc,'cellXfs')[0]?.children.filter(x=>x.localName==='xf')||[]:[];
  const builtInDateFormats=new Set([14,15,16,17,22,27,28,29,30,31,32,33,34,35,36,50,51,52,53,54,55,56,57,58]);
  const excelDate=(value,styleIndex)=>{
    const style=cellFormats[styleIndex],formatId=style?Number(attr(style,'numFmtId')):0,format=customFormats.get(formatId)||'';
    const normalized=format.replace(/"[^"]*"/g,'').replace(/\\./g,'').replace(/\[[^\]]*\]/g,'').toLowerCase();
    const isDate=builtInDateFormats.has(formatId)||/[yd]/.test(normalized)||(/[m]/.test(normalized)&&!/[hs]/.test(normalized));
    if(!isDate)return value;
    const serial=Number(value);if(!Number.isFinite(serial))return value;
    if(serial===60)return '1900-02-29';
    const whole=Math.floor(serial),fraction=serial-whole,origin=Date.UTC(1899,11,whole<60?31:30),date=new Date(origin+whole*86400000+Math.round(fraction*86400000));
    const pad=n=>String(n).padStart(2,'0'),ymd=`${date.getUTCFullYear()}-${pad(date.getUTCMonth()+1)}-${pad(date.getUTCDate())}`;
    if(formatId!==22&&!/[hs]/.test(normalized))return ymd;
    const seconds=Math.round(fraction*86400)%86400,hour=Math.floor(seconds/3600),minute=Math.floor(seconds%3600/60),second=seconds%60;
    return `${ymd} ${pad(hour)}:${pad(minute)}${/[s]/.test(normalized)?':'+pad(second):''}`;
  };
  const sheets=all(wbDoc,'sheet');if(!sheets.length)throw Error('This workbook has no worksheets.');let workbookCells=0;
  const convertSheet=async sheet=>{const rid=[...sheet.attributes].find(a=>a.localName==='id')?.value,target=targets.get(rid)||'worksheets/sheet1.xml',path=target.startsWith('/')?target.slice(1):target.startsWith('xl/')?target:'xl/'+target,xml=await zipEntry(file,path),doc=new DOMParser().parseFromString(xml,'application/xml');if(all(doc,'parsererror').length)throw Error('Spreadsheet content could not be read.');const rowNodes=all(doc,'row');if(rowNodes.length>100000)throw Error('This worksheet exceeds the 100,000 row import limit.');const rows=rowNodes.map(row=>{const cells=[];for(const c of [...row.children].filter(x=>x.localName==='c')){const ref=attr(c,'r'),letters=ref.match(/^[A-Z]+/i)?.[0]||'A';let col=0;for(const ch of letters.toUpperCase())col=col*26+ch.charCodeAt(0)-64;if(col<1||col>1000)throw Error('This worksheet exceeds the 1,000 column import limit.');if(++workbookCells>250000)throw Error('This workbook exceeds the 250,000 cell import limit.');const type=attr(c,'t'),v=all(c,'v')[0]?.textContent||'';cells[col-1]=type==='s'?strings[+v]||'':type==='inlineStr'?all(c,'t').map(t=>t.textContent).join(''):type==='b'?(v==='1'?'TRUE':'FALSE'):excelDate(v,Number(attr(c,'s'))||0)}return cells});if(!rows.length)return '';let width=0;for(const row of rows)width=Math.max(width,row.length);const fmt=r=>{const line='| '+Array.from({length:width},(_,i)=>(r[i]||'').replace(/\|/g,'\\|').replace(/\n/g,' ')).join(' | ')+' |';if(line.length>20*1024*1024)throw Error('This worksheet is too large to convert safely.');return line};return fmt(rows[0])+'\n| '+Array(width).fill('---').join(' | ')+' |\n'+rows.slice(1).map(fmt).join('\n')+'\n'};
  const output=[];for(const sheet of sheets){const table=await convertSheet(sheet);if(table.trim())output.push(sheets.length>1?'## '+attr(sheet,'name')+'\n\n'+table:table)}if(!output.length)throw Error('No spreadsheet rows were found.');return output.join('\n\n');
}
function newDoc(title='Untitled document',content=''){return {id:uid(),title,content,collectionId:null,created:Date.now(),updated:Date.now(),source:null}}
function storageErrorMessage(error,action='save'){if(error?.name==='QuotaExceededError')return `Could not ${action}: browser storage is full. Export a backup, remove unused documents, and try again.`;if(error?.name==='SecurityError')return `Could not ${action}: browser storage is blocked by privacy settings. Allow site storage and reload.`;if(error?.name==='InvalidStateError')return `Could not ${action}: local storage closed unexpectedly. Reload the page and try again.`;return `Could not ${action} locally: ${error?.message||'unknown storage error'}`}
async function persist(d){if(!d?.id)return false;const isCurrent=currentId===d.id&&!sharedView;if(conflictedDocuments.has(d.id))return false;if(isCurrent){clearTimeout(timer);timer=null;d.content=editor.value;d.title=$('#docTitle').value.trim()||d.title||'Untitled document'}const revision=isCurrent?editRevision:null,expectedUpdated=d.updated,snapshot={...d,updated:nextUpdated(expectedUpdated)};try{await guardedPutDocuments([{id:d.id,expectedUpdated,snapshot}]);Object.assign(d,snapshot);if(isCurrent&&currentId===d.id&&revision===editRevision&&editor.value===snapshot.content&&($('#docTitle').value.trim()||'Untitled document')===snapshot.title){$('#dirtyDot').classList.remove('on');$('#saveState').innerHTML='<i></i>';$('#crumbTitle').textContent=snapshot.title}try{await loadAll()}catch(error){console.error('Saved document, but library refresh failed',error);toast('Saved locally, but the library could not refresh. Reload to verify the latest list.')}return true}catch(error){if(error?.name==='DocumentConflictError'){reportDocumentConflict(d);return false}console.error('MarkDesk local save failed',error);if(isCurrent){$('#dirtyDot').classList.add('on');$('#saveState').textContent='Save failed'}toast(storageErrorMessage(error,'save'));return false}}
async function flushPendingSave(id=currentId){if(clearingData)return false;if(id&&conflictedDocuments.has(id))return false;clearTimeout(timer);timer=null;if(!id||sharedView||id!==currentId)return true;const d=docs.find(x=>x.id===id);if(!d)return true;const title=$('#docTitle').value.trim()||d.title||'Untitled document';if(!$('#dirtyDot').classList.contains('on')&&d.content===editor.value&&d.title===title)return true;d.content=editor.value;d.title=title;return persist(d)}
async function createDocument(content='',title='Untitled document',opts={}){
  if(creatingDocument){toast('A document is already being created. Please wait a moment and try again.');return null}
  creatingDocument=true;
  try{
    if(currentId&&!await flushPendingSave()){toast('The current document was not saved, so the new document was not created. Resolve the storage issue and try again.');return null}
    const d=newDoc(String(title||'Untitled document'),String(content??''));
    if(opts.collectionId&&collections.some(c=>c.id===opts.collectionId))d.collectionId=opts.collectionId;
    try{await request(STORE,'readwrite',s=>s.add(d))}catch(error){console.error('MarkDesk document creation failed',error);toast(storageErrorMessage(error,'create the document'));return null}
    try{await loadAll()}catch(error){console.error('Created document but could not refresh the library',error);docs=[d,...docs.filter(x=>x.id!==d.id)];docs.sort((a,b)=>b.updated-a.updated);renderSidebar();renderRecent();toast('Document was created, but the library refresh failed. Reload to verify it.')}
    if(!docs.some(x=>x.id===d.id)){docs.unshift(d);renderSidebar();renderRecent()}
    await openDoc(d.id);
    return d.id;
  }finally{creatingDocument=false}
}
async function openDoc(id){if(id===currentId&&activeView==='workspace'){const active=docs.find(d=>d.id===id);if(active?.collectionId){expandedCollections.add(active.collectionId);renderSidebar()}return true}if(currentId&&!sharedView&&!await flushPendingSave()){toast('Could not switch documents because the current changes are not saved.');return false}const d=docs.find(x=>x.id===id);if(!d)return false;if(!restoringNavigation&&(currentId!==id||activeView!=='workspace'))rememberNavigation();editRevision++;currentId=id;if(d.collectionId)expandedCollections.add(d.collectionId);exitSharedView();setPaneMode(window.matchMedia('(max-width: 950px)').matches?'editor':'split');showView('workspace',true,true);$('#docTitle').value=d.title;editor.value=d.content;$('#crumbTitle').textContent=d.title;$('#dirtyDot').classList.remove('on');$('#saveState').innerHTML='<i></i>';savedState=d.content;undoStack=[];redoStack=[];renderPreview();updateStats();updateHistoryControls();renderSidebar();return true}
function setPaneMode(mode){const panes=$('#panes');panes.classList.remove('mode-split','mode-editor','mode-preview');panes.classList.add('mode-'+mode);$$('.pane-switch [data-pane]').forEach(b=>{const active=b.dataset.pane===mode;b.setAttribute('aria-pressed',String(active));b.setAttribute('aria-selected',String(active));if(b.dataset.pane==='editor')b.disabled=sharedView})}
function exitSharedView(){if(!sharedView)return;const returnHome=!currentId;sharedView=false;sharedDoc=null;editor.readOnly=false;$('#docTitle').readOnly=false;$('#shareBanner').classList.add('hidden');setPaneMode('split');const cleanPath=/^\/s\/[A-Za-z0-9_-]{22}$/.test(location.pathname)?'/':location.pathname;history.replaceState(null,'',cleanPath+location.search);if(returnHome){$('#crumbTitle').textContent='Capture';showView('workspace',false,true);renderSidebar()}}
function rememberNavigation(){navigationStack.push({view:activeView,docId:currentId});try{history.pushState({markdeskRoute:true},'',location.href)}catch{}syncJourneyBack()}
function syncJourneyBack(){$('#journeyBack').classList.toggle('hidden',navigationStack.length===0)}
async function restoreNavigation(){const previous=navigationStack[navigationStack.length-1];if(!previous){syncJourneyBack();return}if(currentId&&!sharedView&&!await flushPendingSave())return;navigationStack.pop();restoringNavigation=true;const priorDoc=previous.docId&&docs.some(d=>d.id===previous.docId);if(previous.view==='workspace'&&priorDoc)await openDoc(previous.docId);else{if(!sharedView){currentId=priorDoc?previous.docId:null;if(previous.view==='workspace')currentId=null}showView(previous.view,true,true)}restoringNavigation=false;syncJourneyBack()}
function showView(view,preserveDocument=false,skipHistory=false){if(!skipHistory&&!restoringNavigation&&view!==activeView)rememberNavigation();activeView=view;const contentRoot=$('#content');contentRoot.classList.toggle('workspace-active',view==='workspace');$('.main').classList.toggle('workspace-active',view==='workspace');workspaceFlow?.sync();const inEditor=!!currentId||sharedView;if(view==='workspace'&&!preserveDocument){if(!inEditor){currentId=null;$('#crumbTitle').textContent='Capture'}}welcome.classList.toggle('hidden',view!=='workspace'||inEditor);editorView.classList.toggle('hidden',view!=='workspace'||!inEditor);libraryView.classList.toggle('hidden',view!=='documents'&&view!=='collections');settingsView.classList.toggle('hidden',view!=='settings');if(view==='documents'||view==='collections')renderLibrary(view);$$('.nav-item[data-view]').forEach(x=>{const current=x.dataset.view===view&&!(view==='workspace'&&(currentId||sharedView));x.classList.toggle('active',current);if(current)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current')});syncJourneyBack()}
async function navigateHome(){if(currentId&&!sharedView&&!await flushPendingSave())return false;if(sharedView)exitSharedView();if(currentId||activeView!=='workspace')rememberNavigation();currentId=null;$('#crumbTitle').textContent='Capture';$('#dirtyDot').classList.remove('on');$('#saveState').innerHTML='<i></i>';renderSidebar();showView('workspace',false,true);return true}
function smartDefaultCollectionName(source='New collection'){const clean=(source||'').replace(/^\d+(?:\.\d+)*[.\s:–—]*/,'').replace(/^(?:chapter|section|part)\s*/i,'').replace(/[-—–_:]+$/,'').trim();return clean?clean.slice(0,48)||'New collection':'New collection'}
function suggestedCollectionName(){if(currentId){const d=docs.find(x=>x.id===currentId);if(d)return smartDefaultCollectionName(d.title)}return ''}
function renderSidebar(revealDocumentId=null){
  const list=$('#docList');
  const entry=d=>{const c=collections.find(x=>x.id===d.collectionId);return `<div class="doc-entry ${d.id===currentId?'current':''}" data-id="${esc(d.id)}" draggable="false" data-draggable-doc="${esc(d.id)}" style="--dh:${c?colHue(c):0}"><button type="button" class="doc-drag-handle" data-doc-drag-handle aria-label="Drag ${esc(d.title)} to a collection" title="Drag to move"><svg class="ico"><use href="#i-grip"/></svg></button><i class="doc-dot${c?'':' no-col'}"></i><button type="button" class="doc-name" aria-label="Open document: ${esc(d.title)}">${esc(d.title)}</button><button class="doc-more" data-doc-menu="${esc(d.id)}" aria-label="Options for ${esc(d.title)}" title="Document options"><svg class="ico"><use href="#i-dots"/></svg></button></div>`};
  let html='';
  for(const c of collections){
    const group=docs.filter(d=>d.collectionId===c.id),expanded=expandedCollections.has(c.id);
    const children=expanded?(group.length?group.map(entry).join(''):'<div class="doc-empty">No documents in this collection yet</div>'):'';
    html+=`<div class="doc-group drop-target${expanded?' expanded':' collapsed'}" data-drop-target="${esc(c.id)}" style="--dh:${colHue(c)}"><div class="doc-group-label"><i></i><span class="col-name" data-col-rename-target="${esc(c.id)}" data-col-toggle="${esc(c.id)}" role="button" tabindex="0" aria-expanded="${expanded}" aria-label="${expanded?'Collapse':'Expand'} ${esc(c.name)}"><svg class="ico col-chevron" aria-hidden="true"><use href="#i-chevron-down"/></svg>${esc(c.name)}</span><div class="doc-group-actions"><button class="add-doc" data-col-add="${esc(c.id)}" title="Add document to collection" aria-label="Add document"><svg class="ico"><use href="#i-plus"/></svg></button><button data-col-rename="${esc(c.id)}" title="Rename collection" aria-label="Rename collection"><svg class="ico"><use href="#i-pen"/></svg></button><button class="danger" data-col-delete="${esc(c.id)}" title="Delete collection" aria-label="Delete collection ${esc(c.name)}"><svg class="ico"><use href="#i-trash"/></svg></button></div><small>${group.length}</small></div>${children}</div>`;
  }
  const loose=docs.filter(d=>!d.collectionId);
  if(loose.length)html+=loose.map(entry).join('');
  list.innerHTML=html||'<div class="empty-state">No documents yet. Paste something on the start page, create a blank document, or import a file.</div>';
  if(revealDocumentId){
    const movedRow=[...list.querySelectorAll('[data-draggable-doc]')].find(row=>row.dataset.draggableDoc===revealDocumentId);
    if(movedRow){movedRow.scrollIntoView({block:'nearest',behavior:'smooth'});movedRow.classList.add('move-confirmed');setTimeout(()=>movedRow.classList.remove('move-confirmed'),900)}
  }
  $('#docCount').textContent=docs.length;
  $('#collectionCount').textContent=collections.length;
}
function toggleSidebarCollection(id){if(expandedCollections.has(id))expandedCollections.delete(id);else expandedCollections.add(id);renderSidebar()}
async function renameDocument(id,value){
  const d=docs.find(x=>x.id===id);if(!d)return false;
  const name=String(value||'').trim()||'Untitled document';
  if(currentId===id&&!sharedView){
    $('#docTitle').value=name;markEdit();
    if(!await flushPendingSave(id))return false;
  }else{
    const previous=d.title;d.title=name;
    if(!await persist(d)){d.title=previous;return false}
  }
  if(currentId===id){$('#docTitle').value=name;$('#crumbTitle').textContent=name}
  return true;
}
function showDocMenu(id,trigger){const d=docs.find(x=>x.id===id);if(!d)return;const anchor=trigger||$$('.doc-more[data-doc-menu]').find(button=>button.dataset.docMenu===id)||$('#docMenu');openPopover(anchor,`<div class="pop-title">DOCUMENT OPTIONS</div><div class="pop-rename"><input id="renameDocInput" aria-label="Document title" value="${esc(d.title)}"><button class="button subtle" id="saveDocName">Rename</button></div><div class="pop-divider"></div><button class="pop-item" id="moveDocCollection" aria-haspopup="true" aria-expanded="false"><svg class="ico"><use href="#i-folder"/></svg><div class="pop-label"><b>Move to...</b></div><svg class="ico move-chevron"><use href="#i-chevron-right"/></svg></button><button class="pop-item" id="duplicateDoc"><svg class="ico"><use href="#i-copy"/></svg><div class="pop-label"><b>Duplicate</b></div></button>`);const moveButton=$('#moveDocCollection'),showMoveChoices=()=>openMoveToSubmenu(moveButton,[id]);moveButton.addEventListener('pointerenter',showMoveChoices);moveButton.addEventListener('focus',showMoveChoices);moveButton.addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key==='Enter'||e.key===' '){e.preventDefault();showMoveChoices();requestAnimationFrame(()=>$('#moveToPopover').querySelector('button:not([disabled])')?.focus())}});$('#genericPopover').onclick=async e=>{if(e.target.closest('#saveDocName')){if(!await renameDocument(id,$('#renameDocInput').value))return;closePopover()}else if(e.target.closest('#moveDocCollection'))showMoveChoices();else if(e.target.closest('#duplicateDoc')){closePopover();await createDocument(d.id===currentId&&!sharedView?editor.value:d.content,(d.id===currentId&&!sharedView?($('#docTitle').value.trim()||d.title):d.title)+' copy',{collectionId:d.collectionId||undefined})}}}
function openDirectCollectionPicker(ids,trigger){const targets=[...new Set(ids)].map(id=>docs.find(d=>d.id===id)).filter(Boolean);if(!targets.length)return;const title=targets.length===1?'MOVE TO':`MOVE ${targets.length} DOCUMENTS TO`,options=collectionMoveOptions(ids);openPopover(trigger,`<div class="pop-title">${title}</div>${options.html}`,{force:true});$('#genericPopover').onclick=async e=>{const destination=e.target.closest('[data-set-col]');if(destination){await moveDocumentsToCollection(ids,destination.dataset.setCol||null);return}if(e.target.closest('#quickColBtn')){quickCreateCollection(ids);return}};wireQuickCollectionForm(ids,options.suggested)}
function chooseCollection(id,trigger){if(!docs.some(d=>d.id===id))return;openDirectCollectionPicker([id],trigger||$('#docMenu'))}
async function moveDocumentsToCollection(ids,collectionId){
  const unique=[...new Set(ids)],initial=unique.map(id=>docs.find(d=>d.id===id)).filter(Boolean);if(!initial.length)return false;
  const destination=collectionId||null;
  if(initial.length===1){
    const d=initial[0],previous=d.collectionId??null;d.collectionId=destination;
    if(!await persist(d)){d.collectionId=previous;return false}
    const target=collections.find(c=>c.id===destination);closePopover(false);
    toastAction(destination?`Moved to ${target?.name||'collection'}`:'Moved to unfiled','Undo',async()=>{d.collectionId=previous;if(!await persist(d))d.collectionId=destination});
    if(activeView==='documents'||activeView==='collections')renderLibrary(activeView);return true;
  }
  if(currentId&&initial.some(d=>d.id===currentId)&&!sharedView&&!await flushPendingSave())return false;
  const targets=unique.map(id=>docs.find(d=>d.id===id)).filter(Boolean),previous=new Map(targets.map(d=>[d.id,d.collectionId??null]));
  const entries=targets.map(doc=>({id:doc.id,doc,expectedUpdated:doc.updated,snapshot:{...doc,collectionId:destination,updated:nextUpdated(doc.updated)}}));
  try{await guardedPutDocuments(entries);entries.forEach(entry=>Object.assign(entry.doc,entry.snapshot))}
  catch(error){if(error?.name==='DocumentConflictError')reportDocumentConflict(docs.find(d=>d.id===error.documentId));else toast(storageErrorMessage(error,'move documents'));return false}
  targets.forEach(d=>selected.delete(d.id));closePopover(false);await loadAll();if(activeView==='documents'||activeView==='collections')renderLibrary(activeView);
  const target=collections.find(c=>c.id===destination);
  toastAction(destination?`Moved ${targets.length} document${targets.length===1?'':'s'} to ${target?.name||'collection'}`:`Moved ${targets.length} document${targets.length===1?'':'s'} to unfiled`,'Undo',async()=>{
    const latest=targets.map(item=>docs.find(d=>d.id===item.id)).filter(Boolean),restore=latest.map(doc=>({id:doc.id,doc,expectedUpdated:doc.updated,snapshot:{...doc,collectionId:previous.get(doc.id)??null,updated:nextUpdated(doc.updated)}}));
    try{await guardedPutDocuments(restore);restore.forEach(entry=>Object.assign(entry.doc,entry.snapshot));await loadAll();if(activeView==='documents'||activeView==='collections')renderLibrary(activeView)}catch(error){if(error?.name==='DocumentConflictError')reportDocumentConflict(docs.find(d=>d.id===error.documentId));else toast(storageErrorMessage(error,'undo moving documents'))}
  });return true;
}
function collectionMoveOptions(ids){const targets=[...new Set(ids)].map(id=>docs.find(d=>d.id===id)).filter(Boolean);if(!targets.length)return{html:'',suggested:nextCollectionName()};const same=targets.every(d=>d.collectionId===targets[0].collectionId),current=same?targets[0].collectionId:null,choices=collections.map(c=>`<button class="pop-item${c.id===current?' active':''}" data-set-col="${esc(c.id)}"><i class="col-dot" style="--dh:${colHue(c)}"></i><div class="pop-label"><b>${esc(c.name)}</b><small>${docs.filter(d=>d.collectionId===c.id).length} document${docs.filter(d=>d.collectionId===c.id).length===1?'':'s'}</small></div></button>`).join(''),unfiled=targets.some(d=>d.collectionId)?'<button class="pop-item" data-set-col=""><i class="col-dot no-col"></i><div class="pop-label"><b>Unfiled</b></div></button><div class="pop-divider"></div>':'',suggested=nextCollectionName();return{suggested,html:`${unfiled}${choices||'<div class="pop-empty">No collections yet</div>'}<div class="pop-divider"></div><button class="pop-item" id="quickColBtn"><svg class="ico"><use href="#i-plus"/></svg><div class="pop-label"><b>New collection</b></div></button><div id="quickCollectionForm" class="move-create-form hidden"><label class="field-label" for="quickColInput">Collection name</label><input id="quickColInput" class="modal-input" maxlength="60" value="${esc(suggested)}"><div class="modal-actions"><button class="button subtle" id="cancelQuickCol">Cancel</button><button class="button primary" id="saveQuickCol">Create & move</button></div></div>`}}
function closeMoveToPopover(restoreFocus=false){clearTimeout(moveToCloseTimer);moveToCloseTimer=null;const pop=$('#moveToPopover'),trigger=moveToTrigger;if(!pop)return;pop.classList.add('hidden');pop.setAttribute('aria-hidden','true');if(trigger?.isConnected)trigger.setAttribute('aria-expanded','false');moveToTrigger=null;if(restoreFocus&&trigger?.isConnected)requestAnimationFrame(()=>trigger.focus())}
function scheduleMoveToClose(){if(window.matchMedia?.('(hover: none)').matches)return;clearTimeout(moveToCloseTimer);moveToCloseTimer=setTimeout(()=>{const panel=$('#moveToPopover');if(panel.contains(document.activeElement))return;closeMoveToPopover(false)},180)}
function wireQuickCollectionForm(ids,suggested,root=$('#genericPopover')){const position=()=>root=== $('#moveToPopover')?positionMoveToPopover(root,moveToTrigger):positionPopover(root,popTrigger);root.querySelector('#cancelQuickCol').onclick=()=>{root.querySelector('#quickCollectionForm').classList.add('hidden');position()};const input=root.querySelector('#quickColInput'),save=()=>createCollectionAndFile(ids,input.value.trim()||suggested);root.querySelector('#saveQuickCol').onclick=save;input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();save()}else if(e.key==='Escape'){root.querySelector('#quickCollectionForm').classList.add('hidden');position()}}}
function openMoveToSubmenu(trigger,ids){const pop=$('#moveToPopover');if(moveToTrigger===trigger&&!pop.classList.contains('hidden')){clearTimeout(moveToCloseTimer);return}closeMoveToPopover(false);const options=collectionMoveOptions(ids);moveToTrigger=trigger;trigger.setAttribute('aria-expanded','true');trigger.setAttribute('aria-controls',pop.id);pop.innerHTML=`<div class="pop-title">MOVE TO</div>${options.html}`;pop.classList.remove('hidden');pop.setAttribute('aria-hidden','false');positionMoveToPopover(pop,trigger);pop.onpointerenter=()=>clearTimeout(moveToCloseTimer);pop.onpointerleave=scheduleMoveToClose;trigger.onpointerleave=scheduleMoveToClose;trigger.onblur=()=>setTimeout(()=>{if(!pop.contains(document.activeElement)&&document.activeElement!==trigger)closeMoveToPopover(false)},0);pop.onfocusout=()=>setTimeout(()=>{if(!pop.contains(document.activeElement)&&document.activeElement!==trigger)closeMoveToPopover(false)},0);pop.onkeydown=e=>{if(e.key==='Escape'||e.key==='ArrowLeft'){e.preventDefault();closeMoveToPopover(true)}};pop.onclick=async e=>{const destination=e.target.closest('[data-set-col]');if(destination){await moveDocumentsToCollection(ids,destination.dataset.setCol||null);return}if(e.target.closest('#quickColBtn')){quickCreateCollection(ids,pop);return}};wireQuickCollectionForm(ids,options.suggested,pop)}
function quickCreateCollection(ids,root=$('#genericPopover')){const form=root.querySelector('#quickCollectionForm'),input=root.querySelector('#quickColInput');form.classList.remove('hidden');if(root===$('#moveToPopover'))positionMoveToPopover(root,moveToTrigger);else positionPopover(root,popTrigger);input.focus();input.select()}
async function createCollectionAndFile(ids,name){
  let targets=[...new Set(ids)].map(id=>docs.find(d=>d.id===id)).filter(Boolean);if(!targets.length)return false;
  if(currentId&&targets.some(d=>d.id===currentId)&&!sharedView&&!await flushPendingSave())return false;
  targets=[...new Set(ids)].map(id=>docs.find(d=>d.id===id)).filter(Boolean);if(!targets.length)return false;
  const collection={id:uid(),name:String(name||'').trim()||'New collection'},previous=targets.map(d=>({id:d.id,collectionId:d.collectionId??null}));
  const entries=targets.map(doc=>({id:doc.id,expectedUpdated:doc.updated,snapshot:{...doc,collectionId:collection.id,updated:nextUpdated(doc.updated)}}));
  try{await guardedCreateCollection(collection,entries)}catch(error){if(error?.name==='DocumentConflictError')reportDocumentConflict(docs.find(d=>d.id===error.documentId));else toast(storageErrorMessage(error,'create collection'));return false}
  targets.forEach(d=>selected.delete(d.id));closePopover(false);await loadAll();if(activeView==='documents'||activeView==='collections')renderLibrary(activeView);
  toastAction(`Created ${collection.name} and filed ${targets.length===1?'document':targets.length+' documents'}`,'Undo',async()=>{
    if(currentId&&previous.some(item=>item.id===currentId)&&!sharedView&&!await flushPendingSave())return;
    try{await request([STORE,CSTORE],'readwrite',stores=>{const all=stores[STORE].getAll();all.onsuccess=()=>{const byId=new Map(previous.map(item=>[item.id,item.collectionId]));for(const doc of all.result||[])if(byId.has(doc.id)&&doc.collectionId===collection.id)stores[STORE].put({...doc,collectionId:byId.get(doc.id),updated:nextUpdated(doc.updated)});stores[CSTORE].delete(collection.id)};return all});await loadAll();if(activeView==='documents'||activeView==='collections')renderLibrary(activeView)}catch(error){toast(storageErrorMessage(error,'undo collection creation'))}
  });return collection;
}
function nextCollectionName(){let n=1;const existing=new Set(collections.map(c=>c.name.trim().toLowerCase()));while(existing.has(`new collection ${n}`))n++;return `New collection ${n}`}
function renderRecent(){const arr=docs.slice(0,3);$('#recentGrid').innerHTML=arr.map(d=>`<div class="recent-card" data-id="${esc(d.id)}" role="button" tabindex="0" aria-label="Open document: ${esc(d.title)}"><b>${esc(d.title)}</b><p>${esc(d.content.replace(/[#>*_`|\[\]]/g,'').slice(0,70)||'Empty document')}</p></div>`).join('')||'<div class="empty-state" style="grid-column:1/-1">Your next document starts above—paste content, import a file, or create a blank page.</div>';$('#recentCount').textContent=docs.length}
const MAX_PREVIEW_CHARS=500000,MAX_PREVIEW_LINES=8000;
function renderPreview(){const md=editor.value,p=$('#preview'),st=p.scrollTop;let lineCount=0,tooManyLines=false;if(md.length<=MAX_PREVIEW_CHARS){for(let i=0;i<md.length;i++)if(md.charCodeAt(i)===10&&++lineCount>MAX_PREVIEW_LINES){tooManyLines=true;break}}if(md.length>MAX_PREVIEW_CHARS||tooManyLines){const notice=document.createElement('p');notice.className='preview-limit';notice.textContent='Live preview is paused for this large document to keep MarkDesk responsive. Your full Markdown is still available to edit, save, and export.';p.replaceChildren(notice);$('#headingOutline').classList.add('hidden')}else{p.innerHTML=renderMD(md);renderOutline(md)}p.scrollTop=st;updateStats()}
function collectHeadings(src){const s=src.replace(/\r\n?/g,'\n'),out=[];let inFence=null,off=0;for(const l of s.split('\n')){const f=l.match(/^\s*(```|~~~)/);if(f){if(inFence){if(l.trim().startsWith(inFence))inFence=null}else inFence=f[1];off+=l.length+1;continue}if(!inFence){const m=l.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);if(m)out.push({line:l,level:m[1].length,text:m[2].replace(/\s+#+\s*$/,''),at:off})}off+=l.length+1}return out}
function renderOutline(md){const box=$('#headingOutline'),heads=collectHeadings(md);box.classList.toggle('hidden',!heads.length);box.innerHTML=heads.map((h,i)=>`<button class="outline-link" data-outline="${i}" style="--depth:${h.level-1}" title="${esc(h.text)}">${esc(h.text)}</button>`).join('');box.onclick=e=>{const b=e.target.closest('[data-outline]');if(b)gotoHeading(+b.dataset.outline)}}
function gotoHeading(n){const h=collectHeadings(editor.value)[n];if(!h)return;editor.focus();gotoEditorPos(h.at,h.at+h.line.length)}
function gotoEditorPos(a,b){editor.setSelectionRange(a,b);const lh=parseFloat(getComputedStyle(editor).lineHeight)||19;editor.scrollTop=Math.max(0,(editor.value.slice(0,a).split('\n').length-4)*lh)}
function updateStats(){const s=editor.value;let words=0;const matcher=/\S+/g;while(matcher.exec(s))words++;$('#stats').textContent=`${words.toLocaleString()} words · ${s.length.toLocaleString()} characters · ${Math.max(1,Math.ceil(words/220))} min read`}
function updateHistoryControls(){$('#undoBtn').disabled=sharedView||undoStack.length===0;$('#redoBtn').disabled=sharedView||redoStack.length===0}
function undoEditor(){if(!undoStack.length||sharedView)return;redoStack.push(editor.value);editor.value=undoStack.pop();renderPreview();markEdit();editor.focus()}
function redoEditor(){if(!redoStack.length||sharedView)return;undoStack.push(editor.value);editor.value=redoStack.pop();renderPreview();markEdit();editor.focus()}
function markEdit(){updateHistoryControls();if(currentId==null||sharedView)return;const id=currentId;editRevision++;if(conflictedDocuments.has(id)){clearTimeout(timer);timer=null;$('#dirtyDot').classList.add('on');$('#saveState').textContent='Conflict';return}savedState=editor.value;$('#dirtyDot').classList.add('on');$('#saveState').innerHTML='<i style="background:var(--warn)"></i>';clearTimeout(timer);timer=setTimeout(()=>{if(currentId===id)flushPendingSave(id)},260)}
function renderLibrary(view){
  const isCol=view==='collections';
  $('#libraryEyebrow').textContent=isCol?'ORGANIZE YOUR WORK':'YOUR LIBRARY';
  $('#libraryHeadingText').textContent=isCol?'Collections':'All documents';
  $('#librarySub').textContent=isCol?'Group documents by project, class, or topic.':'Find your drafts, notes, and imports—saved on this device.';
  $('#libraryCount').textContent=String(isCol?collections.length:docs.length);
  $('#libraryCount').setAttribute('aria-label',`${isCol?collections.length+' collections':docs.length+' documents'}`);
  $('#libraryView').classList.toggle('collections-mode',isCol);
  $('#librarySearch').placeholder=isCol?'Search collections…':'Search documents…';
  const select=$('#collectionFilter');
  select.innerHTML='<option value="all">All collections</option>'+collections.map(c=>'<option value="'+c.id+'">'+esc(c.name)+'</option>').join('');
  $('#selectAllDocs').closest('.select-all-control').classList.remove('hidden');
  $('#selectedCount').classList.remove('hidden');
  $('#bulkDelete').classList.remove('hidden');
  ['bulkMerge','bulkExport','bulkMove'].forEach(id=>$('#'+id).classList.toggle('hidden',isCol));
  $('#newCollection').classList.toggle('hidden',!isCol);
  select.classList.toggle('hidden',isCol);
  if(isCol){
    const q=$('#librarySearch').value.trim().toLowerCase();
    const visible=collections.filter(c=>c.name.toLowerCase().includes(q));
    const count=c=>docs.filter(d=>d.collectionId===c.id).length;
$('#libraryList').innerHTML=visible.map(c=>{const n=count(c),latest=n?docs.filter(d=>d.collectionId===c.id).reduce((max,x)=>Math.max(max,Number(x.updated)||0),0):null;return `<div class="library-row col-row" data-drop-target="${esc(c.id)}" draggable="false"><input type="checkbox" data-select-col="${esc(c.id)}" aria-label="Select ${esc(c.name)} collection" ${selectedCollections.has(c.id)?'checked':''}><span class="col-ico" style="--dh:${colHue(c)}"><i></i></span><div><div class="row-title" data-col="${esc(c.id)}" role="button" tabindex="0" aria-label="Open collection: ${esc(c.name)}">${esc(c.name)}</div><div class="row-excerpt"><span class="collection-count">${n}</span> ${n===1?'document':'documents'}${latest?' · Updated '+relTime(latest):' · Empty'}</div></div><button class="col-chip" data-open-col="${esc(c.id)}" style="--dh:${colHue(c)}"><i></i>Open</button><span class="row-meta">${latest?relTime(latest):'—'}</span><div class="row-actions"><button data-rename-col="${esc(c.id)}" title="Rename collection" aria-label="Rename collection"><svg class="ico"><use href="#i-edit"/></svg></button></div></div>`}).join('')||(q?'<div class="empty-state">No collections match your search.</div>':'<div class="empty-state">No collections yet. Group documents by project, class, or topic.</div>');
    updateSelectionStatus();
    return;
  }
  filterLibrary();
}
function updateSelectionStatus(){const isCol=activeView==='collections',pool=isCol?selectedCollections:selected,selector=isCol?'[data-select-col]':'[data-select]',boxes=$$('#libraryList '+selector),visibleSelected=boxes.filter(box=>pool.has(box.dataset[isCol?'selectCol':'select'])).length,all=$('#selectAllDocs');all.checked=boxes.length>0&&visibleSelected===boxes.length;all.indeterminate=visibleSelected>0&&visibleSelected<boxes.length;const count=pool.size;$('#selectedCount').textContent=`${count} selected`;$('#bulkDelete').disabled=count<1;$('#bulkDelete').title=count?`Delete ${count} selected ${isCol?'collection'+(count===1?'':'s'):'document'+(count===1?'':'s')}`:'Select items to delete';$('#bulkMerge').disabled=isCol||count<2;$('#bulkMerge').title=count<2?'Choose at least two documents to combine.':'';['bulkExport','bulkMove'].forEach(id=>$('#'+id).disabled=isCol||count<1)}
function filterLibrary(){
  const q=$('#librarySearch').value.toLowerCase(),col=$('#collectionFilter').value;
  const arr=docs.filter(d=>(col==='all'||d.collectionId===col)&&(!q||(d.title+' '+d.content).toLowerCase().includes(q)));
  $('#libraryList').innerHTML=arr.map(d=>{const c=collections.find(x=>x.id===d.collectionId);return `<div class="library-row" draggable="true" data-draggable-doc="${esc(d.id)}"><input type="checkbox" data-select="${esc(d.id)}" aria-label="Select ${esc(d.title)}" ${selected.has(d.id)?'checked':''}><span class="col-ico${c?'':' none'}" style="--dh:${colHue(c)}"><i></i></span><div><div class="row-title" data-open="${esc(d.id)}" role="button" tabindex="0" aria-label="Open document: ${esc(d.title)}">${esc(d.title)}</div><div class="row-excerpt">${esc(d.content.replace(/[#>*_`|\[\]]/g,'').slice(0,115)||'Empty document')}</div></div><span class="col-chip state-only${c?'':' none-col'}" style="--dh:${colHue(c)}">${c?'<i></i>':''}${c?esc(c.name):'Unfiled'}</span><span class="row-meta">${relTime(d.updated)}</span><div class="row-actions"><button data-move="${esc(d.id)}" title="Move to a collection" aria-label="Move ${esc(d.title)}"><svg class="ico"><use href="#i-folder"/></svg></button><button data-dup="${esc(d.id)}" title="Duplicate document" aria-label="Duplicate ${esc(d.title)}"><svg class="ico"><use href="#i-copy"/></svg></button></div></div>`}).join('')||'<div class="empty-state">No documents match these filters. Try another search or collection.</div>';
  updateSelectionStatus();
}
function format(){const before=editor.value,after=normalize(before);if(before===after){toast('Already clean—no formatting changes needed.');return}openSheet({eyebrow:'REVIEW CHANGES',title:'Review the cleanup',lead:'Nothing changes until you apply it. Compare the current Markdown with the cleaned version below.',body:`<div class="compare-grid"><div><b>BEFORE</b><pre>${esc(before||'(empty)')}</pre></div><div><b>AFTER</b><pre>${esc(after||'(empty)')}</pre></div></div>`,foot:'<button class="button subtle" id="cancelFormat">Cancel</button><button class="button primary" id="applyFormat">Apply cleanup</button>'});$('#cancelFormat').onclick=closeSheet;$('#applyFormat').onclick=()=>{undoStack.push(before);if(undoStack.length>30)undoStack.shift();redoStack=[];editor.value=after;renderPreview();markEdit();closeSheet();toast('Cleanup applied')}}
function clean(){undoStack.push(editor.value);if(undoStack.length>30)undoStack.shift();redoStack=[];const source=editor.value;editor.value=/<\/?(?:h[1-6]|p|ul|ol|li|table|blockquote|pre|strong|em|a|br)\b/i.test(source)?htmlToMD(source):normalize(source,true);renderPreview();markEdit();toast('Extra markup and spacing cleaned up')}
function validate(){let s=editor.value,problems=[],seen=new Set();for(const [i,l]of s.split('\n').entries()){let h=l.match(/^#{1,6}\s*(.*)$/);if(h&&!h[1].trim())problems.push(`Line ${i+1}: empty heading`);if(h){const key=h[1].trim().toLowerCase();if(seen.has(key))problems.push(`Line ${i+1}: duplicate heading “${h[1].trim()}”`);seen.add(key)}const links=[...l.matchAll(/\]\(([^)]*)\)/g)];for(const m of links)if(!m[1].trim()||/\s/.test(m[1].trim())||(/^[a-z][a-z0-9+.-]*:/i.test(m[1])&&!safeURL(m[1])))problems.push(`Line ${i+1}: possibly malformed link target`);if(/^#{1,6}[^ #]/.test(l))problems.push(`Line ${i+1}: missing space after heading marker`)}const fences=(s.match(/^\s*(```|~~~)/gm)||[]).length;if(fences%2)problems.push('Unclosed code fence');openSheet({eyebrow:'DOCUMENT CHECK',title:problems.length?'A few things to review':'Looking good',lead:problems.length?`${problems.length} potential ${problems.length===1?'issue':'issues'} found. Check the locations below.`:'No common structural issues found.',body:problems.length?`<ul>${problems.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:'<div class="empty-state">Nothing to fix. Your structure is clean.</div>',foot:'<button class="button primary" id="doneSheet">Done</button>'});$('#doneSheet').onclick=closeSheet}
function toc(md){const seen=new Set();return collectHeadings(md).map(h=>{const base=slug(h.text);let id=base,suffix=2;while(seen.has(id))id=base+'-'+suffix++;seen.add(id);return `${'  '.repeat(h.level-1)}- [${h.text}] #${id}`}).join('\n')}
function modal(html){$('#modalContent').innerHTML=html;$('#modal').classList.remove('hidden');$('#modalContent').querySelectorAll('#doneModal').forEach(b=>b.onclick=closeModal)}function closeModal(){$('#modal').classList.add('hidden')}
/* ---------- sheet / segment / popover primitives ---------- */
let popTrigger=null,moveToTrigger=null,moveToCloseTimer=null;
function openSheet({eyebrow='MARKDESK',title='',lead='',body='',foot=''}){$('#sheetEyebrow').textContent=eyebrow;$('#sheetTitle').textContent=title;const sl=$('#sheetLead');if(lead){sl.innerHTML=lead;sl.classList.remove('hidden')}else sl.classList.add('hidden');$('#sheetBody').innerHTML=body;$('#sheetBody').scrollTop=0;$('#sheetFoot').innerHTML=foot;$('#sheetWrap').classList.remove('hidden');$('#sheetWrap').setAttribute('aria-hidden','false');requestAnimationFrame(()=>$('#sheetClose').focus())}
function closeSheet(){activeURLImportController?.abort();activeURLImportController=null;$('#sheetWrap').classList.add('hidden');$('#sheetWrap').setAttribute('aria-hidden','true');$('#sheetFoot').innerHTML=''}
function setSegment(root,value){root.querySelectorAll('button[data-seg]').forEach(b=>{const on=b.dataset.seg===value;b.classList.toggle('active',on);b.setAttribute('aria-pressed',on?'true':'false');if(on)root.dataset.value=b.dataset.seg})}
function positionPopover(pop,trigger,opts={}){if(!pop||!trigger?.isConnected)return;const r=trigger.getBoundingClientRect(),pw=pop.offsetWidth,ph=pop.offsetHeight,margin=10;let top=r.bottom+6,left=Math.max(margin,Math.min(r.left,innerWidth-pw-margin));if(opts.above)top=r.top-ph-6;if(top+ph>innerHeight-margin)top=Math.max(margin,r.top-ph-6);pop.style.top=top+'px';pop.style.left=left+'px';pop.style.transformOrigin=(opts.above?'bottom':'top')+' '+(left>r.right?'right':'left')}
function positionMoveToPopover(pop,trigger){if(!pop||!trigger?.isConnected)return;const r=trigger.getBoundingClientRect(),pw=pop.offsetWidth,ph=pop.offsetHeight,margin=10;let left=r.right-2;if(left+pw>innerWidth-margin)left=r.left-pw+2;left=Math.max(margin,Math.min(left,innerWidth-pw-margin));let top=Math.max(margin,Math.min(r.top,innerHeight-ph-margin));pop.style.top=top+'px';pop.style.left=left+'px';pop.style.transformOrigin=left<r.left?'right top':'left top'}
function openPopover(trigger,html,opts={}){const pop=$('#genericPopover');if(!opts.force&&popTrigger===trigger&&!pop.classList.contains('hidden')){closePopover(true);return}closePopover(false);popTrigger=trigger;trigger.setAttribute('aria-expanded','true');trigger.setAttribute('aria-controls',pop.id);pop.innerHTML=html;pop.classList.remove('hidden');pop.setAttribute('aria-hidden','false');positionPopover(pop,trigger,opts);requestAnimationFrame(()=>pop.querySelector('input:not([disabled]),button:not([disabled]),[tabindex]:not([tabindex="-1"])')?.focus())}
function closePopover(restoreFocus=true){closeMoveToPopover(false);const pop=$('#genericPopover'),trigger=popTrigger;if(trigger?.isConnected)trigger.setAttribute('aria-expanded','false');pop.classList.add('hidden');pop.setAttribute('aria-hidden','true');popTrigger=null;if(restoreFocus&&trigger?.isConnected)requestAnimationFrame(()=>trigger.focus())}
function wireSeg(root,cb){const s=root.querySelector('.seg');if(!s)return;s.onclick=e=>{const b=e.target.closest('button[data-seg]');if(!b)return;setSegment(s,b.dataset.seg);cb(b.dataset.seg)}}
function segHTML(items,active,hint){const s=document.createElement('span');s.className='seg';items.forEach(it=>{const b=document.createElement('button');b.type='button';b.dataset.seg=it.value;b.className=it.value===active?'active':'';b.setAttribute('aria-pressed',it.value===active?'true':'false');b.innerHTML=(it.icon?`<svg class="ico"><use href="#i-${it.icon}"/></svg>`:'')+it.label;s.append(b)});s.dataset.value=active;const wrap=document.createElement('div');if(hint){const h=document.createElement('div');h.className='seg-hint';h.innerHTML=hint;wrap.append(s,h)}else wrap.append(s);return wrap}
function buildMergedOutput(blocks){return blocks.map(block=>String(block??'').trim()).filter(Boolean).join('\n\n')}
function mergeRowsHTML(){return docs.map(d=>`<label class=\"merge-row\"><input type=\"checkbox\" data-merge-check=\"${esc(d.id)}\" ${mergeSelection.has(d.id)?'checked':''}><b>${esc(d.title)}</b></label>`).join('')}
async function combineDocuments(ids,discard=false){const picked=[...new Set(ids)].filter(id=>docs.some(d=>d.id===id));if(picked.length<2){toast('Choose at least two documents to combine.');return}if(currentId&&!sharedView&&!await flushPendingSave())return;const content=buildMergedOutput(docs.filter(d=>picked.includes(d.id)).map(d=>d.content));const created=await createDocument(content,'Combined document');if(!created)return;if(discard){await deleteDocuments(picked);return}toast('Combined document created. Your source documents are unchanged.')}
function confirmMergeOriginals(ids,trigger){const anchor=trigger||$('#moreEditorActions');openPopover(anchor,`<div class=\"pop-title\">ORIGINAL DOCUMENTS</div><div class=\"pop-copy\" style=\"padding:6px 10px;color:var(--ink-2)\">Keep your source documents, or delete them after the combined draft is created.</div><button class=\"pop-item\" id=\"keepMergeOriginals\"><svg class=\"ico\"><use href=\"#i-check\"/></svg>Keep originals</button><button class=\"pop-item danger\" id=\"discardMergeOriginals\"><svg class=\"ico\"><use href=\"#i-trash\"/></svg>Discard originals</button>`,{force:true});$('#genericPopover').onclick=e=>{if(e.target.closest('#keepMergeOriginals')){closePopover(false);combineDocuments(ids,false)}else if(e.target.closest('#discardMergeOriginals')){closePopover(false);combineDocuments(ids,true)}}}
function mergeDialog(ids,trigger){if(ids!==undefined){confirmMergeOriginals(ids,trigger);return}if(docs.length<2){toast('Add or import another document to combine.');return}mergeSelection=new Set(docs.map(d=>d.id));openSheet({eyebrow:'COMBINE DOCUMENTS',title:'Choose documents',lead:'Choose what to bring together. Your source documents stay unchanged unless you choose to delete them.',body:`<div class=\"merge-sheet-list\" id=\"mergeRows\">${mergeRowsHTML()}</div>`,foot:`<button class=\"button subtle\" id=\"cancelMerge\">Cancel</button><button class=\"button primary\" id=\"createMerged\">Continue</button>`});$('#mergeRows').addEventListener('change',e=>{const box=e.target.closest('[data-merge-check]');if(box)box.checked?mergeSelection.add(box.dataset.mergeCheck):mergeSelection.delete(box.dataset.mergeCheck)});$('#cancelMerge').onclick=closeSheet;$('#createMerged').onclick=()=>{const picked=docs.filter(d=>mergeSelection.has(d.id)).map(d=>d.id);if(picked.length<2){toast('Choose at least two documents to combine.');return}closeSheet();confirmMergeOriginals(picked,trigger||$('#moreEditorActions'))}}
function zipStore(files){const encoder=new TextEncoder(),local=[],central=[],crcTable=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0}),u16=n=>[n&255,(n>>>8)&255],u32=n=>[n&255,(n>>>8)&255,(n>>>16)&255,(n>>>24)&255],now=new Date(),time=(now.getHours()<<11)|(now.getMinutes()<<5)|(Math.floor(now.getSeconds()/2)),date=((Math.max(1980,now.getFullYear())-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();let offset=0;const crc32=data=>{let c=0xffffffff;for(const b of data)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0};for(const file of files){const name=encoder.encode(file.name),data=encoder.encode(file.content),crc=crc32(data),localHeader=new Uint8Array([...u32(0x04034b50),...u16(20),...u16(0x800),...u16(0),...u16(time),...u16(date),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...name]);local.push(localHeader,data);const centralHeader=new Uint8Array([...u32(0x02014b50),...u16(20),...u16(20),...u16(0x800),...u16(0),...u16(time),...u16(date),...u32(crc),...u32(data.length),...u32(data.length),...u16(name.length),...u16(0),...u16(0),...u16(0),...u16(0),...u32(0),...u32(offset),...name]);central.push(centralHeader);offset+=localHeader.length+data.length}const centralSize=central.reduce((n,p)=>n+p.length,0),end=new Uint8Array([...u32(0x06054b50),...u16(0),...u16(0),...u16(files.length),...u16(files.length),...u32(centralSize),...u32(offset),...u16(0)]);return new Blob([...local,...central,end],{type:'application/zip'})}
function exportDoc(type,doc=docs.find(d=>d.id===currentId)){if(!doc){toast('Create or open a document first');return}const md=doc.content,title=doc.title||'document',base=title.replace(/[\\/:*?"<>|]/g,'-').trim()||'document';let data,mime,ext;if(type==='md'){data=md;mime='text/markdown';ext='md'}else if(type==='txt'){data=md.replace(/^#{1,6}\s+/gm,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[>*_~`]/g,'');mime='text/plain';ext='txt'}else if(type==='html'){data='<!doctype html><html lang="en"><meta charset="utf-8"><title>'+esc(title)+'</title><style>body{max-width:760px;margin:48px auto;padding:0 24px;font:16px/1.7 system-ui;color:#30342d}pre,code{background:#f2f2ed;padding:.15em .3em}pre{padding:14px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px 9px}</style><article>'+renderMD(md)+'</article></html>';mime='text/html';ext='html'}else if(type==='json'){data=JSON.stringify({title,content:md,blocks:toBlocks(md),updated:doc.updated},null,2);mime='application/json';ext='json'}else if(type==='csv'){const m=md.match(/\|(.+)\|\n\|[\s:|-]+\|\n((?:\|.*\|\n?)+)/);if(!m){toast('No Markdown table found to export');return}data=[m[1],...m[2].trim().split('\n').map(x=>x.replace(/^\||\|$/g,''))].map(r=>r.split('|').map(c=>'"'+c.trim().replace(/"/g,'""')+'"').join(',')).join('\r\n');mime='text/csv';ext='csv'}else if(type==='pdf'){const w=window.open('','_blank');if(!w){toast('Allow pop-ups to print this document');return}w.document.write('<!doctype html><meta charset="utf-8"><title>'+esc(title)+'</title><style>body{max-width:760px;margin:40px auto;font:14px/1.7 Arial;color:#222}pre{white-space:pre-wrap;background:#f4f4f4;padding:12px}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:6px}</style>'+renderMD(md)+'<script>onload=()=>setTimeout(()=>print(),300)<\/script>');w.document.close();return}download(data,base+'.'+ext,mime);toast(ext.toUpperCase()+' downloaded')}
function splitTableRow(line){let s=line.trim();if(s.startsWith('|'))s=s.slice(1);if(s.endsWith('|'))s=s.slice(0,-1);let cells=[],cell='',escaped=false;for(const ch of s){if(ch==='|'&&!escaped){cells.push(cell.trim());cell=''}else cell+=ch;if(ch==='\\'&&!escaped)escaped=true;else escaped=false}cells.push(cell.trim());return cells.map(c=>c.replace(/\\\|/g,'|'))}
function csvSafeCell(value){let cell=String(value??'');if(/^[\s\u0000-\u001f]*[=+\-@]/.test(cell))cell="'"+cell;return '"'+cell.replace(/"/g,'""')+'"'}
function markdownTableRows(md){const lines=md.split(/\r?\n/);for(let i=0;i<lines.length-1;i++){if(!lines[i].includes('|')||!lines[i+1].includes('|'))continue;const sep=splitTableRow(lines[i+1]);if(!sep.length||!sep.every(c=>/^:?-{3,}:?$/.test(c)))continue;const rows=[splitTableRow(lines[i])];for(let j=i+2;j<lines.length&&lines[j].includes('|');j++)rows.push(splitTableRow(lines[j]));return rows}return null}
function markdownPlain(md){const code=[];let s=md.replace(/```[^\n]*\n([\s\S]*?)```/g,(_,body)=>{code.push(body.replace(/\n+$/,''));return `\n\u0000${code.length-1}\u0000\n`});s=s.replace(/!?\[([^\]]*)\]\(([^)]+)\)/g,'$1').replace(/^#{1,6}[ \t]*/gm,'').replace(/^>[ \t]?/gm,'').replace(/^([ \t]*)([-+*]|\d+[.)])[ \t]+/gm,(_,indent,mark)=>indent+(/\d/.test(mark)?mark+' ':'• ')).replace(/^\|[\s:|-]+\|$/gm,'').replace(/^\|(.+)\|$/gm,(_,row)=>row.split('|').map(c=>c.trim()).join('  |  ')).replace(/<br\s*\/?\s*>/gi,'\n').replace(/<\/?(?:p|div|h[1-6]|li|ul|ol|blockquote|pre|section|article)\b[^>]*>/gi,'\n').replace(/<[^>]*>/g,'').replace(/\*\*(.+?)\*\*|__(.+?)__/g,'$1$2').replace(/\*(.+?)\*|_(.+?)_/g,'$1$2').replace(/~~(.+?)~~/g,'$1').replace(/`([^`]+)`/g,'$1').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n');s=s.replace(/\u0000(\d+)\u0000/g,(_,i)=>code[Number(i)]??'');return s.trim()+'\n'}
function safeFileBase(value){let name=String(value||'document').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'-').replace(/[. ]+$/g,'').trim().slice(0,120);if(!name||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name))name='document-'+(name||'file');return name}
const exportDocLegacy=exportDoc;
exportDoc=async function(type,doc=docs.find(d=>d.id===currentId)){if(!doc){toast('Create or open a document first');return}const base=safeFileBase(doc.title),title=doc.title||'document';if(type==='pdf'){toast('Preparing PDF…');try{const pdf=await window.createMarkDeskPdf(doc);download(pdf,base+'.pdf','application/pdf');toast('PDF downloaded')}catch(error){console.error(error);toast(error.message||'Could not create this PDF. Try exporting as HTML or Markdown.')}return}if(type==='md'){download(doc.content,base+'.md','text/markdown');toast('MD downloaded');return}if(type==='txt'){download(markdownPlain(doc.content),base+'.txt','text/plain');toast('TXT downloaded');return}if(type==='html'){const html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+'</title><style>body{max-width:760px;margin:48px auto;padding:0 24px;font:16px/1.7 system-ui;color:#30342d}pre,code{background:#f2f2ed;padding:.15em .3em}pre{padding:14px;overflow:auto}table{border-collapse:collapse;max-width:100%;overflow:auto}td,th{border:1px solid #ccc;padding:6px 9px}</style><article>'+renderMD(doc.content)+'</article></html>';download(html,base+'.html','text/html');toast('HTML downloaded');return}if(type==='json'){download(JSON.stringify({title,content:doc.content,blocks:toBlocks(doc.content),updated:doc.updated},null,2),base+'.json','application/json');toast('JSON downloaded');return}if(type==='csv'){const rows=markdownTableRows(doc.content);if(!rows){toast('No Markdown table found to export');return}const csv=rows.map(row=>row.map(csvSafeCell).join(',')).join('\r\n');download(csv,base+'.csv','text/csv');toast('CSV downloaded');return}toast('That export format is not available')};
function download(data,name,mime='text/plain'){const blob=data instanceof Blob?data:new Blob([data],{type:mime+';charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
function exportSelectedZip(){const items=[...selected].map(id=>docs.find(d=>d.id===id)).filter(Boolean);if(!items.length){toast('Select documents first');return}const used=new Set(),files=items.map(d=>{let base=(d.title||'document').replace(/[\\/:*?"<>|]/g,'-').trim()||'document',name=base+'.md',n=2;while(used.has(name.toLowerCase()))name=base+' ('+(n++)+').md';used.add(name.toLowerCase());return{name,content:d.content}});download(zipStore(files),'markdesk-documents.zip','application/zip');toast(`Downloaded ${files.length} Markdown file${files.length===1?'':'s'} as ZIP`)}
function toBlocks(md){return md.split(/\n{2,}/).filter(Boolean).map(x=>{let h=x.match(/^(#{1,6})\s+(.+)$/);if(h)return{type:'heading',level:h[1].length,text:h[2]};if(/^```/.test(x))return{type:'code',text:x.replace(/^```[^\n]*\n?|\n?```$/g,'')};if(/^[-*+]\s/m.test(x))return{type:'list',items:x.split('\n').map(y=>y.replace(/^\s*[-*+]\s+/,''))};if(/^\|/.test(x))return{type:'table',rows:x.split('\n').filter(y=>!/^\|[\s:|-]+\|$/.test(y)).map(y=>y.replace(/^\||\|$/g,'').split('|').map(c=>c.trim()))};return{type:'paragraph',text:x}})}
function clipboardCopy(text,msg='Copied'){navigator.clipboard?.writeText(text).then(()=>toast(msg)).catch(()=>fallbackCopy(text,msg))||fallbackCopy(text,msg)}function fallbackCopy(text,msg){const t=document.createElement('textarea');t.value=text;t.style.position='fixed';t.style.opacity='0';document.body.append(t);t.select();try{if(document.execCommand('copy'))toast(msg);else toast('Copy failed; select the text manually')}catch{toast('Copy failed; select the text manually')}t.remove()}
function beginImport(mode='combine'){importMode=mode;$('#fileInput').click()}
function showURLImport(mode='combine'){
  openSheet({eyebrow:'IMPORT A FILE',title:'Bring in a file by URL',lead:'Paste a direct-download link to a public file. The host must allow browser access (CORS). Maximum file size: 20 MB.',body:'<form id="urlImportForm" class="url-import-form"><label for="importUrl">Direct-download URL</label><input id="importUrl" type="url" inputmode="url" autocomplete="url" placeholder="https://example.com/notes.md" required><p id="urlImportStatus" role="status">Works with Markdown, text, HTML, CSV, JSON, DOCX, XLSX, and RTF files.</p></form>',foot:'<button class="button subtle" id="cancelUrlImport" type="button">Cancel</button><button class="button primary" id="urlImportBtn" type="submit" form="urlImportForm">Import file</button>'});
  const input=$('#importUrl'),submit=$('#urlImportBtn'),status=$('#urlImportStatus'),form=$('#urlImportForm');$('#cancelUrlImport').onclick=closeSheet;
  form.onsubmit=async e=>{e.preventDefault();const raw=input.value.trim();let url;try{url=new URL(raw);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error()}catch{status.textContent='Enter a valid public HTTP or HTTPS file link.';input.focus();return}
    submit.disabled=true;input.disabled=true;submit.textContent='Fetching…';status.textContent='Connecting to the file…';const controller=new AbortController();activeURLImportController=controller;const timeout=setTimeout(()=>controller.abort(),30000);
    try{const response=await fetch(url.href,{mode:'cors',credentials:'omit',signal:controller.signal,redirect:'follow'});if(!response.ok)throw Error(`The link returned ${response.status}.`);const maxBytes=20*1024*1024,declared=Number(response.headers.get('content-length')||0);if(declared>maxBytes)throw Error('This file is larger than the 20 MB limit.');const chunks=[];let total=0;if(response.body){const reader=response.body.getReader();while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>maxBytes){await reader.cancel();throw Error('This file is larger than the 20 MB limit.')}chunks.push(value)}}const blob=new Blob(chunks,{type:response.headers.get('content-type')||'application/octet-stream'});let filename='';const disposition=response.headers.get('content-disposition')||'',encoded=disposition.match(/filename\*=UTF-8''([^;]+)/i),quoted=disposition.match(/filename="?([^";]+)"?/i);try{filename=encoded?decodeURIComponent(encoded[1]):quoted?.[1]||''}catch{}if(!filename)filename=decodeURIComponent(new URL(response.url||url.href).pathname.split('/').pop()||'');if(!filename||!filename.includes('.')){const mime=blob.type.toLowerCase();const ext=mime.includes('markdown')?'.md':mime.includes('html')?'.html':mime.includes('csv')?'.csv':mime.includes('json')?'.json':mime.includes('wordprocessingml')?'.docx':mime.includes('spreadsheetml')?'.xlsx':mime.includes('rtf')?'.rtf':'.txt';filename=(filename||'imported-file')+ext}const ext=filename.split('.').pop().toLowerCase();if(!/^(markdown|md|txt|html?|csv|tsv|json|docx|xlsx|rtf)$/.test(ext))throw Error('That file type is not supported. Use Markdown, text, HTML, CSV, JSON, DOCX, XLSX, or RTF.');activeURLImportController=null;closeSheet();const file=new File([blob],filename,{type:blob.type});await readFiles([file],mode)}catch(error){if(!document.querySelector('#sheetWrap:not(.hidden)'))return;status.textContent=error.name==='AbortError'?'The request timed out. Try a smaller file or a faster link.':error instanceof TypeError?'The website blocked direct access. Use a public direct-download link that allows cross-origin access, or choose the file from your device.':error.message||'Could not fetch that file.';submit.disabled=false;input.disabled=false;submit.textContent='Try again';input.focus()}finally{clearTimeout(timeout);if(activeURLImportController===controller)activeURLImportController=null}
  };
  requestAnimationFrame(()=>input.focus());
}
async function readFiles(files,mode=importMode){
  const destinationMode=mode,targetId=currentId,list=[...files],maxFile=20*1024*1024,maxBatch=50*1024*1024;importMode='combine';
  if(list.length>50){toast('Choose up to 50 files at a time.');return}
  const batchSize=list.reduce((sum,file)=>sum+(Number(file.size)||0),0);if(batchSize>maxBatch){toast('This selection is larger than the 50 MB total import limit. Choose fewer or smaller files.');return}
  const imports=[];let importedBytes=0;
  for(const f of list){
    if((Number(f.size)||0)>maxFile){toast(`Could not import ${f.name}: files must be 20 MB or smaller.`);continue}
    const ext=f.name.split('.').pop().toLowerCase(),title=f.name.replace(/\.(markdown|md|txt|html?|csv|tsv|json|docx|xlsx|rtf|pdf|doc|xls)$/i,'');
    try{
      let text,content;
      if(ext==='pdf'||ext==='doc'||ext==='xls'){toast(`${ext.toUpperCase()} text extraction is not available in this local build. Convert it to DOCX, XLSX, CSV, or text first.`);continue}
      if(!/^(markdown|md|txt|html?|csv|tsv|json|docx|xlsx|rtf)$/.test(ext)){toast(`Could not import ${f.name}: this file type is not supported.`);continue}
      if(ext==='docx')content=docxToMarkdown(await zipEntry(f,'word/document.xml'));
      else if(ext==='xlsx')content=await xlsxToMarkdown(f);
      else{
        text=(await f.text()).replace(/^\uFEFF/,'');
        if(ext==='html'||ext==='htm')content=htmlToMD(text);
        else if(ext==='csv')content=csvToMD(text);
        else if(ext==='tsv')content=csvToMD(text,'\t');
        else if(ext==='json'){try{content=jsonToMarkdown(JSON.parse(text))}catch{content=text}}
        else if(ext==='rtf')content=text.replace(/\\par[d]?/g,'\n\n').replace(/\\'[0-9a-f]{2}/gi,'').replace(/\\[a-z]+-?\d* ?|[{}]/gi,'').replace(/\n{3,}/g,'\n\n').trim();
        else content=text;
      }
      content=normalize(content||'');
      const contentBytes=utf8ByteLength(content,20*1024*1024);
      if(contentBytes>20*1024*1024)throw Error('Converted content is larger than the 20 MB per-file limit.');
      if(importedBytes+contentBytes>40*1024*1024)throw Error('Converted selection is larger than the 40 MB total limit. Choose fewer files.');
      if(content.trim()){imports.push({title,content});importedBytes+=contentBytes}
    }catch(e){toast(`Could not import ${f.name}: ${e.message}`)}
  }
  if(!imports.length)return
  if(destinationMode==='append'&&targetId){
    if(currentId!==targetId){toast('Files were read, but were not added because you switched documents. Reopen the original document and import them again.');return}
    const d=docs.find(x=>x.id===currentId);
    if(d){
      const base=editor.value;
      undoStack.push(base);if(undoStack.length>30)undoStack.shift();redoStack=[];
      const addition=imports.map(x=>x.content.trim()).filter(Boolean).join('\n\n');
      editor.value=[base.trim(),addition].filter(Boolean).join('\n\n---\n\n');d.content=editor.value;renderPreview();markEdit();
      toast(`Added ${imports.length} file${imports.length===1?'':'s'} to this document`);
    }
  }else{
    const content=imports.map(x=>x.content.trim()).filter(Boolean).join('\n\n');
    const created=await createDocument(content,imports.length===1?imports[0].title:'Combined import');
    if(!created)return
    toast(`Imported ${imports.length} file${imports.length===1?'':'s'} into one document`);
  }
}
async function capture(text,html=''){const value=normalize(detectAndConvert(text,html));if(!value.trim()){toast('Paste or drop some content first');return}await createDocument(value,'Untitled document')}
function insertTextAtSelection(field,text){const start=field.selectionStart??field.value.length,end=field.selectionEnd??start;field.setRangeText(text,start,end,'end');field.dispatchEvent(new Event('input',{bubbles:true}))}
function showDeleteConfirmation(ids){const unique=[...new Set(ids)].filter(id=>docs.some(d=>d.id===id)),box=$('#bulkDeleteConfirm');if(!unique.length){toast('Select documents to delete');return}box.innerHTML=`<span>Delete ${unique.length} selected document${unique.length===1?'':'s'}?</span><button class=\"button subtle\" id=\"cancelBulkDelete\">Keep documents</button><button class=\"button danger\" id=\"confirmBulkDelete\">Delete selected</button>`;box.classList.remove('hidden');$('#cancelBulkDelete').onclick=()=>box.classList.add('hidden');$('#confirmBulkDelete').onclick=()=>deleteDocuments(unique)}
function showDeleteCollectionsConfirmation(ids){const unique=[...new Set(ids)].filter(id=>collections.some(c=>c.id===id)),box=$('#bulkDeleteConfirm');if(!unique.length){toast('Select collections to delete');return}const affected=docs.filter(d=>unique.includes(d.collectionId)).length;box.innerHTML=`<span>Delete ${unique.length} selected collection${unique.length===1?'':'s'}? ${affected?`${affected} document${affected===1?'':'s'} will stay in your library, unfiled.`:'Your documents will stay in your library.'}</span><button class=\"button subtle\" id=\"cancelBulkDelete\">Keep collections</button><button class=\"button danger\" id=\"confirmBulkDelete\">Delete selected</button>`;box.classList.remove('hidden');$('#cancelBulkDelete').onclick=()=>box.classList.add('hidden');$('#confirmBulkDelete').onclick=()=>deleteCollections(unique)}
function showSidebarCollectionDeleteConfirmation(id,trigger){const collection=collections.find(c=>c.id===id);if(!collection)return;const affected=docs.filter(d=>d.collectionId===id).length;openPopover(trigger,`<div class="pop-title">DELETE COLLECTION</div><div class="pop-copy" style="padding:6px 10px;color:var(--ink-2)">Delete ${esc(collection.name)}? ${affected?`${affected} document${affected===1?'':'s'} will stay in your library, unfiled.`:'Your documents will stay in your library.'}</div><div class="modal-actions"><button class="button subtle" id="cancelSidebarCollectionDelete">Cancel</button><button class="button danger" id="confirmSidebarCollectionDelete">Delete collection</button></div>`,{force:true});$('#genericPopover').onclick=()=>{};$('#cancelSidebarCollectionDelete').onclick=()=>closePopover();$('#confirmSidebarCollectionDelete').onclick=async()=>{closePopover(false);await deleteCollections([id])}}

async function deleteCollections(ids){
  const removed=collections.filter(collection=>ids.includes(collection.id));if(!removed.length)return;
  let affected=[];
  if(currentId&&docs.some(doc=>ids.includes(doc.collectionId)&&doc.id===currentId)&&!await flushPendingSave())return;
  try{
    await request([STORE,CSTORE],'readwrite',stores=>{
      const all=stores[STORE].getAll();
      all.onsuccess=()=>{
        affected=(all.result||[]).filter(doc=>ids.includes(doc.collectionId));
        affected.forEach(doc=>stores[STORE].put({...doc,collectionId:null,updated:nextUpdated(doc.updated)}));
        removed.forEach(collection=>stores[CSTORE].delete(collection.id));
      };
      return all;
    });
  }catch(error){toast(storageErrorMessage(error,'delete collections'));return}
  const affectedIds=affected.map(doc=>doc.id);
  removed.forEach(collection=>selectedCollections.delete(collection.id));$('#bulkDeleteConfirm').classList.add('hidden');
  await loadAll();if(activeView==='collections')renderLibrary('collections');
  toastAction(`Deleted ${removed.length} collection${removed.length===1?'':'s'} · documents kept`,'Undo',async()=>{
    if(currentId&&affectedIds.includes(currentId)&&!await flushPendingSave())return;
    try{
      await request([STORE,CSTORE],'readwrite',stores=>{
        removed.forEach(collection=>stores[CSTORE].put(collection));
        const all=stores[STORE].getAll();
        all.onsuccess=()=>{
          const previous=new Map(affected.map(doc=>[doc.id,doc.collectionId]));
          for(const doc of all.result||[])if(previous.has(doc.id)&&doc.collectionId==null)stores[STORE].put({...doc,collectionId:previous.get(doc.id),updated:nextUpdated(doc.updated)});
        };
        return all;
      });
      await loadAll();if(activeView==='collections')renderLibrary('collections');
    }catch(error){toast(storageErrorMessage(error,'restore the collections'))}
  });
}
async function deleteDocuments(ids){
  const unique=[...new Set(ids)],previousCurrent=currentId;
  if(previousCurrent&&unique.includes(previousCurrent)){
    const live=docs.find(d=>d.id===previousCurrent);
    if(live){live.content=editor.value;live.title=$('#docTitle').value.trim()||live.title;live.updated=Date.now()}
    clearTimeout(timer);timer=null;
  }
  const removed=docs.filter(d=>unique.includes(d.id)).map(d=>({...d}));
  if(!removed.length)return;
  try{await request(STORE,'readwrite',s=>unique.forEach(id=>s.delete(id)))}catch(error){toast(storageErrorMessage(error,'delete the selected documents'));return}
  unique.forEach(id=>selected.delete(id));$('#bulkDeleteConfirm').classList.add('hidden');
  if(unique.includes(currentId))currentId=null;
  try{await loadAll()}catch(error){toast('Documents were deleted, but the library could not refresh. Reload to verify.');console.error(error)}
  if(activeView==='workspace'&&!currentId)showView('workspace');else if(activeView==='documents'||activeView==='collections')renderLibrary(activeView);
  toastAction(`Deleted ${removed.length} document${removed.length===1?'':'s'}`,'Undo',async()=>{
    try{await request(STORE,'readwrite',s=>removed.forEach(d=>s.put(d)));await loadAll();if(previousCurrent&&removed.some(d=>d.id===previousCurrent))await openDoc(previousCurrent);else if(activeView==='documents'||activeView==='collections')renderLibrary(activeView);toast(`${removed.length} document${removed.length===1?'':'s'} restored`)}catch(error){toast(storageErrorMessage(error,'restore the deleted documents'))}
  })
}
function collectionDialog(id=null,trigger){
  const collection=id?collections.find(c => c.id===id):null;
  const anchor=trigger||$('#newCollectionSidebar')||$('#newCollection');
  const nameValue=collection?.name||'';
  openPopover(anchor,`<div class="pop-title">${collection?'RENAME':'NEW'} COLLECTION</div>`+
    `<div style="padding:4px 8px 8px">
      <label class="field-label" for="collectionNameInput" style="margin-top:0">Collection name</label>
      <input id="collectionNameInput" class="modal-input" maxlength="60" value="${esc(nameValue)}" ${!collection ? 'placeholder="Enter collection name…" style="opacity:0.6"' : ''}>
      <div class="modal-actions">
        <button class="button subtle" id="cancelCollection">Cancel</button>
        <button class="button primary" id="saveCollection">${collection?'Save name':'Create collection'}</button>
      </div>
    </div>`);
  const input=$('#collectionNameInput');
  const oldName=collection?.name;
  if(!collection)input.focus();
  if(collection && input.value)input.select();
  $('#cancelCollection').onclick=closePopover;
  $('#saveCollection').onclick=async()=>{
    const name=input.value.trim()||'New collection';
    if(!input.value.trim() && !collection){toast('Please enter a collection name');return}
    if(currentId&&!sharedView&&!await flushPendingSave())return;
    let changed=collection,filedDoc=null,previousDoc=null;
    try{
      if(collection){changed={...collection,name};await request(CSTORE,'readwrite',s=>s.put(changed))}
      else{
        changed={id:uid(),name};
        const current=activeView==='workspace'&&currentId?docs.find(x=>x.id===currentId):null;
        if(current&&!current.collectionId){previousDoc=documentSnapshot(current);filedDoc={...previousDoc,collectionId:changed.id,updated:Date.now()}}
        await request(filedDoc?[STORE,CSTORE]:CSTORE,'readwrite',stores=>{if(filedDoc)stores[STORE].put(filedDoc);(filedDoc?stores[CSTORE]:stores).add(changed)})
      }
    }catch(error){toast(storageErrorMessage(error,collection?'rename the collection':'create the collection'));return}
    closePopover();await loadAll();if(activeView==='documents'||activeView==='collections')renderLibrary('collections');
    toastAction(collection?`Renamed collection to ${name}`:`Created collection ${name}`,'Undo',async()=>{
      try{
        if(collection){await request(CSTORE,'readwrite',s=>s.put({...collection,name:oldName}))}
        else{let restore=null;if(filedDoc){if(currentId&&currentId===filedDoc.id&&!sharedView&&!await flushPendingSave())return;const latest=docs.find(d=>d.id===filedDoc.id)||previousDoc;restore={...documentSnapshot(latest),collectionId:previousDoc.collectionId}}await request(restore?[STORE,CSTORE]:CSTORE,'readwrite',stores=>{if(restore)stores[STORE].put(restore);(restore?stores[CSTORE]:stores).delete(changed.id)})}
        await loadAll();if(activeView==='documents'||activeView==='collections')renderLibrary('collections')
      }catch(error){toast(storageErrorMessage(error,'undo the collection change'))}
    });
  };
  input.onkeydown=e=>{if(e.key==='Enter')$('#saveCollection').click()};
}
function startCollectionRename(colId,trigger){
  const c=collections.find(x=>x.id===colId);if(!c)return;
  const span=$$('[data-col-rename-target]').find(element=>element.dataset.colRenameTarget===colId)?.closest('.doc-group-label');
  if(!span)return;
  const nameSpan=span.querySelector('.col-name');
  const orig=c.name;
  nameSpan.innerHTML=`<div class="col-rename-wrap"><input class="col-rename-input" id="colRenameInput" value="${esc(orig)}" maxlength="60"></div>`;
  const input=$('#colRenameInput');input.focus();input.select();
  let committed=false;
  const commit=async()=>{
    if(committed)return;committed=true;
    const val=input.value.trim()||orig;
    try{await request(CSTORE,'readwrite',s=>s.put({...c,name:val}));c.name=val;await loadAll();toastAction(`Renamed collection to ${val}`,'Undo',async()=>{try{await request(CSTORE,'readwrite',s=>s.put({...c,name:orig}));c.name=orig;await loadAll()}catch(error){toast(storageErrorMessage(error,'undo the collection rename'))}})}catch(error){c.name=orig;renderSidebar();toast(storageErrorMessage(error,'rename the collection'))}
  };
  input.onblur=commit;
  input.onkeydown=e=>{if(e.key==='Enter'){input.onblur=null;commit()}else if(e.key==='Escape'){input.onblur=null;renderSidebar()}};
}
function addDocumentsToCollection(colId,trigger){
  const c=collections.find(x=>x.id===colId);if(!c)return;
  const unfiled=docs.filter(x=>!x.collectionId);
  const items=unfiled.map(d=>`<button class="pop-item" data-move-doc="${esc(d.id)}"><svg class="ico"><use href="#i-file"/></svg><div class="pop-label"><b>${esc(d.title)}</b><small>Unfiled document</small></div></button>`).join('');
  openPopover(trigger,`<div class="pop-title">ADD TO ${esc(c.name).toUpperCase()}</div><button class="pop-item" id="colNewBlankDoc"><svg class="ico"><use href="#i-plus"/></svg><div class="pop-label"><b>New blank document</b><small>Created directly in this collection</small></div></button>`+(items?'<div class="pop-divider"></div>'+items:''),{force:true});
  $('#genericPopover').onclick=async e=>{
    if(e.target.closest('#colNewBlankDoc')){
      closePopover();
      const id=await createDocument('', 'Untitled document', {collectionId:colId});
      if(!id)return;
      const d=docs.find(x=>x.id===id);if(!d)return;
      toastAction(`Created document in ${c.name}`,'Undo',async()=>{d.collectionId=null;await persist(d)});
      return;
    }
    const moveBtn=e.target.closest('[data-move-doc]');
    if(moveBtn){
      const did=moveBtn.dataset.moveDoc;
      const d=docs.find(x=>x.id===did);
      if(d){
        d.collectionId=colId;await persist(d);closePopover();
        toastAction(`Moved ${d.title} to ${c.name}`,'Undo',async()=>{d.collectionId=null;await persist(d)});
      }
    }
  };
}
function extractLinkTargets(md){return [...new Set([...md.matchAll(/!?\[[^\]]*\]\((<[^>]+>|(?:[^\s()]|\([^)]*\))+)(?:\s+"[^"]*")?\)/g)].map(m=>m[1].replace(/^<|>$/g,'')))]}
function toolAction(name){const md=editor.value;if(!md.trim()){toast('Paste or write some content first');return}if(name==='copy'){clipboardCopy(md,'Markdown copied');return}if(name==='toc'){const t=toc(md);if(!t){toast('Add headings to generate a table of contents');return}openSheet({eyebrow:'TABLE OF CONTENTS',title:'Your outline',lead:'Copy it into your document or insert it at the top.',body:`<textarea id="resultText">${esc(t)}</textarea>`,foot:'<button class="button subtle" id="copyResult">Copy</button><button class="button primary" id="insertResult">Insert at top</button>'});$('#copyResult').onclick=()=>clipboardCopy(t,'Table of contents copied');$('#insertResult').onclick=()=>{undoStack.push(editor.value);redoStack=[];editor.value=t+'\n\n'+editor.value;renderPreview();markEdit();closeSheet()}}else if(name==='links'){const links=extractLinkTargets(md);openSheet({eyebrow:'LINKS IN THIS DOCUMENT',title:`${links.length} ${links.length===1?'link':'links'}`,lead:'Copy or edit the extracted references.',body:`<textarea id="resultText">${esc(links.join('\n'))}</textarea>`,foot:'<button class="button subtle" id="copyResult">Copy links</button><button class="button primary" id="doneSheet">Done</button>'});$('#copyResult').onclick=()=>clipboardCopy(links.join('\n'),'Links copied');$('#doneSheet').onclick=closeSheet}else if(name==='validate')validate();else if(name==='table'){const t=csvToMD(md);if(!t){toast('No CSV or tab-separated rows found');return}undoStack.push(editor.value);redoStack=[];editor.value=t;renderPreview();markEdit();toast('Table converted to Markdown')}else if(name==='merge')mergeDialog(undefined,$('#moreEditorActions'))}
function startNewDocument(trigger){const anchor=trigger||$('#newDoc');const activeCol=(activeView==='documents'&&$('#collectionFilter')?.value&&$('#collectionFilter').value!=='all')?$('#collectionFilter').value:null;const ctxCol=collections.find(c=>c.id===activeCol);openPopover(anchor,`<div class="pop-title">NEW DOCUMENT</div><button class="pop-item" id="blankDoc"><svg class="ico"><use href="#i-plus"/></svg><div class="pop-label"><b>Blank page</b><small>${ctxCol?esc(ctxCol.name)+': files under this collection':'Start from scratch'}</small></div></button><button class="pop-item" id="importDoc"><svg class="ico"><use href="#i-upload"/></svg><div class="pop-label"><b>Import files</b><small>Combine files into one document</small></div></button><button class="pop-item" id="importUrlDoc"><svg class="ico"><use href="#i-link"/></svg><div class="pop-label"><b>Import from URL</b><small>Use a public direct-download link</small></div></button>`);$('#blankDoc').onclick=async()=>{closePopover();const id=await createDocument('','Untitled document',activeCol?{collectionId:activeCol}:{});if(id&&activeCol)toast('Created in '+(ctxCol?.name||'collection'))};$('#importDoc').onclick=()=>{closePopover();beginImport('combine')};$('#importUrlDoc').onclick=()=>{closePopover();showURLImport('combine')}}
function insertAtCursor(text){const a=editor.selectionStart??editor.value.length,b=editor.selectionEnd??a;undoStack.push(editor.value);if(undoStack.length>30)undoStack.shift();redoStack=[];editor.value=editor.value.slice(0,a)+text+editor.value.slice(b);const p=a+text.length;editor.focus();editor.setSelectionRange(p,p);renderPreview();markEdit()}
// Wiring
$('#newDoc').onclick=e=>startNewDocument(e.currentTarget);
$('#libraryNew').onclick=e=>startNewDocument(e.currentTarget);
$('#journeyBack').onclick=()=>{if(!navigationStack.length)return;if(history.state?.markdeskRoute)history.back();else restoreNavigation()};
window.addEventListener('popstate',()=>{if(navigationStack.length)restoreNavigation().catch(error=>{console.error(error);toast('Could not restore the previous view.')})});
async function handleHashNavigation(){const hash=location.hash;try{if(hash.startsWith('#share=')){if(currentId&&!sharedView&&!await flushPendingSave())return;await openSharedPreview(decodeURIComponent(hash.slice(7)),'portable')}else if(hash.startsWith('#doc=')){if(currentId&&!sharedView&&!await flushPendingSave())return;if(sharedView)exitSharedView();await openSharedPreview(decodeURIComponent(hash.slice(5)),'local')}else if(sharedView)exitSharedView()}catch(error){console.error('Could not open shared preview after URL change',error);toast('Could not open this preview link')}}
window.addEventListener('hashchange',()=>{handleHashNavigation()});
$('#backHome').onclick=navigateHome;
$('#undoBtn').onclick=undoEditor;$('#redoBtn').onclick=redoEditor;
$('#startEditing').onclick=()=>capture($('#captureInput').value);
$('#captureInput').addEventListener('paste',e=>{const html=e.clipboardData?.getData('text/html')||'',text=e.clipboardData?.getData('text/plain')||'';if(html&&/<(?:h[1-6]|p|ul|ol|table|blockquote|pre|strong|a)\b/i.test(html)){e.preventDefault();insertTextAtSelection($('#captureInput'),detectAndConvert(text,html));toast('Rich content converted')}});
$('#captureInput').addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter')capture(e.target.value)});
editor.addEventListener('input',()=>{if(currentId){undoStack.push(savedState);if(undoStack.length>30)undoStack.shift();redoStack=[];savedState=editor.value}renderPreview();markEdit()});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushPendingSave()});window.addEventListener('pagehide',()=>{flushPendingSave()});window.addEventListener('beforeunload',event=>{if(currentId&&!sharedView&&$('#dirtyDot').classList.contains('on')){event.preventDefault();event.returnValue=''}});
let syncingScroll=false;$('#preview').addEventListener('scroll',()=>{if(syncingScroll)return;syncingScroll=true;const p=$('#preview'),ratio=p.scrollTop/Math.max(1,p.scrollHeight-p.clientHeight);const e=editor;e.scrollTop=ratio*(e.scrollHeight-e.clientHeight);requestAnimationFrame(()=>syncingScroll=false)});editor.addEventListener('scroll',()=>{if(syncingScroll)return;syncingScroll=true;const ratio=editor.scrollTop/Math.max(1,editor.scrollHeight-editor.clientHeight);const p=$('#preview');p.scrollTop=ratio*(p.scrollHeight-p.clientHeight);requestAnimationFrame(()=>syncingScroll=false)});
editor.addEventListener('paste',e=>{const html=e.clipboardData?.getData('text/html')||'';if(!html||!/<(?:h[1-6]|p|ul|ol|table|blockquote|pre|strong|a)\b/i.test(html))return;const text=e.clipboardData?.getData('text/plain')||'',markdown=detectAndConvert(text,html);if(markdown&&markdown!==text){e.preventDefault();insertAtCursor(markdown);toast('Rich content converted')}});
$('#docTitle').addEventListener('input',()=>{if(currentId)markEdit()});
$('#docTitle').addEventListener('blur',()=>{const d=docs.find(x=>x.id===currentId);if(d){d.title=$('#docTitle').value.trim()||'Untitled document';$('#docTitle').value=d.title;$('#crumbTitle').textContent=d.title;flushPendingSave(currentId)}});
$('#docList').addEventListener('click',e=>{
  if(suppressSidebarClick){e.preventDefault();e.stopImmediatePropagation();suppressSidebarClick=false;return}
  const colToggle=e.target.closest('[data-col-toggle]');if(colToggle&&!e.target.closest('.col-rename-input')){toggleSidebarCollection(colToggle.dataset.colToggle);return}
  const menu=e.target.closest('[data-doc-menu]');if(menu){e.stopPropagation();showDocMenu(menu.dataset.docMenu,menu);return}
  const deleteCol=e.target.closest('[data-col-delete]');if(deleteCol){e.stopPropagation();showSidebarCollectionDeleteConfirmation(deleteCol.dataset.colDelete,deleteCol);return}
  const addCol=e.target.closest('[data-col-add]');if(addCol){e.stopPropagation();addDocumentsToCollection(addCol.dataset.colAdd,addCol);return}
  const renCol=e.target.closest('[data-col-rename]');if(renCol){e.stopPropagation();startCollectionRename(renCol.dataset.colRename,renCol);return}
  if(e.target.closest('[data-doc-drag-handle]'))return;
  const row=e.target.closest('[data-id]');if(row)openDoc(row.dataset.id)
});
$('#docList').addEventListener('keydown',e=>{const toggle=e.target.closest('[data-col-toggle]');if(toggle&&!e.target.closest('.col-rename-input')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();toggleSidebarCollection(toggle.dataset.colToggle)}});
$('#recentGrid').addEventListener('click',e=>{const row=e.target.closest('[data-id]');if(row)openDoc(row.dataset.id)});
$('#recentGrid').addEventListener('keydown',e=>{const row=e.target.closest('[data-id][role="button"]');if(row&&(e.key==='Enter'||e.key===' ')){e.preventDefault();openDoc(row.dataset.id)}});
$$('.nav-item[data-view]').forEach(b=>b.onclick=async()=>{if(b.dataset.view==='workspace'){if(!await navigateHome())return}else{if(currentId&&!sharedView&&!await flushPendingSave())return;if(sharedView)exitSharedView();showView(b.dataset.view)}$('#sidebar').classList.remove('open');document.querySelector('.mobile-scrim')?.classList.remove('show')});
$('#seeAll').onclick=async()=>{if(!currentId||sharedView||await flushPendingSave())showView('documents')};

$('#moreEditorActions').onclick=()=>{const m=$('#editorActionsMenu'),r=$('#moreEditorActions').getBoundingClientRect();m.style.top=Math.min(innerHeight-280,r.bottom+6)+'px';m.style.right=Math.max(12,innerWidth-r.right)+'px';m.classList.toggle('hidden')};
$('#editorActionsMenu').onclick=e=>{const action=e.target.closest('[data-editor-action]')?.dataset.editorAction;if(!action)return;$('#editorActionsMenu').classList.add('hidden');if(action==='import')beginImport('append');else toolAction(action)};
$('#copyRendered').onclick=()=>clipboardCopy($('#preview').innerText,'Formatted text copied');
$('#exportOpen').onclick=()=>$('#exportMenu').classList.toggle('hidden');
$('#exportMenu').onclick=async e=>{const b=e.target.closest('[data-export]');if(!b)return;$('#exportMenu').classList.add('hidden');if(currentId&&!sharedView&&!await flushPendingSave())return;await exportDoc(b.dataset.export)};
document.addEventListener('click',e=>{if(!e.target.closest('#exportOpen,#exportMenu'))$('#exportMenu').classList.add('hidden');if(!e.target.closest('#moreEditorActions,#editorActionsMenu'))$('#editorActionsMenu').classList.add('hidden');if(popTrigger&&!e.target.closest('#genericPopover,#moveToPopover')&&e.target!==popTrigger&&!popTrigger.contains(e.target))closePopover(false)});
$('#findBtn').onclick=()=>{$('#findbar').classList.toggle('hidden');if(!$('#findbar').classList.contains('hidden'))$('#findInput').focus()};$('#findClose').onclick=()=>{$('#findbar').classList.add('hidden');editor.focus()};
function findMatches(q){const src=editor.value;if(!q)return[];const i0=src.toLowerCase().indexOf(q.toLowerCase());if(i0<0)return[];const matches=[];let i=i0;while(i>=0){matches.push(i);i=src.toLowerCase().indexOf(q.toLowerCase(),i+1)}return matches}
let matchIdx=-1;
function findNext(){const q=$('#findInput').value;if(!q){$('#findInfo').textContent='Type to find in this document';return}const matches=findMatches(q);if(!matches.length){editor.focus();$('#findInfo').textContent='No matches';return}const cur=editor.selectionStart;if(matches.indexOf(cur)>=0)matchIdx=(matches.indexOf(cur)+1)%matches.length;else matchIdx=(matchIdx+1)%matches.length;editor.focus();gotoEditorPos(matches[matchIdx],matches[matchIdx]+q.length);$('#findInfo').textContent=`${matchIdx+1} of ${matches.length}`}
function findPrevious(){const q=$('#findInput').value;if(!q)return;const matches=findMatches(q);if(!matches.length)return;matchIdx=matchIdx-1;if(matchIdx<0)matchIdx=matches.length-1;editor.focus();gotoEditorPos(matches[matchIdx],matches[matchIdx]+q.length);$('#findInfo').textContent=`${matchIdx+1} of ${matches.length}`}
$('#findInput').oninput=()=>{matchIdx=-1;const q=$('#findInput').value;if(!q){$('#findInfo').textContent='Type to find in this document';return}findNext()};
$('#findInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();findNext()}});
$('#formatBtn').onclick=format;
$('#findPrev').onclick=findPrevious;
$('#findNext').onclick=findNext;
$('#replaceBtn').onclick=()=>{const q=$('#findInput').value;if(!q)return;if(sharedView){toast('This snapshot is read-only. Make a copy to edit it.');return}undoStack.push(editor.value);redoStack=[];editor.value=editor.value.split(q).join($('#replaceInput').value);matchIdx=-1;renderPreview();markEdit();toast('Replacement complete')};
$('#addFiles').onclick=e=>{openPopover(e.currentTarget,'<div class="pop-title">ADD TO THIS DOCUMENT</div><button class="pop-item" id="addLocalFiles"><svg class="ico"><use href="#i-upload"/></svg><div class="pop-label"><b>Choose files</b><small>From this device</small></div></button><button class="pop-item" id="addUrlFile"><svg class="ico"><use href="#i-link"/></svg><div class="pop-label"><b>Import from URL</b><small>Public direct-download link</small></div></button>');$('#addLocalFiles').onclick=()=>{closePopover();beginImport('append')};$('#addUrlFile').onclick=()=>{closePopover();showURLImport('append')}};
$('#fileInput').onchange=e=>{readFiles([...e.target.files]);e.target.value=''};
for(const zone of [$('#dropZone'),$('.editor-pane')]){zone.addEventListener('dragover',e=>{e.preventDefault();zone.classList.add('dragging')});zone.addEventListener('dragleave',()=>zone.classList.remove('dragging'));zone.addEventListener('drop',e=>{e.preventDefault();zone.classList.remove('dragging');if(e.dataTransfer.files.length){readFiles([...e.dataTransfer.files],zone===$('.editor-pane')?'append':'combine');return}const html=e.dataTransfer.getData('text/html'),text=e.dataTransfer.getData('text/plain');if(zone===$('#dropZone'))capture(text,html);else insertAtCursor(detectAndConvert(text,html))})}
$('#importAction').onclick=()=>beginImport('combine');
$('#importUrlAction').onclick=()=>showURLImport('combine');
$('#mergeAction').onclick=()=>mergeDialog(undefined,$('#mergeAction'));
$('#bulkMerge').onclick=()=>mergeDialog([...selected],$('#bulkMerge'));
$('#librarySearch').oninput=()=>activeView==='collections'?renderLibrary('collections'):filterLibrary();$('#collectionFilter').onchange=filterLibrary;
$('#libraryList').addEventListener('keydown',e=>{const target=e.target.closest('.row-title[role="button"]');if(target&&(e.key==='Enter'||e.key===' ')){e.preventDefault();target.click()}});
$('#libraryList').addEventListener('change',e=>{const box=e.target;if(box.dataset.select){box.checked?selected.add(box.dataset.select):selected.delete(box.dataset.select);updateSelectionStatus()}else if(box.dataset.selectCol){box.checked?selectedCollections.add(box.dataset.selectCol):selectedCollections.delete(box.dataset.selectCol);updateSelectionStatus()}});
$('#selectAllDocs').onchange=e=>{const isCol=activeView==='collections',pool=isCol?selectedCollections:selected,selector=isCol?'[data-select-col]':'[data-select]';$$('#libraryList '+selector).forEach(box=>{const id=box.dataset[isCol?'selectCol':'select'];box.checked=e.target.checked;e.target.checked?pool.add(id):pool.delete(id)});e.target.indeterminate=false;updateSelectionStatus()};

// Drag and drop for moving documents across collections
let dragSrcId = null;
$('#libraryList').addEventListener('dragstart', e => {
  const row = e.target.closest('[data-draggable-doc]');
  if (!row) return;
  dragSrcId = row.dataset.draggableDoc;
  e.dataTransfer.setData('text/plain', dragSrcId);
  e.dataTransfer.effectAllowed = 'move';
  row.classList.add('dragging');
  setTimeout(() => row.classList.remove('dragging'), 200);
});
$('#libraryList').addEventListener('dragover', e => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const dropTarget = e.target.closest('[data-drop-target]');
  if (!dropTarget) return;
  dropTarget.classList.add('drag-over');
  const rect = dropTarget.getBoundingClientRect();
  const middleY = rect.top + rect.height / 2;
  if (e.clientY < middleY) {
    dropTarget.classList.add('drag-over-top');
    dropTarget.classList.remove('drag-over-bottom');
  } else {
    dropTarget.classList.add('drag-over-bottom');
    dropTarget.classList.remove('drag-over-top');
  }
});
$('#libraryList').addEventListener('dragleave', e => {
  const dropTarget = e.target.closest('[data-drop-target]');
  if (dropTarget) {
    dropTarget.classList.remove('drag-over', 'drag-over-top', 'drag-over-bottom');
  }
});
$('#libraryList').addEventListener('drop', async e => {
  e.preventDefault();
  const dropTarget = e.target.closest('[data-drop-target]');
  if (!dropTarget) return;
  const targetColId = dropTarget.dataset.dropTarget;
  const draggedId = dragSrcId || e.dataTransfer.getData('text/plain');
  dragSrcId = null;
  dropTarget.classList.remove('drag-over', 'drag-over-top', 'drag-over-bottom');
  if (!draggedId || draggedId === targetColId) return;
  const doc = docs.find(d => d.id === draggedId);
  if (!doc) return;
  const prevColId = doc.collectionId;
  doc.collectionId = targetColId;
  if(!await putDocs([doc.id])){doc.collectionId=prevColId;return;}
  await loadAll();
  filterLibrary();
  toastAction(`Moved "${doc.title}" to this collection`, 'Undo', async () => {
    doc.collectionId = prevColId;
    if(!await putDocs([doc.id])){doc.collectionId=targetColId;return;}
    await loadAll();
    filterLibrary();
  });
});
// Move a sidebar document between collections, updating the view before IndexedDB persistence.
async function moveSidebarDocument(id,targetCollectionId){
  const doc=docs.find(d=>d.id===id);if(!doc)return false;
  const previousCollectionId=doc.collectionId||null,target=targetCollectionId||null;
  if(previousCollectionId===target)return false;
  doc.collectionId=target;
  if(target)expandedCollections.add(target);
  renderSidebar(id);
  let writePromise;
  const undoMove=async()=>{
    await writePromise;
    const live=docs.find(d=>d.id===id);if(!live)return;
    const movedCollectionId=live.collectionId||null;if(movedCollectionId===previousCollectionId)return;
    live.collectionId=previousCollectionId;
    if(previousCollectionId)expandedCollections.add(previousCollectionId);
    renderSidebar(id);
    if(!await putDocs([id])){live.collectionId=movedCollectionId;renderSidebar(id);toast('Could not undo the document move');return}
    try{await loadAll();renderSidebar(id)}catch(error){console.error('Undid move but sidebar refresh failed',error);renderSidebar(id)}
  };
  toastAction(`Moved "${doc.title}" ${target?'to this collection':'out of its collection'}`,'Undo',undoMove);
  writePromise=putDocs([id]);
  if(!await writePromise){const live=docs.find(d=>d.id===id);if(live)live.collectionId=previousCollectionId;renderSidebar(id);toast('Could not save the document move');return false}
  try{await loadAll();renderSidebar(id)}catch(error){console.error('Saved move but sidebar refresh failed',error);renderSidebar(id);toast('Move saved, but the sidebar could not refresh. Reload to verify it.')}
  return true;
}
let sidebarPointerDrag=null,suppressSidebarClick=false;
const clearSidebarDropState=()=>{
  $('#docList').classList.remove('drag-over-unfiled');
  $('#docList').querySelectorAll('.drag-over,.drag-over-top,.drag-over-bottom').forEach(el=>el.classList.remove('drag-over','drag-over-top','drag-over-bottom'));
};
function sidebarDropTargetAt(x,y){
  const list=$('#docList'),under=document.elementFromPoint(x,y);
  if(!under)return null;
  if(list.contains(under)){
    const group=under.closest('[data-drop-target]');
    return {group,id:group?.dataset.dropTarget||null};
  }
  // Dropping anywhere else in the app unfiles the document instead of silently discarding the drag.
  return x>=0&&y>=0&&x<=window.innerWidth&&y<=window.innerHeight?{group:null,id:null}:null;
}
function paintSidebarDropTarget(point){
  clearSidebarDropState();if(!point)return;
  if(point.group)point.group.classList.add('drag-over');
  else $('#docList').classList.add('drag-over-unfiled');
}
function moveSidebarDragPreview(drag,e){
  if(!drag.preview){
    const preview=document.createElement('div'),rect=drag.row.getBoundingClientRect();
    preview.className='doc-entry doc-drag-preview';
    preview.innerHTML=drag.row.innerHTML;
    preview.setAttribute('aria-hidden','true');
    preview.style.width=`${rect.width}px`;preview.style.height=`${rect.height}px`;
    document.body.appendChild(preview);drag.preview=preview;
  }
  const rect=drag.preview.getBoundingClientRect();
  drag.preview.style.left=`${Math.max(6,Math.min(e.clientX-drag.grabOffsetX,window.innerWidth-rect.width-6))}px`;
  drag.preview.style.top=`${Math.max(6,Math.min(e.clientY-drag.grabOffsetY,window.innerHeight-rect.height-6))}px`;
}
async function finishSidebarPointerDrag(e,commit){
  const drag=sidebarPointerDrag;if(!drag||drag.pointerId!==e.pointerId)return;
  sidebarPointerDrag=null;drag.row.classList.remove('dragging');drag.preview?.remove();clearSidebarDropState();
  if(!drag.active||!commit)return;
  suppressSidebarClick=true;setTimeout(()=>{suppressSidebarClick=false},0);
  const target=drag.dropTarget||sidebarDropTargetAt(e.clientX,e.clientY);
  if(!target){toast('Release within the app to move or unfile a document');return}
  const doc=docs.find(item=>item.id===drag.id),current=doc?.collectionId||null,next=target.id||null;
  if(current===next){toast(current?'Already in this collection':'Already unfiled');return}
  await moveSidebarDocument(drag.id,next);
}
// Use Pointer Events for mouse, pen, and touch so touchpads do not depend on native HTML drag.
$('#docList').addEventListener('pointerdown',e=>{
  const row=e.target.closest('[data-draggable-doc]'),handle=e.target.closest('[data-doc-drag-handle]');
  if(!row||(e.pointerType==='mouse'&&e.button!==0)||e.isPrimary===false)return;
  if(e.pointerType==='touch'&&!handle)return;
  if(e.target.closest('button')&&!handle)return;
  // Cancel selection at pointer-down, before the browser can interpret movement as selecting text.
  if(e.cancelable)e.preventDefault();
  const rect=row.getBoundingClientRect();
  try{row.setPointerCapture(e.pointerId)}catch{}
  sidebarPointerDrag={id:row.dataset.draggableDoc,row,pointerId:e.pointerId,startX:e.clientX,startY:e.clientY,grabOffsetX:e.clientX-rect.left,grabOffsetY:e.clientY-rect.top,active:false};
});
document.addEventListener('pointermove',e=>{
  const drag=sidebarPointerDrag;if(!drag||drag.pointerId!==e.pointerId)return;
  if(!drag.active&&Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<6)return;
  if(!drag.active){drag.active=true;drag.row.classList.add('dragging')}
  if(e.cancelable)e.preventDefault();
  moveSidebarDragPreview(drag,e);
  const list=$('#docList'),rect=list.getBoundingClientRect();
  if(e.clientY<rect.top+28)list.scrollTop-=12;else if(e.clientY>rect.bottom-28)list.scrollTop+=12;
  drag.dropTarget=sidebarDropTargetAt(e.clientX,e.clientY);
  paintSidebarDropTarget(drag.dropTarget);
});
document.addEventListener('pointerup',e=>finishSidebarPointerDrag(e,true));
// A canceled pointer sequence may be the only end event some browsers deliver after capture changes.
// If it was already a deliberate drag, commit to the last highlighted target instead of silently discarding it.
document.addEventListener('pointercancel',e=>finishSidebarPointerDrag(e,!!sidebarPointerDrag?.active));
// Keep native drops enabled for documents dragged from the main Library view into the sidebar.
$('#docList').addEventListener('dragover',e=>{
  e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='move';
  const target=e.target.closest('[data-drop-target]');
  if(target){$('#docList').classList.remove('drag-over-unfiled');target.classList.add('drag-over')}
  else $('#docList').classList.add('drag-over-unfiled');
});
$('#docList').addEventListener('dragleave',e=>{
  const target=e.target.closest('[data-drop-target]');
  if(target&&(!e.relatedTarget||!target.contains(e.relatedTarget)))target.classList.remove('drag-over','drag-over-top','drag-over-bottom');
  if(!e.relatedTarget||!$('#docList').contains(e.relatedTarget))$('#docList').classList.remove('drag-over-unfiled');
});
$('#docList').addEventListener('drop',async e=>{
  e.preventDefault();const id=e.dataTransfer.getData('text/plain');clearSidebarDropState();
  if(id)await moveSidebarDocument(id,e.target.closest('[data-drop-target]')?.dataset.dropTarget||null);
});
$('#bulkDelete').onclick=()=>activeView==='collections'?showDeleteCollectionsConfirmation([...selectedCollections]):showDeleteConfirmation([...selected]);
$('#newCollection').onclick=()=>collectionDialog(null,$('#newCollection'));
$('#libraryList').addEventListener('click',async e=>{
  const open=e.target.closest('[data-open]')?.dataset.open;if(open){openDoc(open);return}
  const mv=e.target.closest('[data-move]')?.dataset.move;if(mv){chooseCollection(mv,e.target.closest('[data-move]'));return}
  const oc=e.target.closest('[data-open-col]')?.dataset.openCol;if(oc){if(currentId&&!sharedView&&!await flushPendingSave())return;showView('documents');$('#collectionFilter').value=oc;filterLibrary();return}
  const cl=e.target.closest('[data-col]')?.dataset.col;if(cl){if(currentId&&!sharedView&&!await flushPendingSave())return;showView('documents');$('#collectionFilter').value=cl;filterLibrary();return}
  const dup=e.target.closest('[data-dup]')?.dataset.dup;if(dup){const d=docs.find(x=>x.id===dup);await createDocument(d.id===currentId&&!sharedView?editor.value:d.content,(d.id===currentId&&!sharedView?($('#docTitle').value.trim()||d.title):d.title)+' copy',{collectionId:d.collectionId||undefined});return}
  const rc=e.target.closest('[data-rename-col]')?.dataset.renameCol;if(rc){collectionDialog(rc,e.target.closest('[data-rename-col]'));return}
});
$('#bulkExport').onclick=async()=>{if(currentId&&!sharedView&&!await flushPendingSave())return;exportSelectedZip()};
$('#bulkMove').onclick=()=>{if(!selected.size){toast('Select documents first');return}openDirectCollectionPicker([...selected],$('#bulkMove'))};
$('#renameCollection').onclick=()=>currentId&&chooseCollection(currentId,$('#renameCollection'));
$('#docMenu').onclick=()=>currentId&&showDocMenu(currentId,$('#docMenu'));
$('#sampleBtn').onclick=()=>createDocument('# Research brief: urban heat\n\n## Working question\nHow does street-tree cover affect pedestrian heat exposure during the afternoon?\n\n## Field notes\n- Compare shaded and unshaded routes\n- Record temperature and time of day\n- Note gaps near transit stops\n\n## Next steps\n1. Confirm measurement locations\n2. Add source citations\n3. Share the brief with the project team\n\n> Working notes stay in this browser until you choose to share a snapshot.','Urban heat research brief');
$('#searchOpen').onclick=async()=>{if(currentId&&!sharedView&&!await flushPendingSave())return;showView('documents');$('#librarySearch').focus()};
$('#backupBtn').onclick=async()=>{if(currentId&&!sharedView&&!await flushPendingSave())return;const backup=JSON.stringify({version:1,exported:new Date().toISOString(),documents:docs,collections},null,2);if(new Blob([backup]).size>50*1024*1024){toast('This library backup exceeds the 50 MB restore limit. Export selected documents as Markdown files instead.');return}download(backup,'markdesk-backup.json','application/json')};
$('#clearData').onclick=()=>{openSheet({eyebrow:'CLEAR LOCAL DATA',title:'Clear the library on this device?',lead:'This permanently deletes documents and collections stored in this browser. Export a backup first if you may need them elsewhere. Previously created share links remain available until they expire after one year.',body:'',foot:'<button class="button subtle" id="cancelClearData">Keep my library</button><button class="button danger" id="confirmClearData">Clear local data</button>'});$('#cancelClearData').onclick=closeSheet;$('#confirmClearData').onclick=async()=>{clearTimeout(timer);timer=null;clearingData=true;try{await request([STORE,CSTORE],'readwrite',stores=>{stores[STORE].clear();stores[CSTORE].clear()});selected.clear();conflictedDocuments.clear();$('#conflictBanner').classList.add('hidden');currentId=null;if(sharedView)exitSharedView();closeSheet();await loadAll();showView('workspace');toast('Local data cleared. Your documents are gone from this device.')}catch(error){console.error('Could not clear local data',error);toast(storageErrorMessage(error,'clear local data'))}finally{clearingData=false}}};
$('#restoreBtn').onclick=()=>$('#backupInput').click();
$('#backupInput').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file)return;
  if(file.size>50*1024*1024){toast('This backup is larger than the 50 MB restore limit.');return}
  if(currentId&&!sharedView&&!await flushPendingSave())return;
  try{
    const backup=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
    if(backup?.version!==1||!Array.isArray(backup.documents)||!Array.isArray(backup.collections))throw Error('This file is not a supported MarkDesk library backup.');
    if(backup.documents.length>10000||backup.collections.length>1000)throw Error('This backup contains too many library items to restore safely.');
    const colMap=new Map(),createdCollections=[];
    for(const source of backup.collections){
      if(!source?.name)continue;
      const name=String(source.name).trim().slice(0,60);if(!name)continue;
      let target=collections.find(c=>String(c.name).toLowerCase()===name.toLowerCase())||createdCollections.find(c=>c.name.toLowerCase()===name.toLowerCase());
      if(!target){target={id:uid(),name};createdCollections.push(target)}
      colMap.set(source.id,target.id);
    }
    const used=new Set(docs.map(d=>d.id)),createdDocuments=[];let contentBytes=0;
    for(const source of backup.documents){
      if(typeof source?.content!=='string')continue;
      contentBytes+=utf8ByteLength(source.content,50*1024*1024-contentBytes);if(contentBytes>50*1024*1024)throw Error('This backup contains more than 50 MB of document text.');
      let id=uid();while(used.has(id))id=uid();used.add(id);
      const now=Date.now(),created=Number(source.created),updated=Number(source.updated);
      createdDocuments.push({id,title:String(source.title||'Imported document').slice(0,500),content:source.content,collectionId:colMap.get(source.collectionId)||null,created:Number.isFinite(created)&&created>0?Math.min(created,now):now,updated:Number.isFinite(updated)&&updated>0?Math.min(updated,now):now,source:typeof source.source==='string'?source.source.slice(0,500):null});
    }
    await request([STORE,CSTORE],'readwrite',stores=>{createdCollections.forEach(c=>stores[CSTORE].add(c));createdDocuments.forEach(d=>stores[STORE].add(d))});
    try{await loadAll();toast(`Restored ${createdDocuments.length} documents. They are now in your library.`)}catch(error){console.error('Backup restored but library refresh failed',error);toast('Backup was restored, but the library could not refresh. Reload to verify it.')}
  }catch(error){console.error('MarkDesk backup restore failed',error);if(error?.name==='QuotaExceededError'||error?.name==='SecurityError')toast(storageErrorMessage(error,'restore the backup'));else toast('That backup could not be read. Check that it is a MarkDesk JSON export, then try again.')}
};
$('#modalClose').onclick=closeModal;$('#modal').onclick=e=>{if(e.target.id==='modal')closeModal()};$('#sheetClose').onclick=closeSheet;$('#sheetScrim').onclick=closeSheet;$('#sheetWrap').addEventListener('click',e=>{if(e.target.id==='sheetScrim')closeSheet()});
$('#menuToggle').onclick=()=>{
  if(window.innerWidth<=700){
    const open=!$('#sidebar').classList.contains('open');$('#sidebar').classList.toggle('open',open);let s=document.querySelector('.mobile-scrim');if(!s){s=document.createElement('div');s.className='mobile-scrim';document.body.append(s);s.onclick=()=>{$('#sidebar').classList.remove('open');s.classList.remove('show')}}s.classList.toggle('show',open);
  }else{
    toggleSidebarCollapsed();
  }
};
document.addEventListener('keydown',e=>{const mod=e.metaKey||e.ctrlKey;if(mod&&e.key.toLowerCase()==='n'){e.preventDefault();startNewDocument()}if(mod&&e.key==='Enter'&&!editorView.classList.contains('hidden')){e.preventDefault();format()}if(mod&&e.key.toLowerCase()==='z'&&!editorView.classList.contains('hidden')){e.preventDefault();if(e.shiftKey){const v=redoStack.pop();if(v!=null){undoStack.push(editor.value);editor.value=v}}else{const v=undoStack.pop();if(v!=null){redoStack.push(editor.value);editor.value=v}}renderPreview();markEdit();setTimeout(()=>savedState=editor.value,0)}if(e.key==='/'&&!['INPUT','TEXTAREA'].includes(document.activeElement.tagName)){e.preventDefault();$('#searchOpen').click()}if(e.key==='Escape'){closeModal();closeSheet();closePopover();$('#sidebar').classList.remove('open')}});
document.addEventListener('keydown',e=>{const mod=e.metaKey||e.ctrlKey,key=e.key.toLowerCase();if(mod&&(['z','y'].includes(key)||key==='enter')&&document.activeElement!==editor)e.stopImmediatePropagation()},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'){$('#sidebar').classList.remove('open');document.querySelector('.mobile-scrim')?.classList.remove('show')}},true);
document.addEventListener('keydown',e=>{const mod=e.metaKey||e.ctrlKey,key=e.key.toLowerCase();if(mod&&key==='y'&&document.activeElement===editor&&!e.defaultPrevented){e.preventDefault();redoEditor()}else if(mod&&key==='z'&&document.activeElement===editor)requestAnimationFrame(updateHistoryControls)});

const MAX_PORTABLE_SHARE_BYTES=2_000_000,MAX_PORTABLE_SHARE_TOKEN=60_000;
function toBase64Url(bytes){let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
function fromBase64Url(value){if(!/^[A-Za-z0-9_-]*$/.test(value))throw new Error('Invalid preview data');const base=value.replace(/-/g,'+').replace(/_/g,'/'),padded=base+'='.repeat((4-base.length%4)%4),binary=atob(padded),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes}
async function readLimitedStream(stream,limit){const reader=stream.getReader(),chunks=[];let total=0;while(true){const{done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit){await reader.cancel();throw new RangeError('Shared document exceeds the size limit')}chunks.push(value)}const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}return bytes}
async function encodePortableShare(doc){const bytes=new TextEncoder().encode(JSON.stringify({v:1,title:String(doc.title||'Untitled document'),content:String(doc.content??'')}));if(bytes.length>MAX_PORTABLE_SHARE_BYTES)throw new RangeError('Shared document exceeds the size limit');const token='u.'+toBase64Url(bytes);if(token.length>MAX_PORTABLE_SHARE_TOKEN)throw new RangeError('Shared preview link is too large');return token}
async function decodePortableShare(token){if(typeof token!=='string'||token.length>MAX_PORTABLE_SHARE_TOKEN)throw new Error('Invalid preview data');const dot=token.indexOf('.');if(dot<1)throw new Error('Invalid preview data');const mode=token.slice(0,dot);let bytes=fromBase64Url(token.slice(dot+1));if(mode==='g'){if(typeof DecompressionStream!=='function')throw new Error('Compressed previews are not supported in this browser');bytes=await readLimitedStream(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),MAX_PORTABLE_SHARE_BYTES)}else if(mode!=='u')throw new Error('Unsupported preview format');if(bytes.length>MAX_PORTABLE_SHARE_BYTES)throw new Error('Shared document exceeds the size limit');const data=JSON.parse(new TextDecoder().decode(bytes));if(data?.v!==1||typeof data.title!=='string'||typeof data.content!=='string')throw new Error('Invalid preview data');return{title:data.title,content:data.content}}
async function fetchWithTimeout(url,options={},timeoutMs=20000){const controller=new AbortController(),timerId=setTimeout(()=>controller.abort(),timeoutMs);try{return await fetch(url,{...options,signal:controller.signal})}catch(error){if(error?.name==='AbortError')throw new Error('The request timed out. Try again.');throw error}finally{clearTimeout(timerId)}}
async function shareDocument(){if(currentId&&!sharedView&&!await flushPendingSave())return;const d=currentId?docs.find(x=>x.id===currentId):sharedDoc;if(!d){toast('Open a document before creating a share link.');return}let response;try{response=await fetchWithTimeout('/api/share',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:d.title,content:d.content})})}catch(error){console.error('Could not create MarkDesk preview link',error);toast('Sharing is unavailable. Check your connection and try again.');return}let result={};try{result=await response.json()}catch{}if(!response.ok){toast(result.error||'Could not create a preview link. Try again later.');return}if(typeof result.id!=='string'||! /^[A-Za-z0-9_-]{22}$/.test(result.id)){toast('The sharing service returned an invalid link. Try again later.');return}const url=new URL('/s/'+result.id,location.origin);if(navigator.share){try{await navigator.share({title:'MarkDesk · '+d.title,text:'Open this read-only document snapshot in MarkDesk:\n'+url.href,url:url.href});toast('Share sent. The snapshot link expires after one year.');return}catch(error){if(error?.name==='AbortError')return}}copyShareLink(url)}
function copyShareLink(url){const copied=()=>toast('Share link copied. Anyone with it can view this snapshot; it expires after one year.'),fallback=()=>{history.replaceState(null,'',url.href);toast('Preview link is ready in the address bar; copy it to share')};if(!navigator.clipboard?.writeText){fallback();return}try{navigator.clipboard.writeText(url.href).then(copied).catch(fallback)}catch{fallback()}}
async function openSharedPreview(source,mode='local'){if(mode==='portable'){try{const payload=await decodePortableShare(source);sharedDoc={id:null,...payload,updated:Date.now()}}catch(error){console.error('Could not open portable MarkDesk preview',error);toast('This preview link is invalid or too large to open');history.replaceState(null,'',location.pathname+location.search);showView('documents');return false}}else if(mode==='remote'){try{const response=await fetchWithTimeout('/api/share?id='+encodeURIComponent(source));const payload=await response.json();if(!response.ok)throw new Error(payload.error||'Could not load this preview.');sharedDoc={id:null,title:payload.title,content:payload.content,updated:Date.now()}}catch(error){console.error('Could not load MarkDesk shared preview',error);toast(error.message||'Could not load this preview link.');history.replaceState(null,'',location.pathname+location.search);showView('documents');return false}}else sharedDoc=docs.find(x=>x.id===source);if(!sharedDoc){toast('That document is not available in this browser.');history.replaceState(null,'',location.pathname+location.search);showView('documents');return false}sharedView=true;currentId=sharedDoc.id||null;editor.readOnly=true;$('#docTitle').readOnly=true;$('#crumbTitle').textContent=sharedDoc.title;$('#docTitle').value=sharedDoc.title;editor.value=sharedDoc.content;savedState=sharedDoc.content;undoStack=[];redoStack=[];$('#dirtyDot').classList.remove('on');$('#saveState').innerHTML='<i></i>';setPaneMode('preview');updateHistoryControls();showView('workspace',true);$('#shareBanner').classList.remove('hidden');renderPreview();updateStats();renderSidebar();return true}
$('#conflictCopy').onclick=()=>currentId&&saveConflictCopy(currentId);
$('#shareBtn').onclick=shareDocument;
$('#shareCopy').onclick=async()=>{if(!sharedDoc)return;const title=(sharedDoc.title||'Shared document').trim()+' copy';const id=await createDocument(sharedDoc.content,title);if(id)toast('Editable copy added to your library on this device.')};
$('#shareExit').onclick=exitSharedView;
$$('.pane-switch [data-pane]').forEach(b=>b.onclick=()=>setPaneMode(b.dataset.pane));
let editorViewportIsNarrow=window.matchMedia('(max-width: 950px)').matches;
window.addEventListener('resize',()=>{const narrow=window.matchMedia('(max-width: 950px)').matches;if(narrow===editorViewportIsNarrow)return;editorViewportIsNarrow=narrow;if(sharedView)return;const mode=$('#panes').classList.contains('mode-preview')?'preview':narrow?'editor':'split';setPaneMode(mode)});
function initWorkspaceFlow(){
  const canvas=$('.workspace-flow'),main=$('.main'),ctx=canvas?.getContext('2d',{alpha:true,desynchronized:true});
  if(!canvas||!main||!ctx)return null;
  const motion=window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const lanes=12;
  const particles=Array.from({length:132},(_,i)=>({lane:i%lanes,u:(i*.61803398875)%1,speed:.012+(i%9)*.0017,phase:(i*2.3999632297)%6.283,seed:i}));
  let width=0,height=0,scale=1,active=false,visible=true,running=false,timer=0,frame=0,lastLine='',lastDot='',lastReactive='',pointerX=-10000,pointerY=-10000,pointerVX=0,pointerVY=0,pointerEnergy=0,pointerInside=false,pulses=[];
  const colors=()=>{const css=getComputedStyle(document.documentElement);lastLine=css.getPropertyValue('--flow-line').trim()||'rgba(92,80,111,.22)';lastDot=css.getPropertyValue('--flow-dot').trim()||'#65577f';lastReactive=css.getPropertyValue('--flow-reactive').trim()||lastDot};
  function resize(){const box=main.getBoundingClientRect();width=Math.max(1,box.width);height=Math.max(1,box.height);scale=Math.min(window.devicePixelRatio||1,1.2,Math.sqrt(1_350_000/(width*height)));canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);ctx.setTransform(scale,0,0,scale,0,0);draw(0,false)}
  function interact(event,impulse=false){if(!active||!visible||motion?.matches)return;pointerInside=true;const box=main.getBoundingClientRect(),x=event.clientX-box.left,y=event.clientY-box.top;if(pointerX>-1000){pointerVX=Math.max(-80,Math.min(80,x-pointerX));pointerVY=Math.max(-80,Math.min(80,y-pointerY))}pointerX=x;pointerY=y;pointerEnergy=1;if(impulse){pulses.push({x,y,time:performance.now()/1000,energy:1});if(pulses.length>5)pulses.shift()}}
  function fieldPoint(x,y,time){let dx=0,dy=0,rx=x-pointerX,ry=y-pointerY,distance=Math.hypot(rx,ry),falloff=Math.max(0,1-distance/310);if(falloff&&(pointerInside||pointerEnergy>.006)){const swirl=(pointerInside?.95:pointerEnergy)*falloff*falloff*118*(1+.12*Math.sin(time*3.2));if(distance>1){dx-=ry/distance*swirl;dy+=rx/distance*swirl}dx+=pointerVX*falloff*.14;dy+=pointerVY*falloff*.14}for(const pulse of pulses){const age=time-pulse.time;if(age<0||age>1.7)continue;rx=x-pulse.x;ry=y-pulse.y;distance=Math.hypot(rx,ry);if(distance<1)continue;const ring=Math.exp(-Math.pow((distance-age*470)/25,2))*(1-age/1.7)*pulse.energy;dx+=rx/distance*ring*20;dy+=ry/distance*ring*20}return{x:x+dx,y:y+dy}}
  function curveY(lane,u,time){const center=(lane+.5)*height/lanes,amp=Math.min(32,height*.033);return center+Math.sin(u*6.2831853*(1.08+(lane%3)*.16)+lane*.73+time*.115)*amp+Math.sin(u*6.2831853*2.05-lane*.51-time*.075)*amp*.32}
  function draw(now=0,moving=false){if(!width||!height)return;const time=moving?now/1000:0;if(moving){pointerEnergy*=.94;pointerVX*=.78;pointerVY*=.78;pulses=pulses.filter(p=>time-p.time<1.7)}ctx.clearRect(0,0,width,height);ctx.lineWidth=.8;ctx.strokeStyle=lastLine;ctx.globalAlpha=1;
    for(let lane=0;lane<lanes;lane++){ctx.beginPath();for(let step=0;step<=42;step++){const u=step/42,baseY=curveY(lane,u,time),point=fieldPoint(u*width,baseY,time);if(step===0)ctx.moveTo(point.x,point.y);else ctx.lineTo(point.x,point.y)}ctx.setLineDash(lane%3===1?[1.5,10]:[1,25]);ctx.lineDashOffset=moving?-time*(lane%2?3.8:2.1):0;ctx.stroke();if(pointerInside){ctx.beginPath();let inRun=false;for(let step=0;step<=42;step++){const u=step/42,x=u*width,y=curveY(lane,u,time);if(Math.hypot(x-pointerX,y-pointerY)<310){const point=fieldPoint(x,y,time);if(!inRun){ctx.moveTo(point.x,point.y);inRun=true}else ctx.lineTo(point.x,point.y)}else inRun=false}ctx.setLineDash([]);ctx.strokeStyle=lastReactive;ctx.lineWidth=1.3;ctx.globalAlpha=.78;ctx.stroke();ctx.globalAlpha=1;ctx.strokeStyle=lastLine;ctx.lineWidth=.8}}
    ctx.setLineDash([]);ctx.fillStyle=lastDot;
    for(const p of particles){const u=(p.u+(moving?time*p.speed:0))%1,baseX=u*width,baseY=curveY(p.lane,u,time)+Math.sin(time*.36+p.phase)*2.2,point=fieldPoint(baseX,baseY,time),r=1.05+(p.seed%4)*.18;ctx.globalAlpha=moving?.27+(.2*(.5+.5*Math.sin(time*.8+p.phase))):.24;ctx.beginPath();ctx.arc(point.x,point.y,r,0,6.2831853);ctx.fill();if(moving){ctx.globalAlpha*=.65;ctx.fillRect(point.x-5,point.y-.35,3.5,.7)}}
    ctx.globalAlpha=1;
  }
  function cancel(){if(timer)clearTimeout(timer);if(frame)cancelAnimationFrame(frame);timer=0;frame=0;running=false}
  function tick(){if(!running)return;timer=setTimeout(()=>{timer=0;frame=requestAnimationFrame(now=>{frame=0;if(!running)return;draw(now,true);tick()})},42)}
  function sync(){active=main.classList.contains('workspace-active');if(!active||!visible||document.hidden){cancel();if(!active){pointerInside=false;pointerEnergy=0;pulses=[];ctx.clearRect(0,0,width,height)}else draw(0,false);return}if(motion?.matches){cancel();draw(0,false);return}if(!running){running=true;draw(performance.now(),true);tick()}}
  const observer='IntersectionObserver'in window?new IntersectionObserver(entries=>{visible=!!entries[0]?.isIntersecting;sync()},{threshold:0}):null;
  observer?.observe(main);
  main.addEventListener('pointerenter',event=>interact(event),{passive:true});
  main.addEventListener('pointermove',event=>interact(event),{passive:true});
  main.addEventListener('pointerdown',event=>interact(event,true),{passive:true});
  main.addEventListener('pointerleave',()=>{pointerInside=false;pointerEnergy=Math.max(pointerEnergy,.75);pointerVX=0;pointerVY=0},{passive:true});
  const resizeObserver='ResizeObserver'in window?new ResizeObserver(resize):null;resizeObserver?.observe(main);if(!resizeObserver)window.addEventListener('resize',resize,{passive:true});
  document.addEventListener('visibilitychange',sync);motion?.addEventListener?.('change',sync);colors();resize();
  return{sync,themeChanged(){colors();draw(0,false);sync()}};
}
function readThemePreference(){try{return localStorage.getItem('markdesk-theme')}catch{return null}}
let followSystemTheme=false;
function setTheme(theme,persist=true){
  const isDark=theme==='dark';
  if(isDark)document.documentElement.setAttribute('data-theme','dark');
  else document.documentElement.removeAttribute('data-theme');
  workspaceFlow?.themeChanged();
  if(persist){followSystemTheme=false;try{localStorage.setItem('markdesk-theme',isDark?'dark':'light')}catch(e){}}
  const color=getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach(m=>{m.content=color|| (isDark?'#131319':'#fbfaf7')});
  const btn=$('#themeToggle');if(btn){btn.title=isDark?'Switch to light mode':'Switch to dark mode';btn.setAttribute('aria-label',btn.title);btn.setAttribute('aria-pressed',String(isDark))}
}
const storedTheme=readThemePreference();
const themeMedia=window.matchMedia?.('(prefers-color-scheme: dark)');
followSystemTheme=storedTheme!=='dark'&&storedTheme!=='light';
setTheme(storedTheme==='dark'||(followSystemTheme&&themeMedia?.matches)?'dark':'light',false);
if(followSystemTheme)themeMedia?.addEventListener?.('change',e=>{if(followSystemTheme)setTheme(e.matches?'dark':'light',false)});
const themeToggleBtn=$('#themeToggle');
if(themeToggleBtn)themeToggleBtn.onclick=()=>setTheme(document.documentElement.hasAttribute('data-theme')?'light':'dark');

function toggleSidebarCollapsed(){
  const collapsed=!$('#sidebar').classList.contains('collapsed');
  setSidebarCollapsed(collapsed);
  const button=$('#sidebarCollapse');if(button){button.title=collapsed?'Expand sidebar':'Collapse sidebar';button.setAttribute('aria-label',button.title)}
  if(!collapsed)applySidebarWidth();
}
function setSidebarCollapsed(collapsed){
  $('#sidebar').classList.toggle('collapsed',collapsed);
  $('#appShell').classList.toggle('sidebar-hidden',collapsed);
  try{localStorage.setItem('markdesk-sidebar-collapsed',collapsed?'1':'0')}catch(e){}
}
$('#sidebarCollapse').onclick=toggleSidebarCollapsed;
$('#sidebarReveal').onclick=toggleSidebarCollapsed;
function applySidebarWidth(){
  let width=null;try{const raw=localStorage.getItem('markdesk-sidebar-width'),stored=Number(raw);if(raw!==null&&raw.trim()!==''&&Number.isFinite(stored))width=Math.max(150,Math.min(420,stored))}catch{}
  const sb=$('#sidebar');
  if(width&&!sb.classList.contains('collapsed')){sb.style.width=width+'px';sb.style.flexBasis=width+'px'}
}
const resizer=document.querySelector('.sidebar-resizer');
if(resizer)resizer.addEventListener('mousedown',e=>{
  e.preventDefault();
  const start=e.clientX,sb=$('#sidebar'),startW=sb.classList.contains('collapsed')?0:sb.getBoundingClientRect().width;
  document.body.classList.add('resizing-sidebar');
  const MIN_SIDEBAR_WIDTH = 150;
  const move=ev=>{const requested=startW+ev.clientX-start;if(requested<MIN_SIDEBAR_WIDTH){setSidebarCollapsed(true);return}const w=Math.min(420,requested);setSidebarCollapsed(false);sb.style.width=w+'px';sb.style.flexBasis=w+'px';try{localStorage.setItem('markdesk-sidebar-width',Math.round(w))}catch(err){}};
  const up=()=>{document.body.classList.remove('resizing-sidebar');document.removeEventListener('mousemove',move);document.removeEventListener('mouseup',up)};
  document.addEventListener('mousemove',move);document.addEventListener('mouseup',up);
});
try{if(localStorage.getItem('markdesk-sidebar-collapsed')==='1')setSidebarCollapsed(true)}catch(e){}
applySidebarWidth();

const newColSidebarBtn=$('#newCollectionSidebar');
if(newColSidebarBtn)newColSidebarBtn.onclick=()=>collectionDialog(null,$('#newCollectionSidebar'));

async function init(){try{db=await openDB();await loadAll();if(docs.length)renderRecent()}catch(e){toast('Local storage is unavailable: '+e.message);console.error(e)}showView('workspace');try{const shortId=location.pathname.match(/^\/s\/([A-Za-z0-9_-]{22})$/);if(shortId)await openSharedPreview(shortId[1],'remote');else if(location.hash.startsWith('#share='))await openSharedPreview(decodeURIComponent(location.hash.slice(7)),'portable');else if(location.hash.startsWith('#doc='))await openSharedPreview(decodeURIComponent(location.hash.slice(5)),'local')}catch(error){console.error('Could not load shared preview',error);toast('Could not open this preview link');history.replaceState(null,'',location.pathname+location.search)}}
workspaceFlow=initWorkspaceFlow();
init();
})();


