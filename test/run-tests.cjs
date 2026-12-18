// MarkDesk regression tests.  Run:  node test/run-tests.js
// Fails on pre-fix code, passes on fixed code.
const fs=require('fs'),path=require('path');
const src=fs.readFileSync(path.resolve(__dirname,'..','app.js'),'utf8');
let pass=0,fail=0;const fails=[];
function check(id,cond,detail){ if(cond){pass++;console.log('PASS  '+id);} else {fail++;fails.push(id);console.log('FAIL  '+id+(detail?('  :: '+detail):''));} }

// ===== shared minimal XML parser (for the xlsx functional test) =====
function parseXML(xml){
  function make(tag){const self={localName:tag,attributes:[],children:[],textContent:'',
    getElementsByTagName(name){const out=[];(function walk(node){for(const c of node.children){if(name==='*'||c.localName===name)out.push(c);walk(c);}})(self);return out;}};return self;}
  const root=make('#doc');const stack=[root];
  const re=/<(\/?)([a-zA-Z0-9_]+)([^>]*?)>/g;let m;
  while((m=re.exec(xml))){
    const closing=m[1]==='/',tag=m[2],attrStr=m[3];
    const el=make(tag);const are=/([a-zA-Z0-9_]+)\s*=\s*"([^"]*)"/g;let am;
    while((am=are.exec(attrStr)))el.attributes.push({localName:am[1],value:am[2]});
    if(closing){stack.pop();}
    else if(attrStr.endsWith('/')){stack[stack.length-1].children.push(el);}
    else{stack[stack.length-1].children.push(el);stack.push(el);}
  }
  // fill textContent for leaf elements in document order
  const flat=[];(function col(el){for(const c of el.children){flat.push(c);col(c);}})(root);
  let fi=0;const leafRe=/<([a-zA-Z0-9_]+)(?:\s[^>]*?)?>([^<]*)/g;let lm;
  const leafCount={};for(const f of flat)leafCount[f.localName]=(leafCount[f.localName]||0);
  const idx={};
  while((lm=leafRe.exec(xml))){
    const tag=lm[1],text=lm[2];
    if(idx[tag]===undefined)idx[tag]=0;
    const el=flat.find(f=>f.localName===tag&&f.textContent===''&&flat.indexOf(f)>=(idx[tag]||0)&&fi<=flat.length);
    // simpler: consume in order
  }
  // consume in document order
  const leaves=[...xml.matchAll(/<([a-zA-Z0-9_]+)(\s[^>]*?)?>([^<]*)/g)].map(x=>({tag:x[1],text:x[3]}));
  let li=0;
  (function assign(el){
    for(const c of el.children){
      if(li<leaves.length&&leaves[li].tag===c.localName){c.textContent=leaves[li].text;li++;}
      assign(c);
    }
  })(root);
  return root;
}
const FakeDOMParser=class{parseFromString(x){return parseXML(x)}};

