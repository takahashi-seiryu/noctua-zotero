"use strict";

// All mutations enter the existing Noctua storage layer; never edit a WebDAV ZIP.
var NoctuaMCPBridge = (() => {
  const ENDPOINT = "/noctua-mcp/v1";
  const fail = (code, message) => { throw Object.assign(new Error(message), {code}); };
  const key = value => {
    if (typeof value !== "string" || !/^[A-Z0-9]{8}$/.test(value)) fail("INVALID_ARGUMENT", "Use an eight-character Zotero item key.");
    return value;
  };
  const text = (value, max, name) => {
    if (typeof value !== "string" || value.length > max) fail("INVALID_ARGUMENT", `Invalid ${name}.`);
    return value;
  };
  const equal = (a, b) => {
    if (typeof a !== "string" || a.length !== b.length) return false;
    let diff = 0; for (let i=0; i<a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  };
  const loopbackHost = host => typeof host === "string" && /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(host);
  function create({Zotero:Z, storage, model, tabs, opening=new Map(), restoreInstallPref, uuid, IOUtils:io, PathUtils:paths}) {
    const locks = new Set();
    const libraryID = Z.Libraries.userLibraryID;
    const privateDir = paths.join(Z.DataDirectory.dir, "noctua-mcp");
    const file = (...parts) => paths.join(privateDir, ...parts);
    async function write(path, value) {
      await io.makeDirectory(paths.parent(path), {ignoreExisting:true, permissions:0o700});
      await io.writeUTF8(path, JSON.stringify(value), {tmpPath:path+".tmp", permissions:0o600});
      await io.setPermissions(path,0o600);
    }
    function source(k) {
      const item = Z.Items.getByLibraryAndKey(libraryID, key(k));
      if (!item || item.deleted || !storage.isSource(item) || (item.parentID && Z.Items.get(item.parentID)?.deleted)) fail("NOT_FOUND", "No live Noctua source with that key.");
      return item;
    }
    function editor(item) {
      if(opening.has(item.libraryID+"/"+item.key))fail("EDITOR_BUSY","The note is opening. Retry after its editor is ready.");
      const entries = [...tabs.values()].filter(e => e.session.item?.key === item.key && e.session.libraryID === libraryID);
      if (entries.length > 1) fail("EDITOR_BUSY", "Multiple editors are open for this note. Close extra editors first.");
      if (!entries.length) return null;
      const api = entries[0].editorWindow?.NoctuaNotesEditor;
      if (!api?.remoteState || !api?.applyRemote) fail("EDITOR_BUSY", "The note editor is opening or closing. Retry after it is ready.");
      return api;
    }
    function metadata(item) {
      const parent = item.parentID ? Z.Items.get(item.parentID) : null;
      return {key:item.key, title:item.getField("title"), paper_key:parent?.key || null,
        paper_title:parent?.getField("title") || null,
        tags:[...new Set([...(item.getTags?.() || []), ...(parent?.getTags?.() || [])].map(t=>t.tag))]};
    }
    async function snapshot(item) {
      const api = editor(item);
      const loaded = await storage.load(item);
      const state = api?.remoteState();
      return {saved:loaded.doc, doc:state?.doc || loaded.doc, state, api};
    }
    function blockView(b) {
      if (b.type === "text") return {id:b.id, type:b.type, text:b.src};
      if (b.type === "ink") return {id:b.id, type:b.type, strokes:b.strokes.length, text:"[handwritten drawing]"};
      return {id:b.id, type:b.type, caption:b.caption || "", text:"[image]"};
    }
    async function read(args) {
      const item = source(args.key), s = await snapshot(item);
      const offset = args.offset ?? 0, limit = args.limit ?? 20;
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) fail("INVALID_ARGUMENT", "Use offset >= 0 and limit between 1 and 100.");
      const blocks = []; let chars = 0;
      for (const b of s.doc.blocks.slice(offset, offset+limit)) {
        const v = blockView(b), n = (v.text || "").length;
        if (blocks.length && chars+n > 800000) break;
        chars += n; blocks.push(v);
      }
      return {...metadata(item), title:s.doc.title, revision:s.saved.revision, preamble:s.doc.preamble,
        updated:s.doc.updated, editor_dirty:!!s.state?.dirty, editor_busy:!!s.state?.busy,
        draft_available:!!(await storage.getDraft(s.saved.id)), blocks, total_blocks:s.doc.blocks.length,
        next_offset:offset+blocks.length < s.doc.blocks.length ? offset+blocks.length : null,
        source:"live-zotero", sync:"not_verified"};
    }
    async function list(args) {
      const limit = args.limit ?? 50, offset = args.offset ?? 0;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) fail("INVALID_ARGUMENT", "Invalid pagination.");
      const query = text(args.query ?? "", 1000, "query").toLowerCase();
      if (args.tag != null) text(args.tag, 500, "tag");
      const notes = [];
      for (const item of await Z.Items.getAll(libraryID, false, false, false)) {
        if (!storage.isSource(item) || item.deleted || (item.parentID && Z.Items.get(item.parentID)?.deleted)) continue;
        const meta = metadata(item);
        if (args.tag && !meta.tags.includes(args.tag)) continue;
        if (query) {
          try {
            const {doc} = await snapshot(item);
            const content = [doc.title, doc.preamble, ...doc.blocks.filter(b=>b.type==="text").map(b=>b.src)].join("\n");
            const at = content.toLowerCase().indexOf(query);
            if (at < 0) continue;
            meta.snippet = content.slice(Math.max(0,at-80), at+query.length+80);
          } catch (e) { meta.error = "Source unavailable; search content could not be checked."; }
        }
        notes.push(meta);
      }
      return {source:"live-zotero", count:notes.length, notes:notes.slice(offset,offset+limit),
        next_offset:offset+limit < notes.length ? offset+limit : null};
    }
    async function mutate(operation, args) {
      const creating = operation === "create_note";
      const k = creating ? "create" : key(args.key);
      if (locks.has(k) || locks.has(args.request_id)) fail("EDITOR_BUSY", "A remote operation is already in progress. Retry with the same request ID.");
      if (!/^[a-f0-9-]{36}$/i.test(args.request_id || "")) fail("INVALID_ARGUMENT", "Supply a UUID request_id; reuse it only when retrying the identical request.");
      const receipt = file("requests", args.request_id.toLowerCase()+".json");
      const signature = JSON.stringify({operation,args});
      locks.add(k); locks.add(args.request_id);
      try {
        if (await io.exists(receipt)) {
          const old = JSON.parse(await io.readUTF8(receipt));
          if (old.signature !== signature) fail("REQUEST_ID_REUSED", "That request ID belongs to different arguments.");
          if (old.state !== "complete") fail("OUTCOME_UNKNOWN", "A previous attempt may have saved. Read the note or inspect newly created notes before making another request.");
          return old.result;
        }
        let session, doc, api, revision = "";
        if (creating) {
          doc = model.blank(uuid()); doc.title = text(args.title, 500, "title");
          doc.blocks[0].src = text(args.text ?? "", 500000, "text");
          let parent = null, collection = null;
          if (args.parent_key) {
            parent = Z.Items.getByLibraryAndKey(libraryID,key(args.parent_key));
            if (!parent?.isRegularItem() || parent.deleted) fail("NOT_FOUND", "Parent must be a live paper in My Library.");
          }
          if (args.collection_key) {
            collection = Z.Collections.getByLibraryAndKey(libraryID,key(args.collection_key));
            if (!collection || collection.deleted || parent) fail("INVALID_ARGUMENT", "Use a live collection for a standalone note, or a parent paper.");
          }
          session = {id:doc.id, item:null, libraryID, parentID:parent?.id || null, collectionID:collection?.id || null};
        } else {
          const item = source(k), s = await snapshot(item);
          api = s.api; doc = s.saved;
          revision = text(args.expected_revision,100,"expected revision");
          model.assertRevision(doc,revision);
          if (s.state?.dirty || s.state?.busy || await storage.getDraft(doc.id) || storage.pendingSave({id:doc.id,item})) fail("EDITOR_BUSY", "Unsaved changes, a recovery draft or a save is present. Resolve it in Noctua, then read the note again.");
          session = {id:doc.id, item, libraryID};
        }
        if (operation === "append_text_block") doc.blocks.push({id:"b"+uuid(),type:"text",src:text(args.text,500000,"text")});
        if (operation === "update_text_block") {
          const b = doc.blocks.find(b=>b.id===args.block_id);
          if (!b || b.type !== "text") fail("NOT_FOUND", "Select an existing text block.");
          if (b.src !== text(args.expected_text,500000,"expected text")) fail("NOCTUA_CONFLICT", "The block text changed. Read it again before editing.");
          b.src = text(args.text,500000,"text");
        }
        doc = model.validate(doc);
        // No write is retried after an uncertain crash. Journal before committing.
        if (!creating) {
          const original = (await storage.load(session.item)).doc;
          model.assertRevision(original,revision);
          const backup = file("backups",k,uuid()+".json");
          await write(backup,original);
        }
        await write(receipt,{signature,state:"pending"});
        let result;
        try {
          // Opening/closing and user edits can happen while backup/journal I/O awaits.
          if(!creating) {
            if(await storage.getDraft(session.id))fail("EDITOR_BUSY","Resolve the local recovery draft before remote editing.");
            api=editor(session.item);
          }
          const saved = api ? await api.applyRemote(doc,revision) : await storage.save(session,doc,revision);
          result = {key:saved.sourceKey, title:saved.doc.title, revision:saved.doc.revision,
            updated:saved.doc.updated, request_id:args.request_id, saved:true,
            sync:"queued_not_verified", editor_updated:!!api};
        } catch (e) {
          // Conservatively preserve pending when commit/rollback outcome is uncertain.
          if (["NOCTUA_CONFLICT","EDITOR_BUSY"].includes(e.code)) {
            result = {error:{code:e.code,message:e.message}};
          } else fail("OUTCOME_UNKNOWN", "Saving failed or its outcome is uncertain. Read the note and inspect its recovery draft before retrying.");
        }
        await write(receipt,{signature,state:"complete",result});
        return result;
      } finally { locks.delete(k); locks.delete(args.request_id); }
    }
    async function dispatch(operation,args={}) {
      if (operation === "status") return {bridge_version:1, source:"live-zotero", writes:true, sync:"not_verified"};
      if (operation === "list_notes") return list(args);
      if (operation === "read_note") return read(args);
      if (operation === "list_tags") {
        const prefix = text(args.prefix ?? "",500,"prefix").toLowerCase(), counts = new Map();
        for (const item of await Z.Items.getAll(libraryID,false,false,false)) {
          if(item.deleted)continue;
          for(const {tag} of item.getTags())if(tag.toLowerCase().startsWith(prefix))counts.set(tag,(counts.get(tag)||0)+1);
        }
        return {source:"live-zotero",tags:[...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])).map(([tag,items])=>({tag,items}))};
      }
      if (operation === "get_paper") {
        const item=Z.Items.getByLibraryAndKey(libraryID,key(args.key));
        if(!item || item.deleted || !item.isRegularItem())fail("NOT_FOUND","Select a live paper in My Library.");
        const field=name=>{try{return item.getField(name)||"";}catch(_){return "";}};
        return {source:"live-zotero",key:item.key,title:field("title"),date:field("date"),doi:field("DOI"),
          url:field("url"),abstract:field("abstractNote"),tags:item.getTags().map(t=>t.tag),
          authors:item.getCreators().map(c=>c.name || [c.firstName,c.lastName].filter(Boolean).join(" ")),
          attachments:item.getAttachments().map(id=>Z.Items.get(id)).filter(a=>!a.deleted).map(a=>({key:a.key,title:a.getField("title"),type:a.attachmentContentType}))};
      }
      if (["create_note","append_text_block","update_text_block"].includes(operation)) return mutate(operation,args);
      fail("INVALID_ARGUMENT", "Unsupported bridge operation.");
    }
    return {dispatch, async start() {
      if (Z.Prefs.get("extensions.noctua-notes.mcp.enabled",true) !== true) return;
      const tokenPath = paths.join(Z.DataDirectory.dir,"noctua-mcp-token");
      let token;
      if (await io.exists(tokenPath)) token = (await io.readUTF8(tokenPath)).trim();
      else { token=uuid()+uuid(); await io.writeUTF8(tokenPath,token,{permissions:0o600}); }
      await io.setPermissions(tokenPath,0o600);
      if (token.length < 64) fail("INVALID_CONFIG", "Invalid Noctua MCP token file.");
      const Endpoint = function() {};
      Endpoint.prototype = {supportedMethods:["POST"], supportedDataTypes:["application/json"],
        permitBookmarklet:false, async init(request) {
          const h=request.headers;
          // Loopback clients only: no browser origin, a loopback Host header and the private token.
          if (h.origin || !loopbackHost(h.host) || !equal(h.authorization || "","Bearer "+token)) return [403,"application/json",JSON.stringify({error:{code:"FORBIDDEN",message:"Local bridge authentication required."}})];
          try {
            if (!request.data || typeof request.data !== "object" || JSON.stringify(request.data).length > 2200000) fail("INVALID_ARGUMENT","Invalid request or request too large.");
            return [200,"application/json",JSON.stringify(await dispatch(request.data.operation,request.data.args || {}))];
          } catch (e) {
            return [200,"application/json",JSON.stringify({error:{code:e.code || "BRIDGE_ERROR",message:e.code ? e.message : "Noctua could not process this request. Check Zotero's error log."}})];
          }
        }};
      Z.Server.Endpoints[ENDPOINT]=Endpoint;
      this.stop=()=>{if(Z.Server.Endpoints[ENDPOINT]===Endpoint)delete Z.Server.Endpoints[ENDPOINT];};
      // The SSH installer temporarily enables discovery of this one new XPI.
      // Restore the exact prior discovery policy in the running preferences service.
      const marker=paths.join(Z.DataDirectory.dir,"noctua-mcp-install-state.json");
      if(restoreInstallPref && await io.exists(marker)) {
        const state=JSON.parse(await io.readUTF8(marker));
        const names=["extensions.autoDisableScopes","extensions.startupScanScopes"];
        const logging="extensions.logging.enabled";
        if(Object.keys(state).some(n=>!names.includes(n) && n!==logging) || names.some(n=>!Object.hasOwn(state,n) ||
          !(state[n]===null || Number.isInteger(state[n]) && state[n]>=0 && state[n]<=31)) ||
          Object.hasOwn(state,logging) && !(state[logging]===null || typeof state[logging]==="boolean"))fail("INVALID_CONFIG","Invalid installation recovery state.");
        for(const name of Object.keys(state))restoreInstallPref(name,state[name]);
        await io.remove(marker,{ignoreAbsent:true});
      }
    }};
  }
  return {create,ENDPOINT};
})();
if(typeof module!=="undefined")module.exports=NoctuaMCPBridge;
