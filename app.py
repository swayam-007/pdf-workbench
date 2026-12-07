"""Bounded PDF Workbench WSGI adapter; no permanent upload storage."""
import os, sys, json, tempfile, subprocess, threading, zipfile, re, time
from pathlib import Path
from urllib.parse import unquote
ROOT=Path(__file__).resolve().parent
MAX=256*1024*1024
MAX_OUTPUT=384*1024*1024
LOCK=threading.BoundedSemaphore(1)
QUOTA_LOCK=threading.Lock()
QUOTA_WINDOW=3600
QUOTA_LIMIT=12
STARTS=[]
def reserve_job():
    now=time.monotonic()
    with QUOTA_LOCK:
        STARTS[:]=[t for t in STARTS if now-t<QUOTA_WINDOW]
        if len(STARTS)>=QUOTA_LIMIT: return False
        STARTS.append(now)
        return True
HEADERS=[('Cache-Control','no-store'),('X-Content-Type-Options','nosniff'),('Referrer-Policy','no-referrer'),('X-Frame-Options','DENY'),('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")]
def enabled():
    return os.environ.get('PDF_PROCESSING_ENABLED','0')=='1'
def respond(start, status, body, typ='application/json', extra=()):
    if isinstance(body,dict): body=json.dumps(body).encode()
    start(status,HEADERS+[('Content-Type',typ),('Content-Length',str(len(body)))]+list(extra)); return [body]
def copy_exact(stream, path, n):
    with open(path,'wb') as f:
        while n:
            chunk=stream.read(min(n,1024*1024))
            if not chunk: raise ValueError('Incomplete upload')
            f.write(chunk); n-=len(chunk)
    with open(path,'rb') as f:
        if b'%PDF-' not in f.read(1024): raise ValueError('Invalid PDF header')
def application(e,start):
    method,path=e.get('REQUEST_METHOD'),e.get('PATH_INFO')
    if method=='GET' and path=='/': return respond(start,'200 OK',(ROOT/'index.html').read_bytes(),'text/html; charset=utf-8')
    if method=='GET' and path=='/health': return respond(start,'200 OK',{'ok':True,'processing_enabled':enabled()})
    if method!='POST' or path not in ('/api/remove','/api/add','/api/replace','/api/verify','/api/verify-numbered'): return respond(start,'404 Not Found',{'error':'Not found'})
    if not enabled(): return respond(start,'503 Service Unavailable',{'error':'PDF processing is disabled pending launch review.'})
    if e.get('HTTP_X_WORKBENCH')!='1' or e.get('CONTENT_TYPE')!='application/octet-stream': return respond(start,'400 Bad Request',{'error':'Invalid request'})
    if not LOCK.acquire(blocking=False): return respond(start,'429 Too Many Requests',{'error':'Server busy; retry this file later'})
    try:
        action=path.split('/')[-1]; total=int(e.get('CONTENT_LENGTH') or 0); first=int(e.get('HTTP_X_ORIGINAL_BYTES') or total)
        if not 0<first<=MAX or not 0<total<=2*MAX or (not action.startswith('verify') and first!=total) or (action.startswith('verify') and not 0<total-first<=MAX): raise ValueError('Limit: 256 MiB per PDF')
        mode=e.get('HTTP_X_EDGES','all')
        if mode not in ('all','bottom'): raise ValueError('Invalid edge mode')
        if not reserve_job(): return respond(start,'429 Too Many Requests',{'error':'Hourly beta capacity reached; please use the local tool or try again later'})
        with tempfile.TemporaryDirectory(prefix='pdfworkbench-') as tmp:
            src,dst=Path(tmp)/'original.pdf',Path(tmp)/'processed.pdf'
            copy_exact(e['wsgi.input'],src,first)
            if action.startswith('verify'): copy_exact(e['wsgi.input'],dst,total-first)
            try:
                cp=subprocess.run([sys.executable,str(ROOT/'worker.py'),action,str(src),str(dst),mode],capture_output=True,text=True,timeout=240)
            except subprocess.TimeoutExpired: return respond(start,'422 Unprocessable Entity',{'error':'Processing time limit reached; use the local version for large PDFs'})
            if cp.returncode: return respond(start,'422 Unprocessable Entity',{'error':'PDF could not be safely processed (invalid, protected, signed, too large or resource limit exceeded)'})
            report=json.loads(cp.stdout.strip().splitlines()[-1]); report['status']='FAIL' if report['issues'] else ('REVIEW' if report['remaining'] or (report['unidentified'] and action in ('remove','verify')) or report.get('notes') else 'PASS')
            if action.startswith('verify') or report['status']=='FAIL': return respond(start,'200 OK',report)
            name=unquote(e.get('HTTP_X_FILENAME','processed.pdf')).replace('\\','/').split('/')[-1]
            name=re.sub(r'[\x00-\x1f\x7f]','_',name)[:180]
            if not name.lower().endswith('.pdf'): name='processed.pdf'
            if dst.stat().st_size>MAX_OUTPUT: raise ValueError('Output too large')
            out=tempfile.TemporaryFile(mode="w+b")
            with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_STORED) as z:
                z.write(dst,name); z.writestr('Verification_Report.json',json.dumps(report,indent=2))
            size=out.tell(); out.seek(0)
            start('200 OK',HEADERS+[('Content-Type','application/zip'),('Content-Length',str(size)),('Content-Disposition','attachment; filename="verified-pdf.zip"'),('X-Result',report['status']),('X-Pages',str(report['pages'])),('X-Removed',str(report['removed'])),('X-Remaining',str(report['remaining'])),('X-Added',str(report.get('added',0)))])
            def chunks():
                try:
                    while True:
                        part=out.read(1024*1024)
                        if not part: break
                        yield part
                finally: out.close()
            return chunks()
    except (ValueError,TypeError): return respond(start,'400 Bad Request',{'error':'Invalid upload or size limit exceeded'})
    except Exception: return respond(start,'500 Internal Server Error',{'error':'Unexpected processing error; no output released'})
    finally: LOCK.release()
if __name__=='__main__':
    from wsgiref.simple_server import make_server
    make_server('127.0.0.1',8080,application).serve_forever()
