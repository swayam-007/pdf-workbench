"""PDF Workbench verification engine."""
import sys, os, re, json, hashlib, shutil, subprocess, threading, time, secrets, webbrowser, queue, tempfile
from pathlib import Path
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import pymupdf as pdf

PAT = re.compile(r'\s*Page\s+\d+\s+(?:of|/)\s*\d+\s*', re.I)

def lines(page):
    result=[]
    for b in page.get_text('rawdict', flags=pdf.TEXTFLAGS_RAWDICT & ~pdf.TEXT_PRESERVE_IMAGES)['blocks']:
        for line in b.get('lines',[]):
            chars=[c for s in line['spans'] for c in s['chars']]
            nonspace=[c for c in chars if not c['c'].isspace()]
            if not nonspace: continue
            r=pdf.Rect(nonspace[0]['bbox'])
            for c in nonspace[1:]: r |= pdf.Rect(c['bbox'])
            result.append((''.join(c['c'] for c in chars).strip(),r))
    return result

def edge(page,r,mode):
    v=r*page.rotation_matrix; p=page.rect
    bottom=v.y0 >= p.y1-35
    return bottom or (mode=='all' and (v.y1<=p.y0+35 or v.x1<=p.x0+35 or v.x0>=p.x1-35))

def candidates(page, ls, mode):
    return [(t,r) for t,r in ls if PAT.fullmatch(t) and edge(page,r,mode)]

def geometry(p):
    return (tuple(p.rect),tuple(p.mediabox),tuple(p.cropbox),p.rotation)

def rounded(x): return tuple(round(float(v),3) for v in x)

def imgs(p,cache):
    # Decoded image digest + placement; separately hash original embedded image streams.
    visible=Counter((i['digest'],i['width'],i['height'],rounded(i['bbox']),rounded(i['transform'])) for i in p.get_image_info(hashes=True))
    def stream(x):
        if not x: return None
        if x not in cache: cache[x]=hashlib.sha256(p.parent.xref_stream_raw(x) or b'').hexdigest()
        return cache[x]
    embedded=Counter((stream(i[0]),stream(i[1]),i[2],i[3],i[4]) for i in p.get_images(full=True))
    return visible,embedded

def linkset(p):
    return Counter(str(sorted((k,rounded(v) if isinstance(v,(pdf.Rect,pdf.Point)) else v) for k,v in d.items() if k not in ('xref','id'))) for d in p.get_links())

def annset(p):
    return Counter((a.type[0],rounded(a.rect),str(a.info)) for a in (p.annots() or []))

def widgets(p):
    return Counter((w.field_name,w.field_type,str(w.field_value),rounded(w.rect)) for w in (p.widgets() or []))

def outside(a,b,rects):
    if (a.width,a.height,a.n,a.x,a.y)!=(b.width,b.height,b.n,b.x,b.y): return False
    aa,bb=a.samples,b.samples
    if aa==bb: return True
    if not rects: return False
    w,h,n=a.width,a.height,a.n
    for y in range(h):
        spans=sorted((max(0,min(w,int(r.x0-a.x)-2)),max(0,min(w,int(r.x1-a.x)+3))) for r in rects if r.y0-a.y-2<=y<=r.y1-a.y+2)
        x=0; startrow=y*w*n
        for s,e in spans:
            if s>x and aa[startrow+x*n:startrow+s*n]!=bb[startrow+x*n:startrow+s*n]: return False
            x=max(x,e)
        if aa[startrow+x*n:startrow+w*n]!=bb[startrow+x*n:startrow+w*n]: return False
    return True

def progress(message):
    print(json.dumps({"progress":message}),flush=True)

def verify(src,dst,mode,numbered=False):
    issues=[]; removed=remaining=unidentified=added=0; total=0
    with pdf.open(src) as a,pdf.open(dst) as b:
        if a.needs_pass or b.needs_pass: raise ValueError('Password protected PDF')
        total=len(a)
        if len(a)!=len(b): return dict(pages=total,removed=0,remaining=0,unidentified=0,issues=[f'Page count differs: {len(a)} vs {len(b)}'])
        ca,cb={},{}
        for i,(p,q) in enumerate(zip(a,b),1):
            prefix=f'Page {i}: '
            progress(f'Verifying page {i}/{total}: text and geometry')
            if geometry(p)!=geometry(q): issues.append(prefix+'geometry/rotation changed'); continue
            l,m=lines(p),lines(q); old=candidates(p,l,mode); new=candidates(q,m,mode)
            oldids={(t,tuple(r)) for t,r in old}; newids={(t,tuple(r)) for t,r in new}
            if [t for t,r in l if (t,tuple(r)) not in oldids] != [t for t,r in m if (t,tuple(r)) not in newids]: issues.append(prefix+'non-number text changed')
            newcount=Counter((t,rounded(r)) for t,r in new)
            oldcount=Counter((t,rounded(r)) for t,r in old)
            if numbered:
                expected, area, point = number_layout(q,i,total)
                if len(new)!=1 or new[0][0]!=expected or not area.contains(new[0][1]*q.rotation_matrix):
                    issues.append(prefix+'expected exactly one sequential bottom-right page number')
                else:
                    added+=1
            elif newcount-oldcount: issues.append(prefix+'new or moved page-number text')
            missing=oldcount-newcount; masks=[]
            for t,r in old:
                k=(t,rounded(r))
                if missing[k]>0: masks.append(r*p.rotation_matrix); missing[k]-=1
            removed+=len(masks)
            if numbered:
                for t,r in new:
                    if (t,rounded(r)) not in oldcount: masks.append(r*q.rotation_matrix)
            else: remaining+=len(new)
            if not old: unidentified+=1
            progress(f'Verifying page {i}/{total}: photographs')
            if imgs(p,ca)!=imgs(q,cb): issues.append(prefix+'embedded image data, count or placement changed')
            if linkset(p)!=linkset(q): issues.append(prefix+'links changed')
            if annset(p)!=annset(q): issues.append(prefix+'annotations changed')
            if widgets(p)!=widgets(q): issues.append(prefix+'form fields changed')
            progress(f'Verifying page {i}/{total}: rendering and comparing')
            if not outside(p.get_pixmap(colorspace=pdf.csRGB,alpha=False),q.get_pixmap(colorspace=pdf.csRGB,alpha=False),masks): issues.append(prefix+'visual difference outside removed-number area (72 DPI)')
    return dict(pages=total,removed=removed,remaining=remaining,unidentified=unidentified,added=added,issues=issues)

