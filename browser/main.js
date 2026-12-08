const $=id=>document.getElementById(id);
let worker=null,busy=false,cancelled=false,urls=[],rejectCurrent=null;
$('action').onchange=()=>{const pair=$('action').value.startsWith('verify');$('pair').hidden=!pair;$('files').multiple=!pair;};
function download(parent,blob,name,label){
 const u=URL.createObjectURL(blob);urls.push(u);const a=document.createElement('a');a.href=u;a.download=name;a.textContent=label;parent.append(a);
}
function text(parent,tag,value){const el=document.createElement(tag);el.textContent=value;parent.append(el);return el;}
function process(original,other,action,mode,item){
 return new Promise((resolve,reject)=>{
  const detail=text(item,'p','Starting local engine…');
  let timer,clock,last=performance.now(),stage='Starting local engine…',settled=false;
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
   worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
   worker.onmessage=({data:m})=>{
    if(m.type==='stage'||m.type==='progress'){heartbeat(m.message);if(m.type==='progress'){$('progress').max=m.total;$('progress').value=m.current;}return;}
    if(m.type==='error')finish(Error(m.message));else if(m.type==='done'){detail.textContent='Completed in '+((performance.now()-started)/1000).toFixed(1)+'s';finish(null,m);}
   };
   worker.onerror=e=>finish(Error(e.message||'Browser worker failed to start. Open the developer console for details.'));
   worker.onmessageerror=()=>finish(Error('Could not read browser worker result.'));
   worker.postMessage({original,other,action,mode},other?[original,other]:[original]);
  }catch(e){finish(e);}
 });
}
$('cancel').onclick=()=>{cancelled=true;rejectCurrent?.(Error('Cancelled'));};
$('start').onclick=async()=>{
 if(busy)return;
 const action=$('action').value,mode=$('mode').value,files=[...$('files').files],other=$('other').files[0];
 if(!files.length||(action.startsWith('verify')&&(files.length!==1||!other))){$('status').textContent='Select the required files.';return;}
 busy=true;cancelled=false;$('start').disabled=true;$('cancel').disabled=false;
 for(const u of urls)URL.revokeObjectURL(u);urls=[];$('results').replaceChildren();
 try{
  for(const f of files){
   if(cancelled)break;
   $('progress').value=0;
   const item=document.createElement('div');item.className='result';$('results').append(item);text(item,'strong',f.name);
   try{
    if(f.size>256*1024*1024||(action.startsWith('verify')&&other.size>256*1024*1024))throw Error('256 MiB per PDF limit.');
    $('status').textContent='Reading '+f.name;
    const original=await f.arrayBuffer(),second=action.startsWith('verify')?await other.arrayBuffer():null;
    if(cancelled)break;
    const result=await process(original,second,action,mode,item),r=result.report;
    const status=text(item,'p',r.status+' | '+r.pages+' pages | '+(r.removed??0)+' removed | '+(r.added??0)+' numbered | '+(r.remaining??0)+' old numbers remaining');status.className=r.status.toLowerCase();
    if(r.status==='REVIEW')text(item,'p','Some pages had no recognized number or retained numbers. Review manually.');
    if(r.warnings?.length)text(item,'p',r.warnings.join(' ')).className='review';
    if(r.notes?.length)text(item,'pre',r.notes.join('\n'));
    if(r.issues?.length)text(item,'pre',r.issues.join('\n'));
    if(result.bytes&&r.status!=='FAIL')download(item,new Blob([result.bytes],{type:'application/pdf'}),f.name,'Download processed PDF');
    download(item,new Blob([JSON.stringify(r,null,2)],{type:'application/json'}),f.name+'.verification.json','Verification report');
   }catch(e){text(item,'p','FAIL: '+e.message).className='fail';}
  }
  $('status').textContent=cancelled?'Cancelled.':'Finished. Review the results below.';
 }finally{busy=false;$('start').disabled=false;$('cancel').disabled=true;}
};
