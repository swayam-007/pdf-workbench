import {writeZip} from './batch-zip.js';
const $=id=>document.getElementById(id);
let worker=null,busy=false,cancelled=false,urls=[],rejectCurrent=null,storage=null;
async function newStorage(){
 if(!navigator.storage?.getDirectory)throw Error('Local disk storage is unavailable in this browser.');
 const root=await navigator.storage.getDirectory(),name='pdf-workbench-'+crypto.randomUUID();
 const dir=await root.getDirectoryHandle(name,{create:true});
 try{sessionStorage.setItem('pdf-workbench-local-dir',name);}catch{}
 return {root,name,dir};
}
async function cleanStorage(){
 for(const u of urls)URL.revokeObjectURL(u);urls=[];
 if(storage){const old=storage;storage=null;await old.root.removeEntry(old.name,{recursive:true}).catch(()=>{});try{sessionStorage.removeItem('pdf-workbench-local-dir');}catch{}}
}
async function storeFile(dir,name,data){
 const h=await dir.getFileHandle(name,{create:true}),w=await h.createWritable();
 try{
  const a=data instanceof Uint8Array?data:new Uint8Array(data);
  for(let i=0;i<a.length;i+=1024*1024)await w.write(a.subarray(i,i+1024*1024));
  await w.close();
 }catch(e){await w.abort().catch(()=>{});await dir.removeEntry(name).catch(()=>{});throw e;}
 return h;
}
// A reload after a crash can leave this tab's temporary files behind.
const staleCleanup=(async()=>{
 try{
  if(performance.getEntriesByType('navigation')[0]?.type!=='reload')return;
  const old=sessionStorage.getItem('pdf-workbench-local-dir');
  if(old&&/^pdf-workbench-[0-9a-f-]{36}$/.test(old)){
   const root=await navigator.storage.getDirectory();
   await root.removeEntry(old,{recursive:true}).catch(()=>{});
   sessionStorage.removeItem('pdf-workbench-local-dir');
  }
 }catch{}
})();
const clear=document.createElement('button');
clear.type='button';clear.textContent='Clear local results';clear.hidden=true;
$('results').after(clear);
clear.onclick=async()=>{if(busy)return;await cleanStorage();$('results').replaceChildren();$('status').textContent='Local results cleared.';clear.hidden=true;};
$('action').onchange=()=>{const pair=$('action').value.startsWith('verify');$('pair').hidden=!pair;$('files').multiple=!pair;};
function download(parent,blob,name,label){
 const u=URL.createObjectURL(blob);urls.push(u);const a=document.createElement('a');a.href=u;a.download=name;a.textContent=label;parent.append(a);
}
function text(parent,tag,value){const el=document.createElement(tag);el.textContent=value;parent.append(el);return el;}
function process(original,other,action,mode,item,dir=null,fileKey=null){
 return new Promise((resolve,reject)=>{
  const detail=text(item,'p','Starting local engine…');
  let timer,clock,last=performance.now(),stage='Starting local engine…',settled=false,scratch=null;
  const started=performance.now();
  function finish(error,result){
   if(settled)return;settled=true;clearTimeout(timer);clearInterval(clock);
   worker?.terminate();worker=null;rejectCurrent=null;
   if(error)reject(error);else resolve(result);
  }
  function heartbeat(message){
   stage=message;last=performance.now();
   detail.textContent=stage;$('status').textContent=stage;
   clearTimeout(timer);
   timer=setTimeout(()=>finish(Error('No progress for 180 seconds at: '+stage+'. Try a smaller PDF or the desktop version. No unverified output was released.')),180000);
  }
  rejectCurrent=error=>finish(error);
  try{
   heartbeat(stage);
   clock=setInterval(()=>{detail.textContent=stage+' · '+Math.floor((performance.now()-started)/1000)+'s elapsed'+(performance.now()-last>15000?' · still working on this step':'');},1000);
   function launch(phase,second,editInfo){
    worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
    worker.onmessage=async({data:m})=>{
     if(settled)return;
     if(m.type==='stage'||m.type==='progress'){heartbeat(m.message);if(m.type==='progress'){$('progress').max=m.total;$('progress').value=m.current;}return;}
     if(m.type==='edited'){
      worker.terminate();worker=null;
      heartbeat('Starting verification with fresh memory…');
      try{
       if(dir){
        scratch=await storeFile(dir,fileKey,m.bytes);m.bytes=null;
        const staged=await scratch.getFile();
        if(settled){await dir.removeEntry(fileKey).catch(()=>{});return;}
        launch('finalize',staged,m.editInfo);
       }else launch('finalize',m.bytes,m.editInfo);
      }catch(e){if(settled&&dir)await dir.removeEntry(fileKey).catch(()=>{});finish(e);}
      return;
     }
     if(m.type==='error')finish(Error(m.message));else if(m.type==='done'){detail.textContent='Completed in '+((performance.now()-started)/1000).toFixed(1)+'s';if(scratch&&m.report?.status!=='FAIL')m.fileHandle=scratch;finish(null,m);}
    };
    worker.onerror=e=>finish(Error(e.message||'Browser worker failed to start. Open the developer console for details.'));
    worker.onmessageerror=()=>finish(Error('Could not read browser worker result.'));
    worker.postMessage({original,other:second,action,mode,phase,editInfo},second instanceof ArrayBuffer?[second]:[]);
   }
   launch(original.size>=32*1024*1024&&!action.startsWith('verify')?'edit':'normal',other);
  }catch(e){finish(e);}
 });
}
$('cancel').onclick=()=>{cancelled=true;rejectCurrent?.(Error('Cancelled'));};
$('start').onclick=async()=>{
 if(busy)return;
 const action=$('action').value,mode=$('mode').value,files=[...$('files').files],other=$('other').files[0];
 if(!files.length||(action.startsWith('verify')&&(files.length!==1||!other))){$('status').textContent='Select the required files.';return;}
 busy=true;cancelled=false;$('start').disabled=true;$('cancel').disabled=false;
 await staleCleanup;await cleanStorage();$('results').replaceChildren();clear.hidden=true;
 const batch=files.length>1&&!action.startsWith('verify'), outputs=[];
 const summary=batch?document.createElement('div'):null;
 if(summary){summary.className='result';$('results').append(summary);text(summary,'strong','Batch download');text(summary,'p','Collecting processed PDFs…');}
 try{
  if(!action.startsWith('verify')){
   try{storage=await newStorage();clear.hidden=false;}catch(e){
    if(batch){$('status').textContent='Batch export requires local disk storage. Try normal (non-private) Chrome or Edge, or process one PDF at a time.';return;}
   }
  }
  for(const f of files){
   if(cancelled)break;
   $('progress').value=0;
   const item=document.createElement('div');item.className='result';$('results').append(item);text(item,'strong',f.name);
   const fileKey='verified-'+crypto.randomUUID()+'.pdf';let retained=false;
   try{
    if(f.size>256*1024*1024||(action.startsWith('verify')&&other.size>256*1024*1024))throw Error('256 MiB per PDF limit.');
    $('status').textContent='Reading '+f.name;
    const original=f,second=action.startsWith('verify')?other:null;
    if(cancelled)break;
    const result=await process(original,second,action,mode,item,storage?.dir,fileKey),r=result.report;
    const status=text(item,'p',r.status+' | '+r.pages+' pages | '+(r.removed??0)+' removed | '+(r.added??0)+' numbered | '+(r.remaining??0)+' old numbers remaining');status.className=r.status.toLowerCase();
    if(r.status==='REVIEW')text(item,'p','Some pages had no recognized number or retained numbers. Review manually.');
    if(r.notes?.length)text(item,'pre',r.notes.join('\n'));
    if(r.issues?.length)text(item,'pre',r.issues.join('\n'));
    if((result.bytes||result.fileHandle)&&r.status!=='FAIL'){
      if(storage){
       const handle=result.fileHandle||await storeFile(storage.dir,fileKey,result.bytes);
       result.bytes=null;result.fileHandle=null;
       outputs.push({name:f.name,handle,item,key:fileKey});retained=true;
       if(!batch)download(item,await handle.getFile(),f.name,'Download processed PDF');
      }else download(item,new Blob([result.bytes],{type:'application/pdf'}),f.name,'Download processed PDF');
    }
    download(item,new Blob([JSON.stringify(r,null,2)],{type:'application/json'}),f.name+'.verification.json','Verification report');
   }catch(e){const message=/realloc|out of memory|allocation failed|memory access out of bounds/i.test(e.message)?'Browser ran out of memory. No unverified PDF was released. Try this file by itself, or use the desktop tool.':e.message;text(item,'p','FAIL: '+message).className='fail';}finally{if(storage&&!retained)await storage.dir.removeEntry(fileKey).catch(()=>{});}
  }
  if(batch){
   summary.replaceChildren();text(summary,'strong','Batch download');
   text(summary,'p',outputs.length+' of '+files.length+' PDFs available. '+(outputs.length!==files.length?'Unprocessed or failed files are excluded. ':'')+'Original filenames retained.');
   if(outputs.length){
    $('status').textContent='Preparing your ZIP folder locally…';
    await new Promise(resolve=>setTimeout(resolve,0));
    try{
     const archive=await storage.dir.getFileHandle('batch.zip',{create:true}),sink=await archive.createWritable();
     try{
      const entries=[];for(const o of outputs)entries.push({name:o.name,file:await o.handle.getFile()});
      await writeZip(entries,sink,(i,n)=>{$('status').textContent='Packaging '+i+' of '+n+' PDFs locally…';});
      await sink.close();
     }catch(e){await sink.abort().catch(()=>{});throw e;}
     download(summary,await archive.getFile(),'Processed PDFs.zip','Download all processed PDFs (ZIP)');
     for(const o of outputs)await storage.dir.removeEntry(o.key).catch(()=>{});
    }catch(e){text(summary,'p',e.message).className='review';for(const o of outputs)download(o.item,await o.handle.getFile(),o.name,'Download processed PDF');}
   }
  }
  $('status').textContent=cancelled?'Cancelled. Completed files are available.':'Finished. Review the results below.';
 }finally{busy=false;$('start').disabled=false;$('cancel').disabled=true;}
};