(async()=>{
  // ===== 1) xlsx: date-formatted cells must not emit raw serials =====
  try{
    const code=src.slice(src.indexOf('async function xlsxToMarkdown'),src.indexOf('function newDoc'));
    const bound=new Function('DOMParser','zipEntry',
      code+'\nreturn xlsxToMarkdown;');
    const f=bound(FakeDOMParser,(fobj,p)=>{
      const v=(p==='xl/styles.xml')?'<?xml version="1.0"?><styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><cellXfs count="2"><xf numFmtId="0" applyNumberFormat="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>':(p==='xl/workbook.xml')?'<?xml version="1.0"?><workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>':(p==='xl/_rels/workbook.xml.rels')?'<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>':(p==='xl/worksheets/sheet1.xml')?'<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" s="0"><v>5</v></c><c r="B1" s="1"><v>45000</v></c><c r="C1" s="1"><v>45001</v></c></row><row r="2"><c r="A2" s="0"><v>7</v></c></row></sheetData></worksheet>':null;
      return v!==null?Promise.resolve(v):Promise.reject(new Error('none'));
    });
    const out=await f({});
    const rows=out.split('\n').filter(r=>r.startsWith('|'));
    const dataRow=rows[0]?rows[0].split('|').map(s=>s.trim()).filter(Boolean):[];
    check('xlsx-date-serial',dataRow.includes('2023-03-15'),'expected 45000 -> 2023-03-15, got row: '+JSON.stringify(dataRow)+'  out:\n'+out);
    check('xlsx-serial-45001',dataRow.includes('2023-03-16'),'45001 -> 2023-03-16, got: '+JSON.stringify(dataRow));
    check('xlsx-general-num-intact',dataRow.includes('5'),'plain number mangled: '+JSON.stringify(dataRow));
  }catch(e){check('xlsx-date-serial',false,'threw: '+e.message);check('xlsx-serial-45001',false,'threw');check('xlsx-general-num-intact',false,'threw');}

  // ===== 2) merge: options must drive output =====
  const dm=src.slice(src.indexOf('async function doMerge'),src.indexOf('function mergeStep3'));
  check('merge-reads-toc',dm.includes('mergeToc'),'doMerge ignores #mergeToc');
  check('merge-reads-mode',dm.includes('mergeMode'),'doMerge ignores #mergeMode');
  check('merge-reads-parent',dm.includes('mergeParent'),'doMerge ignores #mergeParent');
  if(/function buildMergedOutput/.test(src)){
    const code=src.slice(src.indexOf('function tocBlock'),src.indexOf('async function doMerge'));
    const slugSrc=src.slice(src.indexOf('function slug'),src.indexOf('function safeURL'));
    const chSrc=src.slice(src.indexOf('function collectHeadings'),src.indexOf('function renderOutline'));
    const fns=new Function('collectHeadings','slug',chSrc+'\n'+slugSrc+'\n'+code+'\nreturn buildMergedOutput;');
    const b=fns(null,null);
    const o1=b(['# Alpha\nx','# Beta\ny'],{toc:true,mode:'simple',parent:''});
    check('merge-toc-prepended',o1.startsWith('# Table of Contents')&&o1.includes('[Alpha](#alpha)'),o1.slice(0,120));
    const o2=b(['# Alpha\nx'],{toc:false,mode:'parent',parent:'Combo'});
    check('merge-parent-wrap',o2.startsWith('# Combo'),o2.slice(0,60));
    const o3=b(['a','b'],{toc:false,mode:'simple',parent:''});
    check('merge-simple-join',o3==='a\n\nb',JSON.stringify(o3));
  }else{check('merge-toc-prepended',false,'buildMergedOutput missing');check('merge-parent-wrap',false,'missing');check('merge-simple-join',false,'missing');}

  // ===== 3) drag-drop targets + view repaint =====
  check('lib-col-drop-target',/class="library-row col-row" data-drop-target/.test(src)||/col-row[^"]*" data-drop-target/.test(src),'collection rows in #libraryList lack data-drop-target');
  const drop=src.slice(src.indexOf("$('#libraryList').addEventListener('drop'"),src.indexOf("$('#docList').addEventListener('dragstart'"));
  check('drop-repaint-view',drop.includes('renderLibrary(activeView)')&&!/await loadAll\(\);\s*filterLibrary\(\);/.test(drop),'library drop still repainting via filterLibrary() (doc rows in Collections view)');
  const cd=src.slice(src.indexOf('function collectionDialog'),src.indexOf('function startCollectionRename'));
  check('cldialog-keeps-view',!cd.includes("renderLibrary('collections')"),'collectionDialog forces Collections view after create/rename');

  // ===== 4) undo/duplicate collection propagation =====
  check('dup-keeps-collection',src.includes("createDocument(d.content,d.title+' copy',{collectionId:d.collectionId})")||src.includes("createDocument(d.content, d.title+' copy',{collectionId"),'duplicate loses collection');
  const bm=src.slice(src.indexOf('bulkMakeCollection'),src.indexOf("$('#renameCollection')"));
  check('bulk-undo-restores-prev',/prev\[i\]/.test(bm),'bulk quick-create undo does not restore previous collection');
  const q=src.slice(src.indexOf('function quickCreateCollection'),src.indexOf('function renderRecent'));
  check('quick-undo-restores-prev',q.includes('const prev=d.collectionId')&&/d\.collectionId=prev/.test(q),'single quick-create undo does not restore previous collection');


  // ===== 6) popover buttons with child elements must use closest(), not e.target.id =====
  // (clicking the button's <svg>/<b>/<small> makes e.target the child, so strict id checks dead)
  const pclose=(id)=>src.includes("e.target.closest('#"+id+"')")&&!src.includes("e.target.id==='"+id+"'");
  check('pop-newblank-closest',pclose('colNewBlankDoc'),'"New blank document" still uses strict e.target.id');
  check('pop-quickbtn-closest',pclose('quickColBtn'),'quick create still uses strict e.target.id');
  check('pop-bulkquick-closest',pclose('bulkMakeCollection'),'bulk quick create still uses strict e.target.id');
  check('pop-docmenu-closest',pclose('duplicateDoc')&&pclose('confirmDocDelete'),'doc menu icon buttons still use strict e.target.id');
  // ===== 5) rename-to-blank guard =====
  const cd2=src.slice(src.indexOf('function collectionDialog'),src.indexOf('function startCollectionRename'));
  check('rename-blank-guard',/if\(!input\.value\.trim\(\)/.test(cd2)||cd2.includes('Please enter a collection name'),'rename-to-blank not guarded');

  console.log('\n== '+pass+' passed, '+fail+' failed ==');
  if(fails.length)console.log('Failing: '+fails.join(', '));
  process.exitCode=fail>0?1:0;
})();
