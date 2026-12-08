self.onmessage=async({data})=>{
  try {
    self.postMessage({type:'stage',message:'Loading PDF engine…'});
    const {run}=await import('./engine.js');
    self.postMessage({type:'stage',message:'PDF engine ready. Opening document…'});
    const result=await run(new Uint8Array(data.original),data.other?new Uint8Array(data.other):null,data.action,data.mode,(message,current,total)=>self.postMessage({type:'progress',message,current,total}));
    if(result.bytes){
      const a=result.bytes;
      const bytes=a.byteOffset===0&&a.byteLength===a.buffer.byteLength?a.buffer:a.buffer.slice(a.byteOffset,a.byteOffset+a.byteLength);
      self.postMessage({type:'done',report:result.report,bytes},[bytes]);
    }else self.postMessage({type:'done',report:result.report});
  }catch(e){self.postMessage({type:'error',message:String(e?.message||e)});}
};
self.postMessage({type:'stage',message:'Starting local PDF worker…'});
