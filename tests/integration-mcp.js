"use strict";
(async()=>{
  const result={passed:[],failed:[],finished:false};
  const resultPath=Zotero.Prefs.get("extensions.noctua-notes.testResult",true);
  const assert=(v,m)=>{if(!v)throw Error(m);};
  const uuid=()=>Services.uuid.generateUUID().toString().slice(1,-1);
  const clone=v=>JSON.parse(JSON.stringify(v));
  try {
    await Zotero.uiReadyPromise;
    assert(!Zotero.Users.getCurrentUserID() && Zotero.DataDirectory.dir.includes("noctua-zotero-test-"),"Refusing real library");
    const installState={"extensions.autoDisableScopes":null,"extensions.startupScanScopes":0};
    Services.prefs.setIntPref("extensions.autoDisableScopes",0);
    Services.prefs.setIntPref("extensions.startupScanScopes",15);
    await IOUtils.writeUTF8(PathUtils.join(Zotero.DataDirectory.dir,"noctua-mcp-install-state.json"),JSON.stringify(installState));
    NoctuaNotes.mcp.stop();await NoctuaNotes.mcp.start();
    assert(!Services.prefs.prefHasUserValue("extensions.autoDisableScopes") && Services.prefs.getIntPref("extensions.startupScanScopes")===0,"Installation discovery preferences not restored");
    result.passed.push("SSH install restores original discovery preferences through the real preferences service");
    const token=await IOUtils.readUTF8(PathUtils.join(Zotero.DataDirectory.dir,"noctua-mcp-token"));
    const url="http://127.0.0.1:"+Zotero.Prefs.get("httpServer.port")+"/noctua-mcp/v1";
    const call=async(operation,args={})=>{
      const response=await Zotero.HTTP.request("POST",url,{headers:{"Content-Type":"application/json","Zotero-Allowed-Request":"1",Authorization:"Bearer "+token},body:JSON.stringify({operation,args}),responseType:"json"});
      const v=response.response;if(v.error)throw Object.assign(Error(v.error.message),{code:v.error.code});return v;
    };
    assert((await call("status")).bridge_version===1,"HTTP bridge unavailable");
    result.passed.push("Authenticated bridge request through real Zotero HTTP server");
    let forbidden=false;
    try{await Zotero.HTTP.request("POST",url,{headers:{"Content-Type":"application/json","Zotero-Allowed-Request":"1"},body:'{"operation":"status"}'});}catch(e){forbidden=e.status===403;}
    assert(forbidden,"Unauthenticated requests accepted");
    const paper=new Zotero.Item("journalArticle");paper.libraryID=Zotero.Libraries.userLibraryID;paper.setField("title","Isolated MCP paper");await paper.saveTx();
    const args={title:"Isolated MCP note",text:"Original $x^2$",parent_key:paper.key,request_id:uuid()};
    const first=await call("create_note",args);assert(first.saved,"Create failed");
    const replay=await call("create_note",args);assert(replay.key===first.key && paper.getAttachments().length===1,"Duplicate source on replay");
    const item=Zotero.Items.getByLibraryAndKey(paper.libraryID,first.key);
    const w=await NoctuaNotes.open({item});
    for(let n=0;n<100&&!w.NoctuaNotesEditor;n++)await new Promise(r=>setTimeout(r,100));
    const edit=w.NoctuaNotesEditor;assert(edit,"Editor not ready");
    const append={key:first.key,expected_revision:first.revision,text:"Appended",request_id:uuid()};
    const second=await call("append_text_block",append);
    assert(second.editor_updated && edit.getDocument().blocks[1].src==="Appended","Open editor not updated");
    assert((await call("append_text_block",append)).revision===second.revision,"Append replay changed revision");
    let conflict=false;try{await call("append_text_block",{...append,request_id:uuid()});}catch(e){conflict=e.code==="NOCTUA_CONFLICT";}
    assert(conflict,"Stale write accepted");
    const state=clone(edit.getDocument());
    const third=await call("update_text_block",{key:first.key,block_id:"b1",expected_revision:second.revision,expected_text:state.blocks[0].src,text:"Replaced",request_id:uuid()});
    assert(edit.getDocument().blocks[0].src==="Replaced","Text update not reflected");
    result.passed.push("Create under paper, idempotent replay, open editor append/update and stale revision rejection");
    // Real DOM input must remain in the editor and block remote edits until saved.
    const title=w.document.getElementById("title");assert(title,"Title input missing");
    title.value="Unpersisted user edit";title.dispatchEvent(new w.Event("input",{bubbles:true}));
    const dirty=await call("read_note",{key:first.key});assert(dirty.editor_dirty,"Dirty editor omitted");
    let busy=false;try{await call("append_text_block",{key:first.key,expected_revision:third.revision,text:"Must refuse",request_id:uuid()});}catch(e){busy=e.code==="EDITOR_BUSY";}
    assert(busy,"Remote edit overwrote dirty editor");await edit.save();
    const final=await call("read_note",{key:first.key});assert(final.title==="Unpersisted user edit" && !final.editor_dirty,"User edit lost");
    assert(item.attachmentSyncState===Zotero.Sync.Storage.Local.SYNC_STATE_TO_UPLOAD,"Save not queued for native sync");
    result.passed.push("Real dirty-editor input is preserved; remote writes refused until saved; native sync queued");
    const partial=await call("read_note",{key:first.key,limit:1});assert(partial.next_offset===1,"Read pagination missing");
    const backups=await IOUtils.getChildren(PathUtils.join(Zotero.DataDirectory.dir,"noctua-mcp","backups",first.key));assert(backups.length>=2,"Missing backups");
    result.passed.push("Paginated reads and private pre-edit backups");
    // Closed-editor path: read -> replace one block -> read again, through the plugin's storage.save.
    const multi=await call("create_note",{title:"Isolated multi-block note",text:"Block one",request_id:uuid()});
    let rev=multi.revision;
    for(const text of ["Block two","Block three"])rev=(await call("append_text_block",{key:multi.key,expected_revision:rev,text,request_id:uuid()})).revision;
    const before=await call("read_note",{key:multi.key});
    assert(before.revision===rev && before.blocks.length===3 && !before.editor_dirty,"Unexpected multi-block note");
    const target=before.blocks[1],updateArgs={key:multi.key,block_id:target.id,expected_revision:before.revision,expected_text:target.text,text:"Block two, edited",request_id:uuid()};
    const updated=await call("update_text_block",updateArgs);
    assert(updated.saved && updated.revision!==before.revision && !updated.editor_updated,"Closed-note update failed");
    const after=await call("read_note",{key:multi.key});
    assert(after.revision===updated.revision && after.blocks[1].text==="Block two, edited","Re-read does not show the saved update");
    assert(JSON.stringify([after.blocks[0],after.blocks[2]])===JSON.stringify([before.blocks[0],before.blocks[2]]),"Other blocks changed");
    const disk=(await NoctuaNotes.storage.load(Zotero.Items.getByLibraryAndKey(paper.libraryID,multi.key))).doc;
    assert(disk.revision===updated.revision && disk.blocks.map(b=>b.src).join("|")==="Block one|Block two, edited|Block three","Saved source differs");
    result.passed.push("Read -> single text-block update -> re-read on a closed note; other blocks and IDs unchanged; source saved");
    assert(JSON.stringify(await call("update_text_block",updateArgs))===JSON.stringify(updated),"Update replay not idempotent");
    let reused=false;try{await call("update_text_block",{...updateArgs,text:"Other"});}catch(e){reused=e.code==="REQUEST_ID_REUSED";}
    assert(reused,"Reused request_id with different arguments accepted");
    let stale=false;try{await call("update_text_block",{...updateArgs,expected_revision:before.revision,expected_text:"Block two, edited",text:"Stale",request_id:uuid()});}catch(e){stale=e.code==="NOCTUA_CONFLICT";}
    assert(stale,"Stale revision accepted");
    let wrongText=false;try{await call("update_text_block",{...updateArgs,expected_revision:updated.revision,expected_text:"Block two",text:"Wrong",request_id:uuid()});}catch(e){wrongText=e.code==="NOCTUA_CONFLICT";}
    assert(wrongText,"Mismatched original text accepted");
    assert((await call("read_note",{key:multi.key})).revision===updated.revision,"A rejected write changed the note");
    result.passed.push("request_id replay returns the receipt; reuse, stale revision and mismatched original text are rejected without writing");
    // \\noteref: current title, click opens the note, unknown keys and papers are marked, titles stay text.
    const linked=await call("create_note",{title:"Linked <img src=x onerror=alert(1)> concept",text:"Target",request_id:uuid()});
    const linker=await call("create_note",{title:"Linking note",text:`See \\noteref{${linked.key}}, \\noteref{ZZZZZZZZ} and \\noteref{${paper.key}}.`,request_id:uuid()});
    const lw=await NoctuaNotes.open({item:Zotero.Items.getByLibraryAndKey(paper.libraryID,linker.key)});
    for(let n=0;n<100&&!lw.document.querySelector("[data-noctua-note]");n++)await new Promise(r=>setTimeout(r,100));
    const anchors=[...lw.document.querySelectorAll("[data-noctua-note]")];
    assert(anchors.length===1 && anchors[0].textContent==="Linked <img src=x onerror=alert(1)> concept" && !lw.document.querySelector(".nb-view img"),"Note link title wrong or unescaped");
    assert([...lw.document.querySelectorAll(".nb-view .tex-missing")].map(e=>e.textContent).join()==="ZZZZZZZZ?,"+paper.key+"?","Unknown note keys not marked");
    anchors[0].dispatchEvent(new lw.MouseEvent("click",{bubbles:true,cancelable:true}));
    let opened=null;for(let n=0;n<100&&!opened;n++){await new Promise(r=>setTimeout(r,100));opened=[...NoctuaNotes.tabs.values()].find(e=>e.session.item?.key===linked.key&&e.editorWindow?.NoctuaNotesEditor);}
    assert(opened && opened.owner.Zotero_Tabs.selectedID===opened.id,"Clicking a note link did not open the note");
    assert(lw.NoctuaNotesEditor.remoteState().dirty===false && !lw.NoctuaNotesEditor.remoteState().busy,"Clicking a note link changed the linking note");
    result.passed.push("Note links show the current title, open the note, and mark unknown keys");
    const status=async headers=>{try{return (await Zotero.HTTP.request("POST",url,{headers:{"Content-Type":"application/json","Zotero-Allowed-Request":"1",...headers},body:'{"operation":"status"}',successCodes:false})).status;}catch(e){return e.status;}};
    assert(await status({Authorization:"Bearer "+"0".repeat(token.trim().length)})===403,"Wrong token accepted");
    // Disabled by preference: the endpoint is absent (404), as in an unconfigured installation.
    Zotero.Prefs.set("extensions.noctua-notes.mcp.enabled",false,true);NoctuaNotes.mcp.stop();await NoctuaNotes.mcp.start();
    assert(await status({Authorization:"Bearer "+token.trim()})===404,"Disabled bridge still answers");
    Zotero.Prefs.set("extensions.noctua-notes.mcp.enabled",true,true);await NoctuaNotes.mcp.start();
    assert((await call("status")).bridge_version===1,"Bridge did not restart");
    result.passed.push("Wrong token is rejected; a disabled bridge registers no endpoint");
    result.multi_key=multi.key;result.multi_blocks=after.blocks.map(b=>b.id);
    result.key=first.key;result.paper_key=paper.key;result.bridge_port=Zotero.Prefs.get("httpServer.port");
  }catch(e){result.failed.push({message:e.message,stack:e.stack});Zotero.logError(e);}
  result.finished=true;await IOUtils.writeUTF8(resultPath,JSON.stringify(result,null,2));
})();
