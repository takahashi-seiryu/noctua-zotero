const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const Bridge=require('../lib/mcp-bridge.js'),model=require('../lib/model.js'),Storage=require('../lib/storage.js');
async function fixture(t,extra={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'noctua-bridge-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const items=new Map();let n=0;
  class Item {
    constructor(){this.libraryID=1;this.parentID=null;this.deleted=false;this.tags=[];}
    isStoredFileAttachment(){return true;} isAttachment(){return true;}
    getField(k){return this[k]||'';} setField(k,v){this[k]=v;}
    addTag(tag){if(this.tags.includes(tag))return false;this.tags.push(tag);return true;}
    hasTag(tag){return this.tags.includes(tag);} getTags(){return this.tags.map(tag=>({tag}));}
    async save(){return this.id;} async eraseTx(){items.delete(this.key);}
    async getFilePathAsync(){return this.path;}
  }
  const io={readUTF8:p=>fs.readFile(p,'utf8'),exists:async p=>{try{await fs.access(p);return true;}catch{return false;}},
    makeDirectory:(p,o)=>fs.mkdir(p,{recursive:true,mode:o?.permissions}),
    writeUTF8:async(p,s,o)=>{await fs.writeFile(o?.tmpPath||p,s,{mode:o?.permissions});if(o?.tmpPath)await fs.rename(o.tmpPath,p);},
    setPermissions:(p,mode)=>fs.chmod(p,mode),remove:(p,o)=>fs.rm(p,{force:o?.ignoreAbsent})};
  const Z={DataDirectory:{dir:root},Libraries:{userLibraryID:1},Prefs:{get:()=>true},Server:{Endpoints:{}},
    Items:{getByLibraryAndKey:(l,k)=>items.get(k),getAll:async()=>[...items.values()],get:id=>[...items.values()].find(i=>i.id===id)},
    DB:{executeTransaction:fn=>fn()},Sync:{Storage:{Local:{}},Runner:{setSyncTimeout(){}}},logError(){},
    getTempDirectory:()=>({path:root}),Attachments:{async importFromFile(o){
      const i=new Item();i.id=++n;i.key=String(n).padStart(8,'A');i.title=o.title;i.attachmentFilename='note.noctua.json';i.path=path.join(root,i.key+'.json');
      await fs.copyFile(o.file,i.path);items.set(i.key,i);return i;}}};
  const paths={join:path.join,parent:path.dirname};
  const storage=new Storage({Zotero:Z,IOUtils:io,PathUtils:paths,model,uuid:randomUUID}),tabs=new Map();
  const bridge=Bridge.create({Zotero:Z,IOUtils:io,PathUtils:paths,storage,model,tabs,uuid:randomUUID,...extra});
  const create=()=>bridge.dispatch('create_note',{title:'Test',text:'Original',request_id:randomUUID()});
  return {bridge,storage,tabs,items,root,Z,create};
}
test('create, append and update use native storage, preserve media, queue sync and back up',async t=>{
  const f=await fixture(t),a=await f.create(),item=f.items.get(a.key);
  let {doc}=await f.storage.load(item);doc.blocks.push({id:'ink',type:'ink',w:1000,h:.6,strokes:[]});
  const saved=await f.storage.save({id:doc.id,item,libraryID:1},doc,doc.revision);
  const b=await f.bridge.dispatch('append_text_block',{key:a.key,expected_revision:saved.doc.revision,text:'Second',request_id:randomUUID()});
  const c=await f.bridge.dispatch('update_text_block',{key:a.key,block_id:'b1',expected_revision:b.revision,expected_text:'Original',text:'Changed',request_id:randomUUID()});
  const read=await f.bridge.dispatch('read_note',{key:a.key});
  assert.equal(read.revision,c.revision);assert.equal(read.blocks[0].text,'Changed');assert.equal(read.blocks[1].type,'ink');assert.equal(read.blocks[2].text,'Second');
  assert.equal(item.attachmentSyncState,'to_upload');assert.equal(c.sync,'queued_not_verified');
  assert.equal((await fs.readdir(path.join(f.root,'noctua-mcp/backups',a.key))).length,2);
});
test('identical mutation replay does not create another note or append duplicate text',async t=>{
  const f=await fixture(t),args={title:'Replay',text:'x',request_id:randomUUID()};
  const a=await f.bridge.dispatch('create_note',args),again=await f.bridge.dispatch('create_note',args);assert.deepEqual(a,again);assert.equal(f.items.size,1);
  const append={key:a.key,expected_revision:a.revision,text:'Once',request_id:randomUUID()};
  const b=await f.bridge.dispatch('append_text_block',append);assert.deepEqual(await f.bridge.dispatch('append_text_block',append),b);
  assert.equal((await f.bridge.dispatch('read_note',{key:a.key})).blocks.length,2);
  await assert.rejects(f.bridge.dispatch('append_text_block',{...append,text:'Different'}),{code:'REQUEST_ID_REUSED'});
});
test('stale revision, wrong old text, dirty editor and recovery draft cannot overwrite saved content',async t=>{
  const f=await fixture(t),a=await f.create(),args={key:a.key,expected_revision:a.revision,text:'Bad',request_id:randomUUID()};
  await assert.rejects(f.bridge.dispatch('append_text_block',{...args,expected_revision:'stale'}),{code:'NOCTUA_CONFLICT'});
  await assert.rejects(f.bridge.dispatch('update_text_block',{...args,block_id:'b1',expected_text:'wrong'}),{code:'NOCTUA_CONFLICT'});
  const item=f.items.get(a.key),{doc}=await f.storage.load(item);
  f.tabs.set('tab',{session:{item,libraryID:1},editorWindow:{NoctuaNotesEditor:{remoteState:()=>({doc:{...doc,title:'Unsaved'},dirty:true}),applyRemote(){throw Error('must not run');}}}});
  assert.equal((await f.bridge.dispatch('read_note',{key:a.key})).editor_dirty,true);
  await assert.rejects(f.bridge.dispatch('append_text_block',args),{code:'EDITOR_BUSY'});
  f.tabs.clear();await f.storage.writeDraft(doc.id,doc,doc.revision);
  await assert.rejects(f.bridge.dispatch('append_text_block',args),{code:'EDITOR_BUSY'});
  assert.equal((await f.storage.load(item)).doc.blocks.length,1);
});
test('pending journal after uncertain failure blocks replay rather than duplicating a write',async t=>{
  const f=await fixture(t),args={title:'Uncertain',request_id:randomUUID()};
  f.storage.save=async()=>{throw Error('disk failure');};
  await assert.rejects(f.bridge.dispatch('create_note',args),{code:'OUTCOME_UNKNOWN'});
  await assert.rejects(f.bridge.dispatch('create_note',args),{code:'OUTCOME_UNKNOWN'});
});
test('clean open editor receives the save, without directly rewriting its file',async t=>{
  const f=await fixture(t),a=await f.create(),item=f.items.get(a.key);const {doc}=await f.storage.load(item);let called=0;
  f.tabs.set('tab',{session:{item,libraryID:1},editorWindow:{NoctuaNotesEditor:{remoteState:()=>({doc,dirty:false,busy:false}),
    applyRemote:async(next,revision)=>{called++;return f.storage.save({item,id:doc.id,libraryID:1},next,revision);}}}});
  const b=await f.bridge.dispatch('append_text_block',{key:a.key,expected_revision:a.revision,text:'Editor',request_id:randomUUID()});
  assert.equal(called,1);assert.equal(b.editor_updated,true);
});
test('bridge rejects missing authentication and browser origins, and unregisters on shutdown',async t=>{
  const f=await fixture(t);await f.bridge.start();
  const endpoint=new f.Z.Server.Endpoints[Bridge.ENDPOINT]();
  assert.equal((await endpoint.init({headers:{},data:{operation:'status'}}))[0],403);
  const token=await fs.readFile(path.join(f.root,'noctua-mcp-token'),'utf8');
  assert.equal((await fs.stat(path.join(f.root,'noctua-mcp-token'))).mode&0o777,0o600);
  assert.equal((await endpoint.init({headers:{host:'127.0.0.1:23119',authorization:'Bearer '+token,origin:'https://example.test'},data:{operation:'status'}}))[0],403);
  assert.equal((await endpoint.init({headers:{host:'attacker.test:23119',authorization:'Bearer '+token},data:{operation:'status'}}))[0],403);
  assert.equal((await endpoint.init({headers:{host:'127.0.0.1:23119',authorization:'Bearer '+'x'.repeat(token.length)},data:{operation:'status'}}))[0],403);
  const response=await endpoint.init({headers:{host:'127.0.0.1:23119',authorization:'Bearer '+token},data:{operation:'status'}});
  assert.equal(JSON.parse(response[2]).bridge_version,1);f.bridge.stop();assert.equal(f.Z.Server.Endpoints[Bridge.ENDPOINT],undefined);
});
test('invalid keys, collection targets and pagination cannot reach arbitrary files',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.bridge.dispatch('read_note',{key:'../secret'}),{code:'INVALID_ARGUMENT'});
  await assert.rejects(f.bridge.dispatch('list_notes',{limit:1000}),{code:'INVALID_ARGUMENT'});
  const a=await f.create();f.items.get(a.key).deleted=true;
  await assert.rejects(f.bridge.dispatch('read_note',{key:a.key}),{code:'NOT_FOUND'});
});
test('SSH install restores only the exact previous discovery preferences and removes its marker',async t=>{
  const restored=[];
  const f=await fixture(t,{restoreInstallPref:(name,value)=>restored.push([name,value])});
  const state={'extensions.autoDisableScopes':null,'extensions.startupScanScopes':0};
  const marker=path.join(f.root,'noctua-mcp-install-state.json');
  await fs.writeFile(marker,JSON.stringify(state));await f.bridge.start();
  assert.deepEqual(restored,Object.entries(state));await assert.rejects(fs.access(marker));
});
test('SSH install rejects unrelated preference restoration instructions',async t=>{
  const f=await fixture(t,{restoreInstallPref:()=>{throw Error('must not run');}});
  await fs.writeFile(path.join(f.root,'noctua-mcp-install-state.json'),JSON.stringify({'unrelated.preference':0}));
  await assert.rejects(f.bridge.start(),{code:'INVALID_CONFIG'});
});
test('the bridge stays unregistered unless explicitly enabled, and prefs.js ships it disabled',async t=>{
  const f=await fixture(t);
  for(const value of [undefined,false,'true']){f.Z.Prefs.get=()=>value;await f.bridge.start();assert.equal(f.Z.Server.Endpoints[Bridge.ENDPOINT],undefined);}
  await assert.rejects(fs.access(path.join(f.root,'noctua-mcp-token')));
  const prefs=await fs.readFile(path.join(__dirname,'..','prefs.js'),'utf8');
  assert.match(prefs,/pref\("extensions\.noctua-notes\.mcp\.enabled", false\);/);
});
test('update_text_block replaces exactly one block and keeps other block IDs and text',async t=>{
  const f=await fixture(t),a=await f.create();
  const b=await f.bridge.dispatch('append_text_block',{key:a.key,expected_revision:a.revision,text:'Two',request_id:randomUUID()});
  const c=await f.bridge.dispatch('append_text_block',{key:a.key,expected_revision:b.revision,text:'Three',request_id:randomUUID()});
  const before=await f.bridge.dispatch('read_note',{key:a.key}),mid=before.blocks[1];
  const d=await f.bridge.dispatch('update_text_block',{key:a.key,block_id:mid.id,expected_revision:c.revision,expected_text:'Two',text:'Two edited',request_id:randomUUID()});
  const after=await f.bridge.dispatch('read_note',{key:a.key});
  assert.equal(after.revision,d.revision);assert.deepEqual(after.blocks,[before.blocks[0],{...mid,text:'Two edited'},before.blocks[2]]);
  await assert.rejects(f.bridge.dispatch('update_text_block',{key:a.key,block_id:mid.id,expected_revision:c.revision,expected_text:'Two edited',text:'x',request_id:randomUUID()}),{code:'NOCTUA_CONFLICT'});
});