def process(src,dst,mode,action="remove"):
    notes=[]; changed=0; inserted=0
    with pdf.open(src) as d:
        if d.needs_pass: raise ValueError('Password protected PDF')
        for p in d:
            progress(f'Removing numbers: page {p.number+1}/{len(d)}')
            ls=lines(p); found=candidates(p,ls,mode)
            if action=='add':
                if candidates(p,ls,'all'):
                    raise ValueError(f'Page {p.number+1}: existing page numbers; choose Replace instead')
                continue
            if not found: continue
            if any(a.type[0]==pdf.PDF_ANNOT_REDACT for a in (p.annots() or [])):
                notes.append(f'Page {p.number+1}: existing redaction annotation, skipped'); continue
            safe=[]
            for t,r in found:
                if any(r.intersects(o) for s,o in ls if (s,tuple(o))!=(t,tuple(r))) or any(r.intersects(pdf.Rect(x['from'])) for x in p.get_links()) or any(r.intersects(a.rect) for a in (p.annots() or [])) or any(r.intersects(w.rect) for w in (p.widgets() or [])):
                    notes.append(f'Page {p.number+1}: number overlaps other text or interactive content, skipped'); continue
                safe.append(r)
            for r in safe: p.add_redact_annot(r,fill=False,cross_out=False)
            if safe: p.apply_redactions(images=0,graphics=0,text=0); changed+=len(safe)
        if action in ('add','replace'):
            for p in d:
                progress(f'Adding numbers: page {p.number+1}/{len(d)}')
                if candidates(p,lines(p),'all'):
                    raise ValueError(f'Page {p.number+1}: existing page number remains; no output released')
                text,area,point=number_layout(p,p.number+1,len(d))
                check_clear(p,area)
                p.insert_text(point*p.derotation_matrix,text,fontsize=9,fontname='helv',color=(0,0,0),rotate=p.rotation,overlay=True)
                inserted+=1
        progress('Saving PDF')
        if changed or inserted: d.save(dst,garbage=0,deflate=False)
        else: shutil.copy2(src,dst)
    result=verify(src,dst,'all' if inserted else mode,numbered=bool(inserted))
    result['notes']=notes
    if not inserted and result['removed']!=changed: result['issues'].append('Removal count did not match detected changes')
    if inserted:
        result['removed']=changed
        result['unidentified']=0
        if result['added']!=inserted: result['issues'].append('Insertion count did not match expected pages')
    return result



def number_layout(p,i,total):
    text=f'Page {i} of {total}'
    width=pdf.get_text_length(text,fontname='helv',fontsize=9)
    point=pdf.Point(p.rect.x1-18-width,p.rect.y1-15)
    area=pdf.Rect(point.x-2,point.y-12,point.x+width+2,point.y+4)
    if not p.rect.contains(area): raise ValueError('Page too small for numbering')
    return text,area,point

def check_clear(p,area):
    r=area*p.derotation_matrix
    if any(r.intersects(o) for _,o in lines(p)) or any(r.intersects(pdf.Rect(x['from'])) for x in p.get_links()) or any(r.intersects(a.rect) for a in (p.annots() or [])) or any(r.intersects(w.rect) for w in (p.widgets() or [])):
        raise ValueError(f'Page {p.number+1}: footer overlaps text, link, annotation or field; no output released')
    # Never obscure existing rendered content (including scans and drawings).
    pix=p.get_pixmap(matrix=pdf.Matrix(2,2),clip=area,colorspace=pdf.csRGB,alpha=False)
    if not pix.samples or any(v!=255 for v in pix.samples):
        raise ValueError(f'Page {p.number+1}: footer area is not blank; no output released')
    # A white image region can still contain document information: protect it.
    if any(r.intersects(pdf.Rect(im['bbox'])) for im in p.get_image_info()):
        raise ValueError(f'Page {p.number+1}: footer overlaps an embedded image; no output released')
