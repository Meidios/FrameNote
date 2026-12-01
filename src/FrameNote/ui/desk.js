'use strict';
const $=id=>document.getElementById(id), v=$('video'), overlay=$('overlay');
const send=(type,data={})=>chrome.webview.postMessage({type,...data});
window.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy'});
window.addEventListener('drop',e=>{e.preventDefault();if(!editing && e.dataTransfer.files.length)chrome.webview.postMessageWithAdditionalObjects({type:'drop'},Array.from(e.dataTransfer.files))});
let imageBase="",temporary=false,doc=null,frames=[],shown=0,selected=null,editing=null,inUs=null,history=[],future=[],lastEditGroup=null,tool=null,anchor=null,busy=false,ready=false;
let clipSelection=[],listAnchor=null;
const imageDoc=()=>doc?.version===2;
let timeSelection=null,loopEnabled=false;
const fmt=us=>{const ms=Math.floor((us+500)/1000);return String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0')};
let errorNoticeTimer;
function status(text,error=false){
 if(!text)return;
 if(error)text=tr(text);
 const notice=$('status');
 send('diagnostic',{message:text,error});
 clearTimeout(errorNoticeTimer);
 notice.textContent=text;
 notice.classList.toggle('error',error);
 notice.classList.toggle('actionName',!error);
 if(error)errorNoticeTimer=setTimeout(()=>notice.classList.add('actionName'),8000);
}
window.addEventListener('error',e=>send('diagnostic',{message:e.error?.stack||e.message,error:true}));
window.addEventListener('unhandledrejection',e=>send('diagnostic',{message:e.reason?.stack||String(e.reason),error:true}));
function index(us,times=frames,tolerance=2){let lo=0,hi=times.length;while(lo<hi){const mid=(lo+hi)>>>1;if(times[mid]<=us+tolerance)lo=mid+1;else hi=mid}return Math.max(0,lo-1)}
function seekFrame(i){transport.currentTime=(frames[i]+(doc.timeline?0:((frames[i+1]??doc.durationUs)-frames[i])*.5))/1e6}
function seekUs(us,pause=true){if(!ready)return;scrubber.reset();if(pause)transport.pause();seekFrame(index(us))}
function showPlayhead(us){$('clock').textContent=fmt(us);$('seek').value=us;$('timeline').style.setProperty('--position',100*us/(doc?.durationUs||1)+'%')}
function stamp(){return frames[index(shown)]}
function annotationTime(){return imageDoc()?0:Math.min(doc.durationUs-1,doc.timeline?Math.round(transport.currentTime*1e6):stamp())}
function canAnnotate(){return !!(imageDoc()||ready)&&!busy&&!imagePending&&!window.voiceActive?.()}
function presentSourceFrame(us){
 shown=us;if(!scrubber.active())showPlayhead(shown);
 paintPlayback();window.syncNoteVoices?.();
}
function tick(_,m){
 if(ready&&!doc?.timeline&&!scrubber.trimming()){
  const pts=Math.round(m.mediaTime*1e6);
  // A presentation callback queued before a paused seek can arrive after it finishes.
  if(!v.paused||(!v.seeking&&index(pts)===index(v.currentTime*1e6)))presentSourceFrame(pts);
 }else if(ready&&doc?.timeline&&transport.paused)refreshLiveMagnifiers();
 v.requestVideoFrameCallback(tick);
}
v.requestVideoFrameCallback(tick);
v.addEventListener('seeked',()=>{
 if(ready&&!doc?.timeline&&!scrubber.trimming()&&v.paused&&!v.seeking&&frames.length)presentSourceFrame(frames[index(v.currentTime*1e6)]);
});
let playbackId=null,entryUs=0,reviewProxy=false,autoPlay=false;
let loadingFrameId=null;
function showMediaLoad(stage,percent=null,frameId=null){
 loadingFrameId=frameId;
 $('mediaLoading').hidden=!stage;
 if(!stage)return;
 const title=tr(stage),bar=$('mediaLoadBar');
 if($('mediaLoadTitle').textContent!==title)$('mediaLoadTitle').textContent=title;
 if(percent==null)bar.removeAttribute('value');else bar.value=percent;
 $('mediaLoadPercent').textContent=percent==null?'':percent+'%';
}
v.onloadedmetadata=()=>{if(doc&&!imageDoc()&&entryUs>0&&frames.length){seekFrame(index(entryUs));entryUs=0}};
v.onloadeddata=()=>{
 if(!doc||imageDoc())return;
 ready=true;
 if(loadingFrameId===playbackId)showMediaLoad(null);
 if(!doc.timeline&&frames.length)presentSourceFrame(frames[index(v.currentTime*1e6)]);
 if(pendingRecordingReview&&pendingRecordingReview.playbackId===playbackId){
  autoPlay=pendingRecordingReview.play;pendingRecordingReview=null;
 }
 if(autoPlay){autoPlay=false;transport.play().catch(e=>{if(e.name!=='AbortError')status(tr('请点击播放：')+e.message,true)})}
 refreshLoadedMeasurements();layout();render();status(temporary?tr("临时录屏：切换视频或退出后会清理。要保留视频和批注，请导出审阅包。"):doc.fileName+(reviewProxy?tr(' · 临时审阅预览'):''));
};
v.onerror=()=>{
 if(!doc||imageDoc()||!v.getAttribute('src')||v.error?.code===1)return;
 const us=scrubber.position()??stamp()??0;
 if(loadingFrameId===playbackId)showMediaLoad(null);
 scrubber.reset();ready=false;render();
 if(playbackId&&!reviewProxy)send('decodeError',{playbackId,us});
 else status(tr('无法解码审阅预览。可使用 VLC 播放原片。'),true);
};
function setIconAction(id,icon,label,hint){
 const button=$(id);
 if(button.ariaDescription===hint)return;
 if(icon)button.querySelector('use').setAttribute('href','#icon-'+icon);
 button.querySelector('.actionName').textContent=label;
 button.ariaDescription=hint;
}
v.onplay=v.onpause=()=>{const label=transport.paused?tr('播放'):tr('暂停');setIconAction('play',transport.paused?'play':'pause',label,shortcutHint(label,'play'));paint()};
v.onended=()=>{if(ready&&!doc?.timeline&&v.ended&&loopEnabled)startRangeLoop()};
function layout(){if(imageDoc())return;const w=v.clientWidth,h=v.clientHeight,k=Math.min(w/(v.videoWidth||1),h/(v.videoHeight||1)),vw=v.videoWidth*k,vh=v.videoHeight*k;
 Object.assign(overlay.style,{width:vw+'px',height:vh+'px',left:(w-vw)/2+'px',top:(h-vh)/2+'px'});paint(Math.round(vw),Math.round(vh))}
new ResizeObserver(layout).observe($('stage'));
const videoZoom=(()=>{
 const viewport=$('mediaViewport'),stage=$('stage');
 let scale=1,x=0,y=0;
 function reset(){scale=1;x=y=0;viewport.style.transform='';$('resetViewport').hidden=true}
 stage.addEventListener('wheel',e=>{
  const delta=(e.deltaY||e.deltaX)*wheelDirection('zoomVideo',e);
  if(!ready||imageDoc()||busy||e.target.closest('button')||!delta)return;
  e.preventDefault();
  const r=stage.getBoundingClientRect(),unit=e.deltaMode===1?16:e.deltaMode===2?r.height:1;
  const next=clamp(scale*2**(-delta*unit/480),.25,4);
  if(next===scale)return;
  const ratio=next/scale,min=Math.min(0,1-next),max=Math.max(0,1-next);
  const cx=(e.clientX-r.left)/r.width,cy=(e.clientY-r.top)/r.height;
  x=clamp(cx+(x-cx)*ratio,min,max);y=clamp(cy+(y-cy)*ratio,min,max);scale=next;
  if(Math.abs(scale-1)<1e-9)reset();
  else{
   viewport.style.transform='translate('+x*100+'%,'+y*100+'%) scale('+scale+')';
   $('resetViewport').hidden=false;
  }
  resetPreview();scheduleMeasurementPreview();
 },{passive:false,capture:true});
 return {reset};
})();
$('resetViewport').onclick=()=>{
 if(imageDoc())imageView.reset();else videoZoom.reset();
 resetPreview();scheduleMeasurementPreview();$('stage').focus({preventScroll:true});
};
const defaultPalette=[[tr('琥珀'),'#ffd886'],[tr('天蓝'),'#8ddcff'],[tr('薄荷'),'#8de3af'],[tr('珊瑚'),'#ff9d97'],[tr('紫藤'),'#cfb1ff'],[tr('粉红'),'#ffaed8']];
let palette=defaultPalette,defaultLensZoom=3,defaultOpacity=80,brushSize=4;
const noteColor=n=>n.color??defaultPalette[(n.number-1)%defaultPalette.length][1];
const noteOpacity=n=>n.opacity??100;
function applyOpacity(id,value,group=null){
 if(!canAnnotate()||!Number.isFinite(value))return;
 const opacity=clamp(Math.round(value),0,100),note=editing?.id===id?editing:doc.notes.find(n=>n.id===id);
 if(!note||opacity===noteOpacity(note))return;
 if(note===editing){editing.opacity=opacity;persistEdit(group)}
 else commit(doc.notes.map(n=>n.id===id?{...n,opacity}:n),id,group);
}
function bindOpacity(field,getNote,details=false){
 function update(value){
  const ids=details&&batchIds();
  if(ids){
   if(Number.isFinite(value)){
    const opacity=clamp(Math.round(value),0,100);
    changeBatch(ids,n=>noteOpacity(n)===opacity?n:{...n,opacity});
   }
   refreshDetails();return;
  }
  const n=getNote();if(!n)return;
  applyOpacity(n.id,value,'opacity-'+n.id);
  field.value=noteOpacity(getNote());
 }
 field.addEventListener('change',()=>update(field.valueAsNumber));
 field.addEventListener('wheel',e=>{
  if(!e.deltaY)return;e.preventDefault();const note=getNote();
  const ids=details&&batchIds();
  if(ids){
   changeBatch(ids,n=>{
    const opacity=clamp(noteOpacity(n)-5*Math.sign(e.deltaY),0,100);
    return opacity===noteOpacity(n)?n:{...n,opacity};
   },'batch-opacity');
   return;
  }
  if(note)update(noteOpacity(note)-5*Math.sign(e.deltaY));
 },{passive:false});
}
function badgeInk(color){
 const linear=byte=>{const s=byte/255;return s<=.04045?s/12.92:((s+.055)/1.055)**2.4};
 const rgb=parseInt(color.slice(1),16);
 const luminance=.2126*linear(rgb>>16)+.7152*linear((rgb>>8)&255)+.0722*linear(rgb&255);
 return 1.05/(luminance+.05)>(luminance+.05)/.05?'#fff':'#000';
}
function setNoteStyle(el,color,property='--note'){
 el.style.setProperty(property,color);el.style.setProperty('--badge-ink',badgeInk(color));
}
function applyNoteColor(id,color,group=null){
 if(!canAnnotate())return;
 const note=editing?.id===id?editing:doc.notes.find(n=>n.id===id);
 if(!note||noteColor(note).toLowerCase()===color)return;
 if(note===editing){editing.color=color;persistEdit(group)}
 else commit(doc.notes.map(n=>n.id===id?{...n,color}:n),id,group);
}
function openNoteColorPicker(note,bounds,onColor=null){
 if(!note||!canAnnotate())return;
 const picker=$('noteColorPicker'),review=doc,id=note.id;
 picker.value=noteColor(note);
 picker.style.left=bounds.left+'px';picker.style.top=bounds.top+'px';
 picker.style.width=bounds.width+'px';picker.style.height=bounds.height+'px';
 // Keep a continuous picker gesture in one undo step, even across detail redraws.
 lastEditGroup=null;
 picker.oninput=picker.onchange=()=>{if(doc===review){if(onColor)onColor(picker.value);else applyNoteColor(id,picker.value,'color')}};
 // WebView2 positions its native popup from the last laid-out input bounds.
 picker.getBoundingClientRect();
 picker.showPicker();
}
function buildPalette(colors){
 palette=colors.map(hex=>defaultPalette.find(([,c])=>c===hex)??[hex.toUpperCase(),hex]);
 for(const anchor of [$('customColor'),$('menuCustomColor')]){
  const menu=anchor.id==='menuCustomColor';
  anchor.parentElement.querySelectorAll('[data-color]').forEach(el=>el.remove());
  for(const [name,color] of palette){
   const b=document.createElement('button');b.type='button';b.ariaDescription=name;b.setAttribute('aria-label',name);b.dataset.color=color;
   b.style.setProperty('--note',color);
   if(menu)b.setAttribute('role','menuitemradio');
   else b.onclick=()=>setDetailColor(color);
   anchor.before(b);
  }
 }
}
buildPalette(defaultPalette.map(([,color])=>color));
$('customColor').onclick=e=>{
 const ids=batchIds();
 openNoteColorPicker(detailNote(),e.currentTarget.getBoundingClientRect(),
  ids?color=>changeBatch(ids,n=>noteColor(n).toLowerCase()===color?n:{...n,color},'color'):null);
};
function updateColors(note,container,attribute){
 const color=note?noteColor(note).toLowerCase():null;
 for(const b of container.querySelectorAll('[data-color]'))b.setAttribute(attribute,String(b.dataset.color===color));
 const custom=container.querySelector('.customColor');
 custom.setAttribute(attribute,String(!!color&&!palette.some(([,c])=>c===color)));
 if(color)setNoteStyle(custom,color,'--custom');else custom.style.removeProperty('--custom');
}
const noteStamp=n=>imageDoc()?'':fmt(n.startUs)+(n.endUs===null?'':' – '+fmt(n.endUs));
const pointSuffix=n=>!imageDoc() && n.endUs===null?tr('　点'):'';
const noteDescription=n=>n.text||(n.voice?n.voice.original?.name??tr('语音批注'):shapeNames[n.shape?.kind]||(n.pictures?.length?tr('图片批注'):tr('待填写批注')));
const notesByTime=notes=>[...notes].sort((a,b)=>a.startUs-b.startUs||a.number-b.number);
const notePreview=$('notePreview');
let hovered=null,hoverBadge=null,inkKey='',rows=new Map(),hidePreviewTimer,previewPointer=null;
function placePreview(noteSelector,pointer){
 const stage=$('stage').getBoundingClientRect(),group=$('ink').querySelector(':scope > g'+noteSelector);
 const hit=document.elementFromPoint(pointer.clientX,pointer.clientY);
 const drawing=hit?.hasAttribute('data-lens-preview')?group.querySelector('.inkShape[data-lens-preview]'):group.querySelector('.inkShape')??group.querySelector('.picture');
 const bounds=(drawing??hoverBadge).getBoundingClientRect();
 const halfStroke=Number(drawing?.getAttribute('stroke-width')??0)/2;
 const gap=3,pad=8,width=notePreview.offsetWidth,height=notePreview.offsetHeight;
 let x=bounds.left-halfStroke,y=drawing?bounds.top-halfStroke:bounds.bottom+gap;
 // Keep a stage-height card beside the pointer so the original hit target stays reachable.
 if(notePreview.classList.contains('scrollable')){
  x=pointer.clientX+gap+width<=stage.right-pad?pointer.clientX+gap:pointer.clientX-gap-width;
  y=pointer.clientY;
 }else if(x<stage.left || x>stage.right || y<stage.top || y>stage.bottom){
  x=pointer.clientX;y=pointer.clientY;
 }
 const top=y-gap-height>=stage.top+pad?y-gap-height:y+gap;
 notePreview.style.left=Math.max(pad,Math.min(x-stage.left,stage.width-width-pad))+'px';
 notePreview.style.top=Math.max(pad,Math.min(top-stage.top,stage.height-height-pad))+'px';
}
function highlight(id,pointer){
 clearTimeout(hidePreviewTimer);
 if(hovered===id)return;
 hoverBadge?.classList.remove('inPreview');hoverBadge=null;
 rows.get(hovered)?.classList.remove('hovered');hovered=id;
 const row=rows.get(id),note=id && doc?.notes.find(n=>n.id===id);
 if(!note){notePreview.hidden=true;return}
 if(row){row.classList.add('hovered');row.scrollIntoView({block:'nearest'})}
 $('hoverNumber').textContent='#'+note.number;
 $('hoverStamp').textContent=noteStamp(note)+pointSuffix(note);
 const body=$('hoverText');body.textContent=noteDescription(note);
 setNoteStyle(notePreview,noteColor(note));notePreview.hidden=false;body.scrollTop=0;
 notePreview.classList.toggle('scrollable',body.scrollHeight>body.clientHeight);
 const noteSelector='[data-note="'+CSS.escape(id)+'"]';
 hoverBadge=overlay.querySelector('.inkBadge'+noteSelector);
 hoverBadge.classList.add('inPreview');
 placePreview(noteSelector,pointer);
}
function svg(tag,attrs){
 const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
 for(const [key,val] of Object.entries(attrs))el.setAttribute(key,val);
 return el;
}
let strokeNote=null;
let paintedFrom=0,nextInkChange=0;
function paintPlayback(){
 if(!editing && shown>=paintedFrom && shown<nextInkChange){refreshLiveMagnifiers();return}
 paint();
}
function paint(w=overlay.clientWidth,h=overlay.clientHeight){
 const g=$('ink');
 paintedFrom=shown;nextInkChange=Infinity;
 const visible=(doc?.notes??[]).filter(n=>{
  if(n.id===editing?.id)return false;
  if(imageDoc())return true;
  const frame=n.endUs===null?index(n.startUs):0;
  const start=n.endUs!==null?n.startUs-2:frame===0?-Infinity:frames[frame]-2;
  const end=n.endUs??((frames[frame+1]??Infinity)-2);
  if(shown<start){nextInkChange=Math.min(nextInkChange,start);return false}
  if(shown>=end)return false;
  nextInkChange=Math.min(nextInkChange,end);return true;
 });
 if(editing)visible.push(editing);
 if(strokeNote?.shape&&tool!=='brush')visible.push(strokeNote);
 const activeId=editing?.id??selected;
 const controlNote=activeId && !tool && (imageDoc()||transport.paused)?visible.find(n=>n.id===activeId):null;
 const key=JSON.stringify([w,h,...sourceSize(),editing?.id,controlNote?.id,activePicture,visible.map(n=>[n.id,n.number,n.color,n.opacity,n.text,n.shape,n.pictures])]);
 if(key===inkKey){refreshLiveMagnifiers();return}
 inkKey=key;highlight(null);g.replaceChildren();liveMagnifiers=[];if(!w||!h)return;
 drawLiveMagnifiers(g,visible,w,h);
 drawInk(g,visible,w,h);
 if(controlNote)drawEditHandles(g,controlNote,w,h);
 // A frame change can replace the shape under a stationary mouse.
 if(previewPointer && visible.length && !tool && !busy && !geometryDrag){
  const {clientX,clientY}=previewPointer;
  const hit=document.elementFromPoint(clientX,clientY);
  const id=!hit?.closest('.geometryHandles') && hit?.closest('#ink [data-note]')?.dataset.note;
  if(id)highlight(id,previewPointer);
 }
}
function drawInk(g,visible,w,h,measurement){
 const badges=[],labels=svg('g',{class:'inkLabels'});
 for(const n of visible){
  const s=n.shape,c=noteColor(n),group=svg('g',{'data-note':n.id,color:c,opacity:noteOpacity(n)/100});
  let x=4,y=4;
  if(n.pictures?.length){const p=n.pictures[0];x=p.x*w;y=p.y*h-22;drawPictures(group,n,w,h)}
  if(s){const drawing=svg('g',{'data-shape':''});group.append(drawing);drawShape(drawing,n,w,h,measurement);x=Math.min(s.x,s.toX)*w+3;y=Math.min(s.y,s.toY)*h-22;}
  g.append(group);
  const bw=12+8*String('#'+n.number).length,bh=19;
  x=Math.max(1,Math.min(x,w-bw-1));y=Math.max(1,Math.min(y,h-bh-1));
  // Keep tags attached to their shapes when possible; move coincident tags to the nearest free slot.
  const clear=(px,py)=>badges.every(b=>px+bw+2<=b.x||b.x+b.w+2<=px||py+bh+2<=b.y||b.y+bh+2<=py);
  if(!clear(x,y)){
   let found=false;
   for(let dx=0;dx<w&&!found;dx+=bw+3)for(const px of new Set([x+dx,x-dx])){
    if(px<0||px+bw>w)continue;
    for(let dy=0;dy<h&&!found;dy+=bh+3)for(const py of [y+dy,y-dy]){
     if(py>=0&&py+bh<=h&&clear(px,py)){x=px;y=py;found=true;break}
    }
    if(found)break;
   }
  }
  badges.push({x,y,w:bw,h:bh});const tag=svg('g',{'data-note':n.id,opacity:noteOpacity(n)/100,class:'inkBadge',transform:'translate('+x+' '+y+')'});
  if(!s && !n.pictures?.length && !n.voice && n.endUs==null)tag.setAttribute('data-point-label','');
  tag.append(svg('rect',{width:bw,height:bh,rx:3,fill:c,stroke:'#172029','stroke-width':1}));
  const text=svg('text',{x:bw/2,y:13.5,fill:badgeInk(c),'text-anchor':'middle','font-weight':700,'font-size':13});text.textContent='#'+n.number;tag.append(text);labels.append(tag);
 }
 g.append(labels);
}
const previewStage=$('stage');
previewStage.addEventListener('pointermove',e=>{
 previewPointer=e.pointerType!=='touch' && !e.buttons?{clientX:e.clientX,clientY:e.clientY}:null;
});
function resetPreview(){previewPointer=null;highlight(null)}
previewStage.addEventListener('pointerleave',resetPreview);
previewStage.addEventListener('pointerdown',()=>{previewPointer=null},true);
overlay.addEventListener('pointerover',e=>{
 const id=e.target.closest('[data-note]')?.dataset.note;
 if(e.target.closest('.geometryHandles')){highlight(null);return;}
 if(id && !tool && !geometryDrag && !busy && e.buttons===0 && e.pointerType!=='touch')highlight(id,e);
});
function leavePreview(e){
 if(e.relatedTarget?.closest?.('#ink [data-note],#notePreview'))return;
 // Allow the pointer to cross the small gap to scroll a note taller than the stage.
 if(e.relatedTarget && notePreview.classList.contains('scrollable') && !notePreview.hidden){
  clearTimeout(hidePreviewTimer);hidePreviewTimer=setTimeout(()=>highlight(null),180);
 }else highlight(null);
}
overlay.addEventListener('pointerout',leavePreview);
overlay.addEventListener('pointercancel',resetPreview);
notePreview.addEventListener('pointerenter',()=>clearTimeout(hidePreviewTimer));
notePreview.addEventListener('pointerleave',leavePreview);
notePreview.addEventListener('wheel',e=>e.stopPropagation());
notePreview.addEventListener('pointerdown',e=>e.stopPropagation());
window.addEventListener('blur',resetPreview);
overlay.addEventListener('click',e=>{
 const id=e.target.closest('[data-note]')?.dataset.note;
 if(id && (ready||imageDoc()) && id!==editing?.id && !tool && !busy)select(id,{seek:false});
});
function pos(e){const r=overlay.getBoundingClientRect(),clamp=x=>Math.min(1,Math.max(0,x));return [clamp((e.clientX-r.x)/r.width),clamp((e.clientY-r.y)/r.height)]}
function textBoxAt([px,py]){
 const w=Math.min(.8,180/overlay.clientWidth),h=Math.min(.6,48/overlay.clientHeight);
 const x=Math.min(px,1-w),y=Math.min(py,1-h);
 return {kind:'text',x,y,toX:x+w,toY:y+h,thirdX:null,thirdY:null};
}
let measurementPoints=[],measurementCursor=null,measurementFrame=0,strokePointer=null,textClick=null;
const measurementPreview=$('measurementPreview');
function samePoint(a,b){return a[0]===b[0]&&a[1]===b[1]}
const pathTool=()=>tool==='arrow'||tool==='line';
function clickedPath(cursor){
 const points=measurementPoints.slice();
 if(cursor&&!samePoint(points.at(-1),cursor))points.push(cursor);
 const [x,y]=points[0],[toX,toY]=points.at(-1);
 const shape={kind:tool,x,y,toX,toY,thirdX:null,thirdY:null};
 if(points.length>2)shape.points=points.map(([x,y])=>({x,y}));
 return shape;
}
function finishClickedPath(){
 if(!pathTool()||measurementPoints.length<2)return;
 strokeNote.shape=clickedPath(null);finishStroke();
}
function measurementShape(cursor){
 if(pathTool())return clickedPath(cursor);
 const [[x,y],vertex]=measurementPoints;
 const [toX,toY]=vertex??cursor??measurementPoints[0];
 if(tool==='ruler')return {kind:'ruler',x,y,toX,toY,thirdX:null,thirdY:null,rulerFrame:transport.sourceFrameAt(strokeNote.startUs)};
 if(!vertex||!cursor||samePoint(vertex,cursor))return {kind:'line',x,y,toX,toY};
 return {kind:'angle',x,y,toX,toY,thirdX:cursor[0],thirdY:cursor[1]};
}
function drawMeasurementPreview(){
 if(!measurementPoints.length)return;
 const w=overlay.clientWidth,h=overlay.clientHeight;if(!w||!h)return;
 const shape=measurementShape(measurementCursor&&pos(measurementCursor)),layer=document.createDocumentFragment();
 const ink=svg('g',{opacity:noteOpacity(strokeNote)/100});
 if(!pathTool()||measurementPoints.length>1||measurementCursor)drawShape(ink,{...strokeNote,shape},w,h);
 layer.append(ink);
 for(const [x,y] of measurementPoints)layer.append(svg('circle',{cx:x*w,cy:y*h,r:4.5,fill:noteColor(strokeNote),stroke:'#17191d','stroke-width':1.5}));
 measurementPreview.replaceChildren(layer);
}
function scheduleMeasurementPreview(){
 if(measurementPoints.length&&!measurementFrame)measurementFrame=requestAnimationFrame(()=>{measurementFrame=0;drawMeasurementPreview()});
}
new ResizeObserver(scheduleMeasurementPreview).observe(overlay);
function startDrawing(kind,at=annotationTime()){
 if(!canAnnotate())return;
 finishEdit();transport.pause();
 const note=blankNote(at,null);if(!note)return;
 setTool(kind);strokeNote=note;
}
function finishStroke(){
 const note=strokeNote;
 setTool(null);begin(note,false);persistEdit();
 if(note.shape.kind==='text')editCanvasText();
 if(note.shape.kind==='ruler'&&!doc.rulerScales?.[note.shape.rulerFrame]&&!isFullPreview())$('rulerLength').focus({preventScroll:true});
}
function captureStroke(e){
 strokePointer=e.pointerId;overlay.setPointerCapture(e.pointerId);
}
let brushPreviewFrame=0,brushCursor=null;
function showBrushPreview(){
 brushPreviewFrame=0;
 if(tool!=='brush')return;
 const w=overlay.clientWidth,h=overlay.clientHeight,s=strokeNote?.shape;
 const width=brushWidth(brushSize,w,h,sourceSize()),c=noteColor(strokeNote);
 measurementPreview.replaceChildren();
 if(s)measurementPreview.append(svg('path',{d:brushPath(s.points,w,h),stroke:c,opacity:noteOpacity(strokeNote)/100,'stroke-width':width,'stroke-linecap':'round','stroke-linejoin':'round',fill:'none'}));
 if(brushCursor){
  const attrs={cx:brushCursor[0]*w,cy:brushCursor[1]*h,r:Math.max(.5,width/2),fill:'none'};
  measurementPreview.append(svg('circle',{...attrs,stroke:'#151515','stroke-width':2}),svg('circle',{...attrs,stroke:'white','stroke-width':1}));
 }
}
function scheduleBrushPreview(){
 if(!brushPreviewFrame)brushPreviewFrame=requestAnimationFrame(showBrushPreview);
}
function extendBrush(e){
 const s=strokeNote.shape,bounds=overlay.getBoundingClientRect();
 for(const sample of [...(e.getCoalescedEvents?.()??[]),e]){
  const x=clamp((sample.clientX-bounds.x)/bounds.width,0,1),y=clamp((sample.clientY-bounds.y)/bounds.height,0,1);
  const last=s.points.at(-1);
  if(Math.hypot((x-last.x)*bounds.width,(y-last.y)*bounds.height)<.75)continue;
  if(s.points.length===8192)s.points=s.points.filter((_,i)=>i%2===0||i===8191);
  s.points.push({x,y});s.x=Math.min(s.x,x);s.y=Math.min(s.y,y);s.toX=Math.max(s.toX,x);s.toY=Math.max(s.toY,y);
 }
}
function releaseStrokePointer(){
 const pointer=strokePointer;strokePointer=null;
 if(pointer!==null&&overlay.hasPointerCapture(pointer))overlay.releasePointerCapture(pointer);
}
let quickButton=-1,quickMods=0;
$('stage').addEventListener('pointerdown',e=>{
 quickButton=-1;
 if(e.pointerType!=='mouse'||!e.isPrimary||!canAnnotate()||geometryDrag||strokePointer!==null||e.target.closest('#imageNav,button,textarea'))return;
 const vk=[1,4,2,5,6][e.button];
 const kind=bound('quickBox',e,vk)?'box':bound('quickArrow',e,vk)?'arrow':bound('quickText',e,vk)?'text':null;
 if(!kind)return;
 const r=overlay.getBoundingClientRect();
 if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)return;
 e.preventDefault();e.stopImmediatePropagation();quickButton=e.button;
 startDrawing(kind);if(!strokeNote)return;
 quickMods=keyMods(e);
 if(kind==='text')textClick={x:e.clientX,y:e.clientY,at:pos(e)};
 else anchor=pos(e);
 captureStroke(e);
},true);
for(const event of ['contextmenu','auxclick','click']){
 $('stage').addEventListener(event,e=>{
  if(quickButton!==e.button)return;
  e.preventDefault();e.stopImmediatePropagation();
 },true);
}
overlay.onpointerdown=e=>{
 if(!strokeNote||!tool||e.button!==0||!e.isPrimary)return;e.preventDefault();
 if(tool==='angle'||tool==='ruler'){
  const point=pos(e);
  if(measurementPoints.length&&samePoint(measurementPoints.at(-1),point))return;
  if(measurementPoints.length===(tool==='ruler'?1:2)){strokeNote.shape=measurementShape(point);finishStroke();return}
  measurementPoints.push(point);measurementCursor=null;drawMeasurementPreview();
  if(tool==='ruler')captureStroke(e);
  status(tool==='ruler'?tr('点击终点或拖至终点松手'):measurementPoints.length===1?tr('点击角度顶点'):tr('点击第二条边的端点'));
  return;
 }
 anchor=pos(e);captureStroke(e);
 if(tool==='brush'){
  const [x,y]=anchor;strokeNote.shape={kind:'brush',x,y,toX:x,toY:y,thirdX:null,thirdY:null,points:[{x,y}],brushSize};
  brushCursor=anchor;scheduleBrushPreview();
 }
};
overlay.onpointermove=e=>{
 if(tool==='brush'&&e.isPrimary){
  brushCursor=pos(e);
  if(strokePointer===e.pointerId)extendBrush(e);
  scheduleBrushPreview();return;
 }
 if(measurementPoints.length&&e.isPrimary){measurementCursor={clientX:e.clientX,clientY:e.clientY};scheduleMeasurementPreview();return}
 if(e.pointerId!==strokePointer||!anchor||!strokeNote)return;
 const [toX,toY]=pos(e);strokeNote.shape={kind:tool,x:anchor[0],y:anchor[1],toX,toY,thirdX:null,thirdY:null};
 if(tool==='magnifier'){
  const s=strokeNote.shape;
  s.zoom=defaultLensZoom;
  const fit=Math.max(1,s.zoom*Math.max(Math.abs(toX-s.x),Math.abs(toY-s.y)));
  s.toX=s.x+(toX-s.x)/fit;s.toY=s.y+(toY-s.y)/fit;
  placeMagnifier(s,overlay.clientWidth,overlay.clientHeight);
 }
 paint();
};
overlay.addEventListener('pointerleave',()=>{if(measurementCursor){measurementCursor=null;scheduleMeasurementPreview()}});
overlay.addEventListener('pointerleave',()=>{if(tool==='brush'){brushCursor=null;scheduleBrushPreview()}});
overlay.onpointerup=e=>{
 if(!strokeNote||e.pointerId!==strokePointer)return;
 if(tool==='brush'){
  extendBrush(e);const note=strokeNote;
  anchor=null;releaseStrokePointer();
  commit([...doc.notes,note],note.id);
  strokeNote=blankNote(note.startUs,null);
  if(strokeNote)scheduleBrushPreview();else setTool(null);
  return;
 }
 if(pathTool()&&anchor&&!quickMods){
  const end=pos(e),distance=(a,b)=>Math.hypot((a[0]-b[0])*overlay.clientWidth,(a[1]-b[1])*overlay.clientHeight);
  if(measurementPoints.length||distance(anchor,end)<4){
   releaseStrokePointer();anchor=null;strokeNote.shape=null;
   if(!measurementPoints.length||distance(measurementPoints.at(-1),end)>=2){
    if(measurementPoints.length<8192)measurementPoints.push(end);
   }
   measurementCursor=null;paint();drawMeasurementPreview();return;
  }
 }
 if(tool==='ruler'){
  const end=pos(e),[x,y]=measurementPoints[0];
  if(Math.hypot((end[0]-x)*overlay.clientWidth,(end[1]-y)*overlay.clientHeight)<2){
   releaseStrokePointer();status(tr('移动鼠标预览长度，点击终点固定标尺'));return;
  }
  strokeNote.shape=measurementShape(end);finishStroke();return;
 }
 if(textClick){
  if(Math.hypot(e.clientX-textClick.x,e.clientY-textClick.y)>5){setTool(null);return}
  strokeNote.shape=textBoxAt(textClick.at);
  finishStroke();return;
 }
 if(!anchor)return;
 overlay.onpointermove(e);
 const s=strokeNote.shape;
 if(s.kind==='magnifier'&&(s.toX===s.x||s.toY===s.y)){setTool(null);return}
 if(Math.hypot((s.toX-s.x)*overlay.clientWidth,(s.toY-s.y)*overlay.clientHeight)<2){
  if(s.kind!=='text'){setTool(null);return}
  strokeNote.shape=textBoxAt(anchor);
 }
 finishStroke();
};
overlay.addEventListener('dblclick',e=>{
 if(e.button===0&&pathTool()&&measurementPoints.length>=2){e.preventDefault();finishClickedPath()}
});
overlay.onpointercancel=()=>setTool(null);
overlay.addEventListener('lostpointercapture',e=>{if(e.target===overlay&&strokePointer===e.pointerId)setTool(null)});
window.addEventListener('blur',()=>{if(strokePointer!==null||measurementPoints.length)setTool(null)});
function setTool(t){
 const changed=tool!==t;
 if(tool==='brush'){cancelAnimationFrame(brushPreviewFrame);brushPreviewFrame=0;brushCursor=null;measurementPreview.replaceChildren()}
 if(t)highlight(null);
 if(imageDoc()&&['ruler','magnifier'].includes(t))imageView.ensureOriginal();
 if(measurementPoints.length){cancelAnimationFrame(measurementFrame);measurementFrame=0;measurementPoints=[];measurementCursor=null;measurementPreview.replaceChildren()}
 tool=t;strokeNote=null;anchor=null;textClick=null;quickMods=0;
 releaseStrokePointer();
 overlay.classList.toggle('drawing',!!t);
 for(const kind of Object.keys(shapeNames)){
  const button=$(kind==='ruler'?'toolRuler':kind);
  button.classList.toggle('active',kind===t);
  button.setAttribute('aria-pressed',String(kind===t));
 }
 if(t)status(pathTool()?tr('拖拽绘制，或单击连续落点。右键、双击或 Enter 完成，Esc 取消。'):t==='angle'?tr('依次点击第一条边端点、顶点、第二条边端点'):t==='ruler'?tr('依次点击标尺起点和终点，或按住并拖动'):t==='text'?tr('单击放置或拖出文字框，松手后直接输入'):t==='magnifier'?tr('框选细节。在取景框内滚动调整大小，在预览框内滚动调整倍率。'):t==='brush'?tr('拖动画笔，滚轮调节笔宽。再次点击画笔退出。'):tr('在画面上按住并拖动以绘制标记'));
 if(changed)paint();
}
let rulerFieldKey='',defaultRulerUnit='m';
function setDefaultRulerUnit(unit){
 if(unit===defaultRulerUnit||!Object.hasOwn(metresPerUnit,unit))return;
 const n=editing??doc?.notes.find(n=>n.id===selected);
 if(n?.shape?.kind==='ruler'&&!doc.rulerScales?.[n.shape.rulerFrame]&&$('rulerUnit').value===defaultRulerUnit)$('rulerUnit').value=unit;
 defaultRulerUnit=unit;
 if(!doc)return;
 inkKey=null;
 refreshLoadedMeasurements();render();scheduleMeasurementPreview();
}
function refreshRulerFields(n){
 const s=n?.shape,isRuler=s?.kind==='ruler';
 $('rulerSettings').hidden=!isRuler;
 if(!isRuler){rulerFieldKey='';return}
 const scale=doc.rulerScales?.[s.rulerFrame],value=scale?rulerValue(s,scale):'';
 const key=[n.id,value,scale?.unit].join(':');
 if(key===rulerFieldKey)return;
 rulerFieldKey=key;$('rulerLength').value=value;$('rulerUnit').value=scale?.unit??defaultRulerUnit;
}
function calibrateRuler(n,length,unit){
 if(n?.shape?.kind!=='ruler')return;
 const [w,h]=sourceSize();
 const aspect=h/w,span=rulerDistance(n.shape,aspect),factor=length*metresPerUnit[unit]/span;
 if(!(factor>0&&Number.isFinite(factor)&&span>0)){status(tr('请输入大于零的已知长度，并拉开标尺两端。'),true);return}
 const frame=n.shape.rulerFrame??transport.sourceFrameAt(n.startUs);
 const notes=doc.notes.map(note=>note.shape?.kind==='ruler'&&note.shape.rulerFrame==null&&transport.sourceFrameAt(note.startUs)===frame?
  {...note,shape:{...note.shape,rulerFrame:frame}}:note);
 const scales={...doc.rulerScales,[frame]:{metresPerWidth:factor,aspect,unit}};
 if(editing?.id===n.id){
  editing.shape.rulerFrame=frame;editing=withMeasurementText(editing,scales);
  if(editing.autoMeasurementText)$('body').value=editing.text;
 }
 inkKey=null;
 commit(notes.map(note=>withMeasurementText(note,scales)),n.id,null,null,scales);
 status(tr('本帧标尺已标定'));return true;
}
function applyAngle(n,degrees){
 if(n?.shape?.kind!=='angle')return;
 const shape=shapeWithAngle(n.shape,degrees,...sourceSize());
 if(!shape){status(tr('请确认角度在 0° 到 180° 之间，并将顶点或重合的端点移开后重试。'),true);return false}
 if(Math.abs(shape.thirdX-n.shape.thirdX)<1e-12&&Math.abs(shape.thirdY-n.shape.thirdY)<1e-12)return true;
 const updated=withMeasurementText({...n,shape},doc.rulerScales);
 if(editing?.id===n.id){editing=structuredClone(updated);$('body').value=updated.text}
 commit(doc.notes.map(note=>note.id===n.id?updated:note),n.id);
 status(tr('角度已更新'));return true;
}
function detailNote(){return editing??doc?.notes.find(n=>n.id===selected)}
function batchIds(){
 if(editing||!selected||clipSelection.length<2||clipSelection.some(c=>c.track!=='note'))return null;
 const ids=new Set(clipSelection.map(c=>c.id));
 return ids.has(selected)?ids:null;
}
function changeBatch(ids,update,group=null){
 if(!canAnnotate())return;
 const notes=doc.notes.map(n=>ids.has(n.id)?update(n):n);
 if(notes.some((n,i)=>n!==doc.notes[i]))commit(notes,selected,group);
}
function setDetailColor(color){
 const ids=batchIds();
 if(ids)changeBatch(ids,n=>noteColor(n).toLowerCase()===color?n:{...n,color});
 else applyNoteColor(detailNote()?.id,color);
}
function refreshBatchFields(notes){
 const common=read=>{const first=read(notes[0]);return notes.every(n=>read(n)===first)?first:null};
 const field=(id,value)=>{
  const el=$(id);el.value=value??'';el.placeholder=value===null?tr('多个值'):'';
 };
 const color=common(n=>noteColor(n).toLowerCase());
 updateColors(color?notes[0]:null,$('colors'),'aria-pressed');
 field('noteOpacity',common(noteOpacity));
 field('noteStart',common(n=>n.startUs/1e6));
 field('noteDuration',common(n=>((n.endUs??n.startUs)-n.startUs)/1e6));
 $('noteTiming').hidden=imageDoc();
 $('noteStart').max=Math.min(...notes.map(n=>(doc.durationUs-Math.max(1,(n.endUs??n.startUs)-n.startUs))/1e6));
 $('noteDuration').max=Math.min(...notes.map(n=>(doc.durationUs-n.startUs)/1e6));
 $('noteDuration').disabled=notes.some(n=>n.voice);
}
let pendingMeasurement=null;
$('calibrateRuler').onclick=()=>{pendingMeasurement=null;calibrateRuler(detailNote(),$('rulerLength').valueAsNumber,$('rulerUnit').value)};
$('applyAngle').onclick=()=>{pendingMeasurement=null;if($('angleDegrees').reportValidity())applyAngle(detailNote(),$('angleDegrees').valueAsNumber)};
for(const [field,button] of [['rulerLength','calibrateRuler'],['angleDegrees','applyAngle']]){
 const row=$(field).closest('.measurementRow');
 row.addEventListener('input',()=>{pendingMeasurement={row,button:$(button)}});
 $(field).onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();e.stopPropagation();$(button).click()}};
}
let angleFieldKey='';
function refreshDetails(){
 window.refreshVoice?.();
 const ids=batchIds(),n=ids?null:detailNote();
 $('editorHeading').textContent=ids?tr('批量编辑（{0} 条）',ids.size):tr('批注详情');
 $('editor').classList.toggle('batch',!!ids);
 $('textSettings').hidden=n?.shape?.kind!=='text';
 if(!$('textSettings').hidden)$('noteFontSize').value=n.shape.fontSize??16;
 refreshRulerFields(n);
 const angle=n?.shape?.kind==='angle'?angleGeometry(n.shape,...sourceSize()).label:null;
 $('angleSettings').hidden=$('angleDegrees').disabled=!angle;
 const key=angle?n.id+angle:'';
 if(key!==angleFieldKey){angleFieldKey=key;$('angleDegrees').value=angle?parseFloat(angle):''}
 $('emptyDetails').hidden=!!(n||ids);$('detailFields').hidden=!n&&!ids;
 const canEdit=ready||imageDoc();
 $('annotationTools').disabled=!canEdit;
 $('clear').disabled=!n?.shape;
 $('removePicture').hidden=canEdit&&!n?.pictures?.length;
 if(ids){refreshBatchFields(doc.notes.filter(note=>ids.has(note.id)));return}
 for(const id of ['noteStart','noteDuration','noteOpacity'])$(id).placeholder='';
 if(!n)return;
 if(!editing)$('body').value=n.text;
 $('noteTiming').hidden=imageDoc();if(document.activeElement!==$('noteDuration'))$('noteDuration').value=n.endUs===null?'0':String((n.endUs-n.startUs)/1e6);$('noteDuration').max=(doc.durationUs-n.startUs)/1e6;
 if(document.activeElement!==$('noteStart'))$('noteStart').value=n.startUs/1e6;
 $('noteStart').max=(doc.durationUs-Math.max(1,(n.endUs??n.startUs)-n.startUs))/1e6;
 $('noteDuration').disabled=!!n.voice;
 $('noteOpacity').value=noteOpacity(n);
 updateColors(n,$('colors'),'aria-pressed');
}
bindOpacity($('noteOpacity'),detailNote,true);
function closeEditor(){
 pendingMeasurement=null;
 $('canvasTextBox').setAttribute('hidden','');
 endGeometryDrag(false);activePicture=-1;editing=null;lastEditGroup=null;anchor=null;setTool(null);refreshDetails();paint();window.captureButtons?.();
}
function begin(note,focus=true){
 if(!(ready||imageDoc())||!note||window.voiceActive?.())return;
 if(clipSelection.length>1&&clipSelection.every(c=>c.track==='note')){
  const exists=doc.notes.some(n=>n.id===note.id);
  clipSelection=exists?[{track:'note',id:note.id}]:[];
  selected=listAnchor=exists?note.id:null;render();
 }
 if(editing?.id!==note.id){
  closeEditor();transport.pause();editing=structuredClone(note);
  activePicture=note.shape?-1:(editing.pictures?.length??0)-1;$('body').value=note.text;refreshDetails();paint();
 }
 if(focus)$('body').focus({preventScroll:true});
}
function persistEdit(group=null){
 if(!editing)return;
 const input=$('body').value.trim();
 if(group==='text'||input!==editing.text){editing.text=input;delete editing.autoMeasurementText}
 const measured=withMeasurementText(editing,doc.rulerScales);
 if(group!=='text'&&(measured!==editing||measured.autoMeasurementText))$('body').value=measured.text;
 editing=measured;
 const n=structuredClone(editing);
 const i=doc.notes.findIndex(x=>x.id===n.id);
 if(i>=0&&JSON.stringify(doc.notes[i])===JSON.stringify(n))return;
 const notes=doc.notes.slice();if(i<0)notes.push(n);else notes[i]=n;
 commit(notes,n.id,group);
}
function finishEdit(){
 if(tool)setTool(null);
 if(!editing)return;
 endGeometryDrag(false);
 persistEdit();
 closeEditor();
}
function enterDetails(e){
 if(!editing&&!batchIds()&&e.target.closest('#detailFields,#clear,#removePicture'))begin(doc?.notes.find(x=>x.id===selected),false);
}
document.addEventListener('focusin',enterDetails);
document.addEventListener('click',enterDetails,true);
$('body').addEventListener('input',e=>{if(!e.isComposing)persistEdit('text')});
$('body').addEventListener('compositionend',()=>persistEdit('text'));
$('body').addEventListener('blur',()=>{lastEditGroup=null});
function editCanvasText(){
 if(editing?.shape?.kind!=='text')return;
 resetPreview();
 const box=$('canvasTextBox'),field=$('canvasText'),rect=shapeRect(editing.shape,1,1,0);
 for(const [attr,value] of Object.entries(rect))box.setAttribute(attr,value*100+'%');
 box.removeAttribute('hidden');
 field.value=$('body').value;field.style.color=noteColor(editing);
 field.style.fontSize=(editing.shape.fontSize??16)+'px';field.style.lineHeight='1.375';
 field.focus({preventScroll:true});field.select();
}
function syncCanvasText(){
 if($('canvasTextBox').hasAttribute('hidden')||!editing)return;
 $('body').value=$('canvasText').value;persistEdit('text');
}
$('canvasText').addEventListener('input',e=>{if(!e.isComposing)syncCanvasText()});
$('canvasText').addEventListener('compositionend',syncCanvasText);
$('canvasText').addEventListener('blur',()=>{
 syncCanvasText();$('canvasTextBox').setAttribute('hidden','');lastEditGroup=null;
});
$('canvasText').addEventListener('pointerdown',e=>e.stopPropagation());
$('canvasText').addEventListener('wheel',e=>e.stopPropagation());
$('canvasText').addEventListener('contextmenu',e=>e.stopPropagation());
$('canvasText').addEventListener('keydown',e=>{
 if(!e.isComposing && (bound('confirm',e)||bound('cancel',e))){
  e.preventDefault();e.stopPropagation();syncCanvasText();finishEdit();$('stage').focus({preventScroll:true});
 }
});
let committingDetailClick=false,pendingDetailRender=false;
function leaveDetails(e){
 const field=document.activeElement;
 if(e.type==='pointerdown'&&e.button===0){
  // WebView2 fires change on blur. Commit while the original selection still owns the input.
  committingDetailClick=true;
  try{
   if(field!==e.target&&field?.matches('#detailFields input[type="number"]'))field.blur();
   // A ruler length and its unit form one calibration. Apply them together when leaving the row.
   if(pendingMeasurement&&!pendingMeasurement.row.contains(e.target))pendingMeasurement.button.click();
  }finally{committingDetailClick=false}
 }
 if(e.type==='focusin'&&e.target===$('stage'))return;
 if((editing||tool)&&!imagePending&&!e.target.closest('#editor,#annotationTools,#overlay,#resetViewport,#notePreview,#canvasMenu,.noteCopy,#noteActions'))finishEdit();
}
document.addEventListener('pointerdown',leaveDetails,true);
document.addEventListener('focusin',leaveDetails,true);
// Rendering replaces list rows and timeline marks. Keep the pressed target alive through its click.
function finishDetailRender(){if(pendingDetailRender)render()}
document.addEventListener('pointerup',()=>{if(pendingDetailRender)setTimeout(finishDetailRender,0)},true);
document.addEventListener('pointercancel',finishDetailRender,true);
window.addEventListener('blur',finishDetailRender);
function blankNote(a,b){
 if(doc.notes.length>=10000){status(tr('本审阅已达到 10000 条批注上限。'),true);return null}
 if(doc.lastNoteNumber>=2147483647){status(tr('本审阅的批注编号已用尽。'),true);return null}
 return {id:crypto.randomUUID(),number:doc.lastNoteNumber+1,opacity:defaultOpacity,color:palette[doc.lastNoteNumber%palette.length][1],pictures:null,startUs:a,endUs:b,text:'',shape:null,voice:null};
}
function newNote(a,b){finishEdit();const n=blankNote(a,b);if(!n)return;begin(n);persistEdit();rows.get(n.id)?.scrollIntoView({block:'nearest'})}
function duplicateNote(id){
 if(!id||!canAnnotate()||tool||drag||geometryDrag)return;
 finishEdit();
 const note=doc.notes.find(n=>n.id===id);if(!note)return;
 const fresh=blankNote(note.startUs,note.endUs);if(!fresh)return;
 const copy={...structuredClone(note),id:fresh.id,number:fresh.number,color:noteColor(note)};
 commit([...doc.notes,copy],copy.id,null,id);
}
let focusAfterFullscreen=false;
function focusNoteText(){
 if(isFullPreview()){focusAfterFullscreen=true;send('previewFullscreen',{on:false})}
 else $('body').focus({preventScroll:true});
}
function clearNoteSelection(){
 if(!selected&&!editing)return;
 const batch=$('editor').classList.contains('batch');listAnchor=null;
 finishEdit();const id=selected;selected=null;
 if(!id)return;
 clipSelection=clipSelection.filter(c=>c.track!=='note');
 if(batch){resetPreview();render();return}
 rows.get(id)?.classList.remove('selected');rows.get(id)?.querySelector('.stamp')?.removeAttribute('aria-current');
 $('markLanes').querySelector('[data-id="'+id+'"]')?.setAttribute('aria-pressed','false');
 resetPreview();refreshDetails();paint();
 updateClipActions(doc.timeline??window.initialEdits?.value,ready&&!imageDoc());
}
document.addEventListener('pointerdown',e=>{
 if(!doc||tool||geometryDrag)return;
 const el=e.target;
 if(e.button!==0&&!(e.button===2&&el.closest('#trackDesk')))return;
 if(el.closest('#stage')&&!el.closest('input,textarea,button,#notePreview'))$('stage').focus({preventScroll:true});
 if(el.closest('#markLanes [data-id],#noteGroupMenu,.markCount,[data-note],[data-track="note"],#notePreview,#canvasMenu,#editor,button:not(.editClip),input:not(#seek),select,textarea,a'))return;
 if(el.closest('#stage,#trackDesk,#list,#reviewPanel,#viewer,main')){
  clearNoteSelection();
  if(el.closest('#stage'))$('stage').focus({preventScroll:true});
  else if(el.closest('#trackDesk'))$('timeline').focus({preventScroll:true});
 }
},true);
function select(id,{seek=true}={}){
 const batch=$('editor').classList.contains('batch');
 finishEdit();const n=doc.notes.find(x=>x.id===id);if(!n)return;
 listAnchor=id;
 const previous=selected;selected=id;clipSelection=[{track:'note',id}];if(seek)seekUs(n.startUs);
 if(batch){render();return}
 // Keep both click targets mounted so Windows can deliver a native double-click.
 for(const noteId of new Set([previous,id])){
  if(!noteId)continue;
  const active=noteId===id,row=rows.get(noteId);
  if(row){
   row.classList.toggle('selected',active);
   const stamp=row.querySelector('.stamp');
   if(active)stamp.setAttribute('aria-current','true');else stamp.removeAttribute('aria-current');
  }
  $('markLanes').querySelector('[data-id="'+CSS.escape(noteId)+'"]')?.setAttribute('aria-pressed',String(active));
 }
 refreshDetails();window.captureButtons?.();paint();window.renderClips?.();
 layoutMarks();rows.get(id)?.scrollIntoView({block:'nearest'});
}
function selectListRange(id,e){
 if(!canAnnotate())return;
 finishEdit();transport.pause();lastEditGroup=null;
 const additive=e.ctrlKey||e.metaKey;
 const ids=additive?(batchIds()??new Set(selected?[selected]:[])):new Set();
 if(e.shiftKey){
  const order=notesByTime(doc.notes).map(n=>n.id);
  if(!order.includes(listAnchor))listAnchor=selected??id;
  const a=order.indexOf(listAnchor),b=order.indexOf(id);
  for(const entry of order.slice(Math.min(a,b),Math.max(a,b)+1))ids.add(entry);
 }else{
  if(ids.has(id))ids.delete(id);else ids.add(id);
  listAnchor=id;
 }
 selected=ids.has(id)?id:[...ids].at(-1)??null;
 clipSelection=[...ids].map(id=>({track:'note',id}));
 render();
}
function snapshotNotes(){return editState()}
function sendReviewNotes(){
 send('notes',{documentId:doc.id,notes:doc.notes,timeline:doc.timeline??null,rulerScales:doc.rulerScales??null,durationUs:doc.durationUs});
}
function refreshLoadedMeasurements(){
 if(busy||!(ready||imageDoc()))return;
 if(editing?.autoMeasurementText){
  const measured=withMeasurementText(editing,doc.rulerScales);
  if(measured!==editing){editing=measured;$('body').value=editing.text}
 }
 const notes=doc.notes.map(n=>withMeasurementText(n,doc.rulerScales));
 if(notes.every((n,i)=>n===doc.notes[i]))return;
 doc.notes=notes;sendReviewNotes();return true;
}
function applyNotes(notes,id,copyFrom){
 if(doc.timeline){
  const before=new Map(doc.notes.map(n=>[n.id,n])),after=new Map(notes.map(n=>[n.id,n]));
  const clips=doc.timeline.clips.flatMap(c=>{
   const old=before.get(c.noteId),n=after.get(c.noteId);
   if(c.track!=='voice'||!old?.voice)return [c];
   if(!n?.voice||n.voice.asset!==old.voice.asset)return [];
   return n.startUs===old.startUs?[c]:[{...c,startUs:c.startUs+n.startUs-old.startUs}];
  });
  for(const n of notes)if(n.voice&&n.voice.asset!==before.get(n.id)?.voice?.asset){
   if(copyFrom&&n.id===id)clips.push(...doc.timeline.clips.filter(c=>c.track==='voice'&&c.noteId===copyFrom).map(c=>({...c,id:crypto.randomUUID(),noteId:id})));
   else clips.push({id:crypto.randomUUID(),track:'voice',startUs:n.startUs,sourceUs:0,durationUs:Math.min(n.voice.durationUs,(n.endUs??doc.durationUs)-n.startUs),asset:n.voice.asset,...(n.voice.format?{format:n.voice.format}:{}),sourceDurationUs:n.voice.durationUs,noteId:n.id});
  }
  doc.timeline={...doc.timeline,clips};
  if(doc.timeline.trimmed?.length){
   doc.timeline.trimmed=doc.timeline.trimmed.flatMap(entry=>{
    const id=entry.note?.id??entry.voice?.noteId;
    if(!before.has(id))return [entry];
    const n=after.get(id);
    if(!n||entry.voice&&n.voice?.asset!==entry.voice.asset)return [];
    // A partially trimmed Region is still one note when its text, color or attachments change.
    if(entry.note)return [{...entry,note:{...n,startUs:entry.note.startUs,endUs:entry.note.endUs}}];
    return [entry];
   });
  }
 }
 doc.notes=notes;selected=id;doc.lastNoteNumber=notes.reduce((max,n)=>Math.max(max,n.number),doc.lastNoteNumber);
 const noteIds=new Set(notes.map(n=>n.id));
 clipSelection=clipSelection.filter(c=>c.track!=='note'||noteIds.has(c.id));
 if(doc.timeline)transport.refreshDuration();
 sendReviewNotes();
 if(committingDetailClick)pendingDetailRender=true;else render();
}
function commit(notes,id,group=null,copyFrom=null,scales=doc.rulerScales){
 const key=group&&id+':'+group;
 if(!key||key!==lastEditGroup){history.push(snapshotNotes());if(history.length>80)history.shift()}
 doc.rulerScales=scales;lastEditGroup=key;future=[];applyNotes(notes,id,copyFrom);
}
function moveHistory(redo){
 if(!canAnnotate())return;
 if(drag)cancelTimelineDrag();
 const from=redo?future:history,to=redo?history:future;
 if(from.length){
  closeEditor();to.push(snapshotNotes());const state=from.pop();
  applyEditState(state);
 }
 if(document.activeElement===$('body'))$('body').blur();
}
let reportedUndo=false,reportedRedo=false;
function syncHistoryButtons(){
 const available=canAnnotate(),undo=available&&history.length>0,redo=available&&future.length>0;
 if(undo===reportedUndo&&redo===reportedRedo)return;
 reportedUndo=undo;reportedRedo=redo;send('historyState',{undo,redo});
}
function deleteNote(id){
 finishEdit();
 commit(doc.notes.filter(n=>n.id!==id),selected===id?null:selected);
}
$('toggleCanvasNumbers').onclick=()=>send('toggleCanvasNumbers');
$('renumberNotes').onclick=()=>{
 if(!canAnnotate()||geometryDrag||drag)return;
 const numbers=new Map(notesByTime(doc.notes).map((n,i)=>[n.id,i+1]));
 const notes=doc.notes.map(n=>{
  const number=numbers.get(n.id);
  if(n.number===number)return n;
  // Legacy notes derive their color from the old number.
  const color=noteColor(n);
  if(editing?.id===n.id){editing.number=number;editing.color=color}
  return {...n,number,color};
 });
 commit(notes,selected);
};
// The slider thumb and the note lanes share the same usable time axis.
function positionMark(el,start,end,region,labelWidth){
 const width=region?end-start:labelWidth;
 el.style.left=(region?start:start-labelWidth/2)+'px';el.style.width=width+'px';
 el.classList.toggle('point',!region);el.classList.toggle('region',region);
 el.classList.toggle('short',region&&width<labelWidth);
}
function addTrimHandles(button){
 for(const edge of ['left','right']){
  const handle=document.createElement('span');handle.className='clipHandle '+edge;
  handle.dataset.edge=edge;handle.setAttribute('aria-hidden','true');button.append(handle);
 }
}
function showNoteGroup(button,entries){
 const menu=$('noteGroupMenu');menu.replaceChildren();
 for(const el of entries){
  const n=doc.notes.find(n=>n.id===el.dataset.id);if(!n)continue;
  const item=document.createElement('button');item.type='button';
  item.textContent='#'+n.number+'　'+noteDescription(n).split('\n')[0];
  item.style.setProperty('--mark',noteColor(n));item.setAttribute('aria-pressed',String(n.id===selected));
  item.onclick=()=>{menu.hidePopover();clipSelection=[{track:'note',id:n.id}];select(n.id);$('timeline').focus({preventScroll:true})};
  menu.append(item);
 }
 const r=button.getBoundingClientRect();menu.showPopover();
 menu.style.left=clamp(r.left,4,Math.max(4,innerWidth-menu.offsetWidth-4))+'px';
 menu.style.top=Math.max(4,r.top-menu.offsetHeight-4)+'px';menu.querySelector('button')?.focus({preventScroll:true});
}
function layoutMarks(){
 const lanes=$('markLanes'),entries=[...lanes.querySelectorAll('[data-track="note"]')];
 lanes.querySelectorAll('.markCount').forEach(el=>el.remove());
 const sameFrame=new Map();
 let maxLabel=0;
 for(const el of entries)el.hidden=false;
 for(const el of entries){
  const labelWidth=el.firstElementChild.offsetWidth;maxLabel=Math.max(maxLabel,labelWidth);
  const key=el.dataset.frame;
  if(!sameFrame.has(key))sameFrame.set(key,[]);
  sameFrame.get(key).push({el,labelWidth});
 }
 const pad=Math.max(12,Math.ceil(maxLabel/2)+2);
 $('timeline').style.setProperty('--pad',pad+'px');
 const width=lanes.getBoundingClientRect().width;
 const groups=[];
 for(const marks of sameFrame.values()){
  const first=marks[0].el,start=Number(first.dataset.start)*width;
  // Compare start labels at the current zoom. A long Region still draws to its true end.
  const label=Math.max(...marks.map(m=>m.labelWidth));
  const left=start-label/2,right=start+label/2;
  const last=groups.at(-1);
  if(last&&left<last.edge+3){
   last.marks.push(...marks);
   if(!last.crowded){last.edge+=24;last.crowded=true}
  }
  else groups.push({marks:[...marks],edge:right+(marks.length>1?24:0),crowded:marks.length>1});
 }
 for(const group of groups){
  const active=group.marks.find(m=>m.el.dataset.id===selected)??group.marks[0];
  for(const m of group.marks){
   const {el,labelWidth}=m;
   const region=el.classList.contains('region'),start=Number(el.dataset.start)*width,end=Number(el.dataset.end)*width;
   el.style.bottom='3px';el.style.setProperty('--label-width',labelWidth+'px');
   positionMark(el,start,end,region,labelWidth);el.hidden=m!==active;
   el.style.zIndex=el.dataset.id===selected?'2':region?'0':'1';
  }
  if(group.marks.length<2)continue;
  const {el,labelWidth}=active,button=document.createElement('button');
  button.className='markCount';button.type='button';button.textContent='+'+(group.marks.length-1);
  button.setAttribute('aria-label',tr('选择重叠批注')+' ('+group.marks.length+')');
  button.style.setProperty('--mark',el.style.getPropertyValue('--mark'));
  lanes.append(button);
  const center=(Number(el.dataset.start)+Number(el.dataset.end))*width/2;
  button.style.left=clamp(center+labelWidth/2+2,-pad,width+pad-button.offsetWidth)+'px';
  button.onpointerdown=e=>e.stopPropagation();
  button.onclick=e=>{e.stopPropagation();showNoteGroup(button,group.marks.map(m=>m.el))};
 }
}
let marksWidth=-1;
new ResizeObserver(([entry])=>{if(entry.contentRect.width!==marksWidth){marksWidth=entry.contentRect.width;layoutMarks()}}).observe($('markLanes'));
function noteBody(text){
 const body=document.createElement('span');body.className='noteBody';
 // Full-width sentence punctuation separates URLs in Chinese feedback.
 const searchable=text.replace(/[。，、；：！？（）【】《》“”‘’]/g,' ');
 let end=0;
 for(const link of linkify.find(searchable,'url',{defaultProtocol:'https'})){
  if(!/^https?:\/\//i.test(link.href))continue;
  body.append(text.slice(end,link.start));const a=document.createElement('a');
  a.href=link.href;a.textContent=text.slice(link.start,link.end);
  a.onclick=e=>{e.preventDefault();e.stopPropagation();if(!busy && e.detail<=1)send('openLink',{url:a.href})};
  a.ondblclick=e=>e.stopPropagation();body.append(a);end=link.end;
 }
 body.append(text.slice(end));return body;
}
function noteActionButton(className,icon,label,action){
 const button=document.createElement('button');
 button.type='button';button.className=className;button.ariaDescription=label;button.setAttribute('aria-label',label);
 const graphic=svg('svg',{width:16,height:16,'aria-hidden':'true',viewBox:'0 0 24 24'});
 graphic.append(svg('use',{href:'#icon-'+icon}));button.append(graphic);
 button.onclick=e=>{e.stopPropagation();action()};return button;
}
async function copyNoteText(note){
 try{
  await navigator.clipboard.writeText(note.text);
  status(tr('已复制批注 #{0} 的文字',note.number));
 }catch{status(tr('未能写入剪贴板，请重试。'),true)}
}
function appendTimelineMark(n,active=n.id===selected){
 const m=document.createElement('button'),label=document.createElement('span');m.className=n.endUs===null?'point':'region';
 setNoteStyle(m,noteColor(n),'--mark');m.dataset.start=n.startUs/doc.durationUs;m.dataset.end=(n.endUs??n.startUs)/doc.durationUs;
 label.className='markLabel';label.textContent='#'+n.number;m.append(label);m.ariaDescription=label.textContent+' '+noteStamp(n)+pointSuffix(n)+' '+n.text;m.setAttribute('aria-label',m.ariaDescription);
 m.dataset.frame=frames.length?index(n.startUs):n.startUs;m.dataset.track='note';m.dataset.id=n.id;
 if(!n.voice){addTrimHandles(m);m.ariaDescription+=tr(' · 拖动两端调整批注时长')}
 if(n.endUs!=null)m.ariaDescription+=tr(' · 双击循环此区间');
 m.setAttribute('aria-pressed',String(active));m.disabled=!ready;
 $('markLanes').append(m);
}
let reportedCanOpen;
function render(){
 pendingDetailRender=false;
 $('exportExcel').disabled=!ready||imageDoc()||!doc?.notes.length;$('exportVideo').disabled=$('exportGif').disabled=!ready||imageDoc();refreshDetails();const notes=doc?.notes??[];rows.clear();$('count').textContent=notes.length;$('list').replaceChildren();$('markLanes').replaceChildren();
 const ordered=notesByTime(notes),batch=batchIds();
 $('renumberNotes').disabled=!(ready||imageDoc())||ordered.every((n,i)=>n.number===i+1);
 for(const n of ordered){
 const active=batch?batch.has(n.id):n.id===selected;
 const b=document.createElement('div'),t=document.createElement('button');rows.set(n.id,b);b.dataset.note=n.id;setNoteStyle(b,noteColor(n));b.className='note'+(active?' selected':'');b.classList.toggle('hovered',n.id===hovered);t.className='stamp';t.textContent=noteStamp(n);const badge=document.createElement('strong');badge.className='noteNumber';badge.textContent='#'+n.number;t.prepend(badge,' ');
 const description=noteBody(noteDescription(n));description.id='note-body-'+n.id;
 t.setAttribute('aria-describedby',description.id);
 if(active)t.setAttribute('aria-current','true');
 b.append(t,description);
 b.onpointerdown=e=>{
  if(e.button!==0||!(e.ctrlKey||e.metaKey||e.shiftKey)||e.target.closest('a,.noteDelete,.noteCopy'))return;
  e.preventDefault();
  if(document.activeElement?.closest('#editor'))document.activeElement.blur();
  selectListRange(n.id,e);
 };
 b.onclick=e=>{
  if(e.ctrlKey||e.metaKey||e.shiftKey){if(!e.detail)selectListRange(n.id,e);return}
  select(n.id);
  if(e.detail===0)rows.get(n.id)?.querySelector('.stamp').focus({preventScroll:true});
 };
 b.ondblclick=e=>{
  if(e.button===0&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.target.closest('a,.noteCopy,.noteDelete'))loopRegion(n);
 };
 const trash=noteActionButton('noteDelete','trash',tr('删除批注 #')+n.number,()=>deleteNote(n.id));
 const copy=noteActionButton('noteCopy','copy',tr('复制批注 #{0} 的文字',n.number),()=>copyNoteText(n));
 copy.disabled=!n.text?.trim();
 b.append(trash,copy);$('list').append(b);
 if(!imageDoc())appendTimelineMark(n,active)}
 layoutMarks();
 if((ready||imageDoc())&&!notes.length){const p=document.createElement('div');p.className='empty';p.textContent=tr('选择绘图工具，或右键画面新增批注。');$('list').append(p)}
 for(const id of ['rate','fullPreview','mutePlayback','playbackVolume','play','prev','next','seek','point','inBtn'])$(id).disabled=!ready;
 $('copyImage').disabled=$('saveImage').disabled=!imageDoc();
 $('copyFrame').disabled=$('saveFrame').disabled=!ready;
 $('point').disabled=$('save').disabled=!(ready||imageDoc());$('open').disabled=false;$('outBtn').disabled=!ready||inUs===null;
 if(reportedCanOpen!==!$('open').disabled){reportedCanOpen=!$('open').disabled;send('canOpen',{value:reportedCanOpen})}
 syncHistoryButtons();
 $('vlc').disabled=!doc;
 updateLoopButton();window.captureButtons?.();paint();window.renderClips?.()}
$('exportExcel').onclick=()=>{finishEdit();transport.pause();send('exportExcel')};
function exportTimelineMedia(type,options={}){
 finishEdit();transport.pause();send(type,{documentId:doc.id,range:timeSelection,...options});
}
$('exportVideo').onclick=()=>exportTimelineMedia('exportVideo');
const progressDialog=$('taskProgress');
function cancelProgress(){send('cancelPreview')}
$('cancelProgress').onclick=cancelProgress;
progressDialog.oncancel=e=>{e.preventDefault();cancelProgress()};
function showProgress(message){
 const dialog=progressDialog;
 if(!message.active){if(dialog.open)dialog.close();return}
 $('progressTitle').textContent=tr('正在生成批注预览');
 $('progressBar').value=message.percent;
 $('progressPercent').textContent=message.percent+'%';
 $('cancelProgress').textContent=tr('取消加载');
 if(!dialog.open)dialog.showModal();
}
$('open').onclick=$('start').onclick=()=>send('open');$('save').onclick=()=>send('save',{notes:doc.notes});
// Pointer capture keeps the release coordinates relative to this WebView even outside its window.
{
 const button=$('sendReaper');let down=null,suppressClick=false;
 const cancel=()=>{if(down){suppressClick=true;down=null;button.classList.remove('dragging')}};
 button.onpointerdown=e=>{
  if(e.button!==0||!e.isPrimary||busy)return;
  down={id:e.pointerId,x:e.clientX,y:e.clientY,drag:false};suppressClick=false;
  button.setPointerCapture(e.pointerId);
 };
 button.onpointermove=e=>{
  if(down?.id===e.pointerId&&!down.drag&&Math.hypot(e.clientX-down.x,e.clientY-down.y)>=5){
   down.drag=suppressClick=true;button.classList.add('dragging');
  }
 };
 button.onpointerup=e=>{
  if(down?.id!==e.pointerId)return;
  const drag=down.drag||Math.hypot(e.clientX-down.x,e.clientY-down.y)>=5;
  suppressClick=drag;down=null;button.classList.remove('dragging');
  if(drag)send('dropReaper',{x:e.clientX,y:e.clientY});
 };
 button.onlostpointercapture=button.onpointercancel=cancel;
 document.addEventListener('keydown',e=>{if(bound('cancel',e)&&down){cancel();e.preventDefault();e.stopImmediatePropagation()}},true);
 button.onclick=e=>{if(!suppressClick||e.detail===0)send('sendReaper')};
}
async function snapshot(save){
 if(busy||!ready||v.seeking)return status(tr('请等当前帧显示后再捕获。'));
 transport.pause();finishEdit();await new Promise(requestAnimationFrame);paint();
 send('snapshot',{save,playbackId,us:stamp(),ids:[...overlay.querySelectorAll('.inkBadge')].map(el=>el.dataset.note)});
}
$('copyFrame').onclick=()=>snapshot(false);$('saveFrame').onclick=()=>snapshot(true);
$('vlc').onclick=()=>{if(isFullPreview())send('previewFullscreen',{on:false});transport.pause();send('vlc',{playbackId,us:stamp()??0})};
$('play').onclick=()=>{if(transport.paused)transport.play().catch(e=>status(e.message,true));else transport.pause()};
$('prev').onclick=()=>seekUs(frames[Math.max(0,index(shown)-1)]);$('next').onclick=()=>seekUs(frames[Math.min(frames.length-1,index(shown)+1)]);
function updateLoopButton(){
 const button=$('loop');button.disabled=!ready||!timeSelection;
 button.setAttribute('aria-pressed',String(loopEnabled));
}
function outsideLoop(time){
 if(!loopEnabled)return false;
 const us=Math.round(time*1e6);return us<timeSelection.startUs||us>=timeSelection.endUs;
}
function startRangeLoop(){
 if(!ready||!timeSelection||busy||window.voiceActive?.())return;
 scrubber.reset();loopEnabled=true;updateLoopButton();transport.currentTime=timeSelection.startUs/1e6;
 transport.play().catch(e=>{if(e.name!=='AbortError')status(e.message,true)});
}
function loopRegion(note){
 if(!ready||busy||window.voiceActive?.()||note.endUs==null)return;
 setTimeSelection(note);startRangeLoop();
}
$('rate').onchange=()=>{v.defaultPlaybackRate=transport.playbackRate=Number($('rate').value)};
function adjustPlaybackRate(action){
 if(!action||!ready||busy||window.voiceActive?.()||progressDialog.open||imageDoc())return;
 const rate=$('rate');
 if(action==='rateReset')rate.value='1';
 else rate.selectedIndex=Math.max(0,Math.min(rate.length-1,rate.selectedIndex+(action==='rateUp'?1:-1)));
 rate.onchange();
}
let lastAudible=100;
function displayVolume(value){
 v.volume=window.voiceActive?.()?0:value/100;$('playbackVolume').value=value;
 if(value>0)lastAudible=value;
 setIconAction('mutePlayback',value?'speaker_2':'speaker_mute',value?tr('静音'):tr('取消静音'),value?tr('播放静音'):tr('取消播放静音'));
 $('mutePlayback').setAttribute('aria-pressed',String(value===0));
}
let volumePercentTimer;
function hideVolumePercent(){
 clearTimeout(volumePercentTimer);$('volumePercent').hidden=true;
}
function changeVolume(value){
 if(value===Math.round(v.volume*100))return;
 displayVolume(value);send('playbackVolume',{value});
 const label=$('volumePercent');
 label.textContent=value+'%';label.hidden=false;
 clearTimeout(volumePercentTimer);volumePercentTimer=setTimeout(hideVolumePercent,900);
}
$('volumeControl').addEventListener('pointerleave',()=>{if(!$('playbackVolume').matches(':active'))hideVolumePercent()});
window.addEventListener('blur',hideVolumePercent);
$('playbackVolume').oninput=e=>changeVolume(Number(e.target.value));
$('mutePlayback').onclick=()=>changeVolume(Number($('playbackVolume').value)?0:lastAudible);
let volumeWheelRemainder=0;
$('volumeControl').addEventListener('wheel',e=>{
 const slider=$('playbackVolume');
 if(slider.disabled||!e.deltaY)return;
 e.preventDefault();
 // WebView2 reports 120 wheel units per detent, including fractional touchpad input.
 const delta=e.wheelDeltaY||-e.deltaY*(e.deltaMode===1?40:e.deltaMode===2?120:1.2);
 volumeWheelRemainder+=delta*5/120;
 const step=Math.trunc(volumeWheelRemainder);
 volumeWheelRemainder-=step;
 const value=Math.max(0,Math.min(100,Number(slider.value)+step));
 if(value!==Number(slider.value))changeVolume(value);
},{passive:false});
const isFullPreview=()=>document.body.classList.contains('previewFullscreen');
$('fullPreview').onclick=()=>send('previewFullscreen',{on:!isFullPreview()});
function showFullPreview(on){document.body.classList.toggle('previewFullscreen',on);setIconAction('fullPreview',on?'full_screen_minimize':'full_screen_maximize',on?tr('退出全屏'):tr('全屏预览'),shortcutHint(on?tr('退出全屏'):tr('全屏预览'),'fullPreview'));(focusAfterFullscreen&&!on&&editing?$('body'):$('fullPreview')).focus({preventScroll:true});focusAfterFullscreen=false;layout()}
// Let each decoder seek finish. New pointer samples replace the pending target,
// so the decoder can present intermediate frames even under high-rate mouse input.
const scrubber=(()=>{
 let target=null,issued=null,raf=0,pointer=null,resume=false;
 let trimOrigin=null;
 function reset(){cancelAnimationFrame(raf);raf=0;target=issued=pointer=trimOrigin=null;resume=false;$('stage').classList.remove('trimPreview')}
 function schedule(){if(!raf)raf=requestAnimationFrame(pump)}
 function pump(){
  raf=0;if(target===null||!ready)return;
  if(v.seeking)return; // seeked will schedule the next presentation.
  if(trimOrigin!==null){
   if(issued!==target){issued=target;v.currentTime=target/1e6}
   return;
  }
  if(issued!==target){issued=target;seekFrame(issued);schedule();return}
  if(pointer===null){
   const play=resume;reset();
   if(play)transport.play().catch(e=>{if(e.name!=='AbortError')status(e.message,true)});
  }
 }
 v.addEventListener('seeked',()=>{if(target!==null)schedule()});
 function begin(e){
  if(!ready||e.button||pointer!==null)return;
  pointer=e.pointerId;resume=resume||!transport.paused;transport.pause();
 }
 function end(e){if(pointer!==e.pointerId)return;pointer=null;if(target!==null)schedule();else{const play=resume;reset();if(play)transport.play().catch(()=>{})}}
 for(const event of ['pointerup','pointercancel','lostpointercapture'])window.addEventListener(event,end,true);
 window.addEventListener('blur',()=>{if(pointer!==null)end({pointerId:pointer})});
 v.addEventListener('emptied',reset);
 return {begin,reset,active:()=>target!==null,trimming:()=>trimOrigin!==null,
  position:()=>trimOrigin!==null?Math.round(trimOrigin*1e6):target===null?null:frames[target],
  previewTrim(clip,edge,cut){
   if(trimOrigin===null){reset();trimOrigin=transport.currentTime;$('stage').classList.add('trimPreview')}
   const sourceUs=clip.sourceUs+cut-clip.startUs-(edge==='right'?1:0);
   target=transport.trimFrameCenter(sourceUs);showPlayhead(cut);schedule();
  },
  endTrim(){
   if(trimOrigin===null)return;
   const position=trimOrigin;reset();transport.currentTime=position;showPlayhead(shown);
  },
  seek(us){if(!ready)return;target=index(us);showPlayhead(frames[target]);schedule()}};
})();
function seekTimeline(us){scrubber.seek(us)}
$('seek').addEventListener('pointerdown',scrubber.begin);
$('seek').oninput=e=>seekTimeline(+e.target.value);
$('point').onclick=()=>newNote(annotationTime(),null);$('inBtn').onclick=()=>{transport.pause();inUs=stamp();render()};
$('outBtn').onclick=()=>{const end=stamp();if(end<=inUs)return status(tr('终点必须晚于起点。'),true);const a=inUs;inUs=null;newNote(a,end)};
$('loop').onclick=()=>{
 if(!ready||!timeSelection||busy||window.voiceActive?.())return;
 loopEnabled=!loopEnabled;
 if(!loopEnabled)transport.pause();
 updateLoopButton();
};
$('noteStart').onchange=()=>{
 if(imageDoc())return;
 const input=$('noteStart'),at=Math.round(input.valueAsNumber*1e6),ids=batchIds();
 if(ids){
  const starts=new Map(doc.notes.filter(n=>ids.has(n.id)).map(n=>[n.id,n.startUs]));
  const outside=doc.timeline?.clips.some(c=>{
   if(!starts.has(c.noteId))return false;
   const start=c.startUs+at-starts.get(c.noteId);
   return start<0||start+c.durationUs>doc.durationUs;
  });
  if(!Number.isFinite(at)||!input.validity.valid||outside){
   refreshDetails();status(tr('批注及关联语音必须位于时间线内。'),true);return;
  }
  changeBatch(ids,n=>n.startUs===at?n:{...n,startUs:at,endUs:n.endUs===null?null:at+(n.endUs-n.startUs)});
  seekUs(at);return;
 }
 if(!editing)return;
 const delta=at-editing.startUs;
 const outside=doc.timeline?.clips.some(c=>c.noteId===editing.id&&(c.startUs+delta<0||c.startUs+delta+c.durationUs>doc.durationUs));
 if(!input.validity.valid||!Number.isFinite(at)||outside){input.value=editing.startUs/1e6;status(tr('批注及关联语音必须位于时间线内。'),true);return}
 editing.startUs=at;if(editing.endUs!==null)editing.endUs+=delta;
 persistEdit();seekUs(at);
};
$('noteDuration').onchange=()=>{
 if(imageDoc())return;
 const ids=batchIds();
 if(ids){
  const field=$('noteDuration'),us=Math.round(field.valueAsNumber*1e6);
  if(field.disabled)return;
  if(!Number.isFinite(us)||!field.validity.valid){refreshDetails();status(tr('时长须在 0 与剩余视频时长之间。'),true);return}
  changeBatch(ids,n=>{
   const endUs=us?n.startUs+us:null;
   return n.endUs===endUs?n:{...n,endUs};
  });
  return;
 }
 if(!editing)return;
 const value=$('noteDuration').value,us=Math.round(Number(value)*1e6),max=doc.durationUs-editing.startUs;
 if(value===''||!Number.isFinite(us)||us<0||us>max||!$('noteDuration').validity.valid){status(tr('时长须在 0 与剩余视频时长之间。'),true);$('noteDuration').value=editing.endUs===null?0:(editing.endUs-editing.startUs)/1e6;return}
 editing.endUs=us>0?editing.startUs+us:null;persistEdit();refreshDetails();
};
$('noteFontSize').onchange=e=>{
 if(editing?.shape?.kind!=='text')return;
 const field=e.currentTarget,size=field.valueAsNumber;
 if(!Number.isInteger(size)||!field.validity.valid){field.value=editing.shape.fontSize??16;return}
 if(size===(editing.shape.fontSize??16))return;
 editing.shape.fontSize=size;persistEdit();
};
$('editor').addEventListener('keydown',e=>{
 if(e.key==='Enter'&&!e.isComposing&&e.target.type==='number'&&(batchIds()||e.target.id==='noteFontSize')){
  e.preventDefault();e.stopPropagation();e.target.blur();
 }
});
$('editor').onsubmit=e=>{e.preventDefault();finishEdit();document.activeElement?.blur()};
for(const k of Object.keys(shapeNames))$(k==='ruler'?'toolRuler':k).onclick=()=>k==='brush'&&tool===k?setTool(null):startDrawing(k);
$('clear').onclick=()=>{if(editing){editing.shape=null;setTool(null);persistEdit();paint()}};
const playlistToggle=$('playlistToggle');
const narrowWindow=matchMedia('(max-width:1100px)');
function setCaptureLayout(){$('capturePanel').popover=narrowWindow.matches?'auto':null}
setCaptureLayout();narrowWindow.addEventListener('change',setCaptureLayout);
const alignClips=$('alignClips');
new ResizeObserver(([entry])=>{
 const mode=entry.contentRect.width<=730?'auto':null;
 if(alignClips.popover!==mode)alignClips.popover=mode;
}).observe($('viewer'));
alignClips.addEventListener('click',e=>{
 if(e.target.closest('button') && alignClips.matches(':popover-open'))alignClips.hidePopover();
});
playlistToggle.onclick=()=>send('togglePlaylist');
document.onkeydown=e=>{
 if(e.isComposing||e.target.closest('option,select:is(:open)'))return;
 if(e.key==='Escape'&&($('clipMenu').matches(':popover-open')||$('noteGroupMenu').matches(':popover-open')))return;
 if(e.key==='Escape'&&(alignClips.matches(':popover-open')||$('capturePanel').matches(':popover-open')))return;
 const is=id=>bound(id,e);
 const typing=e.target.closest('textarea,input:not([type=range]),[contenteditable=true]');
 if(progressDialog.open){
  if(is('cancel')){e.preventDefault();cancelProgress()}
  else if(e.key==='Escape')e.preventDefault();
  return;
 }
 if(typing&&e.key.length===1&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&!(editing&&(is('confirm')||is('cancel'))))return;
 const cancel=window.shortcutBindings.cancel,mods=keyMods(e);
 if(!typing&&!mods&&e.key==='Enter'&&pathTool()&&measurementPoints.length){
  e.preventDefault();if(!e.repeat)finishClickedPath();return;
 }
 if(tool&&cancel.keys.some(b=>e.keyCode===b.vk&&(mods&b.mods)===b.mods&&(mods&~(quickMods|b.mods))===0)){
  e.preventDefault();setTool(null);return;
 }
 if(selected&&e.target.closest('#stage')&&is('cancel')){e.preventDefault();clearNoteSelection();return}
 if(is('cancel')&&isFullPreview()){e.preventDefault();send('previewFullscreen',{on:false});return}
 if(!mods && (e.key==='Enter'||e.key===' ') && e.target.closest('button,a[href],select,input[type=checkbox]'))return;
 if(e.repeat && !typing && ready && is('fullPreview') && !e.target.closest('select,#capturePanel,#canvasMenu')){e.preventDefault();return}
 if(busy||e.repeat||e.target.closest('#capturePanel'))return;
 if(!playlistToggle.hidden && e.code==='KeyL' && keyMods(e)===1){e.preventDefault();playlistToggle.click();return;}
 if(doc&&(is('undo')||is('redo'))){
  e.preventDefault();moveHistory(is('redo'));return;
 }
 if(doc&&is('save')){
  e.preventDefault();
  if(!geometryDrag&&!imagePending&&(!tool||tool==='brush'&&strokePointer===null)&&!window.voiceActive?.()){finishEdit();$('save').click()}
  return;
 }
 if(clipShortcut(e)){e.preventDefault();return}
 if(!doc&&is('paste')){e.preventDefault();send('pasteAsImage');return}
 if(doc&&is('paste')&&!(e.ctrlKey&&e.keyCode===86&&keyMods(e)===2)){
  e.preventDefault();if(canAnnotate()){transport.pause();send('pasteNotePicture',{documentId:doc.id,at:annotationTime()})}return;
 }
 if(editing){
  if(is('cancel')){e.preventDefault();finishEdit();document.activeElement?.blur();return}
  if(is('confirm')){e.preventDefault();$('editor').requestSubmit();return}
 }
 if(typing||e.target.closest('#canvasMenu,select:not(#rate)')||document.querySelector('dialog[open]'))return;
 if(timeSelection&&!drag&&!geometryDrag&&e.target.closest('#trackDesk,#timelineBar,#seek')&&(is('cancel')||e.key==='Escape'&&!mods)){
  e.preventDefault();setTimeSelection(null);return;
 }
 if(e.keyCode===86&&keyMods(e)===2&&!is('paste')&&!Object.values(window.shortcutBindings).some(action=>action.keys.some(b=>b.vk===86&&b.mods===2))){
  e.preventDefault();return;
 }
 if(ready&&!imageDoc()&&!window.voiceActive?.()){
  if(speedKeys.down(e)){e.preventDefault();return}
  if(is('fullPreview')&&!e.target.closest('select')){e.preventDefault();$('fullPreview').click();return}
  if(is('copyFrame')){
   if(e.ctrlKey&&e.keyCode===67&&!window.getSelection()?.isCollapsed)return;
   e.preventDefault();$('copyFrame').click();return;
  }
 }
 if(e.target.closest('select,#playbackVolume'))return;
 if(isFullPreview()&&!['play','prev','next'].some(is))return;
 if(is('open')){e.preventDefault();$('open').click();return}
 if(imageDoc()&&(is('prev')||is('next'))){e.preventDefault();imageView.adjacent(is('prev')?-1:1);return}
 if(!(ready||imageDoc()))return;
 if(is('duplicateNote')){e.preventDefault();duplicateNote(selected);return}
 if(ready&&!imageDoc()&&is('linkTracks')){e.preventDefault();if(!drag&&!geometryDrag&&!tool&&!window.voiceActive?.())$('linkTracks').click();return}
 if(ready&&is('picture')){e.preventDefault();pickPicture();return}
 if(ready&&is('deleteClip')){
  if(!drag&&!geometryDrag&&!window.voiceActive?.()&&!$('deleteClip').disabled){e.preventDefault();$('deleteClip').click()}
  return;
 }
 if(ready&&is('splitClip')){
  if(!drag&&!geometryDrag&&!window.voiceActive?.()&&!$('splitClip').disabled){e.preventDefault();$('splitClip').click()}
  return;
 }
 if(ready&&(is('joinClip')||is('joinNextClip'))){
  if(!drag&&!geometryDrag&&!e.target.closest('input')){e.preventDefault();$(is('joinClip')?'joinClip':'joinNextClip').click()}
  return;
 }
 const action=['point','inBtn','outBtn','play','prev','next'].find(is);
 if(action){e.preventDefault();$(action).click();return}
 if((is('nextNote')||is('prevNote'))&&doc.notes.length){
  e.preventDefault();const ns=notesByTime(doc.notes);
  select(ns[Math.min(ns.length-1,Math.max(0,ns.findIndex(x=>x.id===selected)+(is('nextNote')?1:-1)))].id);
 }
};
chrome.webview.addEventListener('message',({data:m})=>{if(m.type==='volume'){displayVolume(m.value);return}if(m.type==='previewFullscreen'){showFullPreview(m.on);return}if(m.type==='timelineData'||m.type==='shortcuts'||m.type==='clipboardPicture')return;
 if(m.type==='moveHistory'){if(doc&&m.documentId===doc.id)moveHistory(m.redo);return}
 if(m.type==='playlistState'){playlistToggle.hidden=!m.visible;playlistToggle.setAttribute('aria-expanded',String(m.expanded));return;}
 if(m.type==='fullImage'){if(m.id===doc?.id)imageView.upgrade(m.src);return;}
 if(m.type==='mediaLoading'){showMediaLoad(m.stage,m.percent);return}
 if(m.type==='loaded'||m.type==='image'){scrubber.reset();listAnchor=null}
 if(m.type==='loaded')showMediaLoad('正在加载首帧…',null,m.playbackId);
 if(m.type==='image')showMediaLoad(null);
 if(m.type==='loaded'&&m.recovering&&m.doc.id===doc?.id){
  transport.pause();ready=autoPlay=false;playbackId=m.playbackId;reviewProxy=m.proxy;
  entryUs=m.us;v.src=m.src;render();return;
 }
 if(m.type==='image'||m.type==='loaded'){videoZoom.reset();speedKeys.clear()}
 if(m.type==='image'){
  doc=m.doc;imageBase=m.images;$('imageToolbar').append($('annotationTools'));refreshPointButton();ready=autoPlay=temporary=false;entryUs=0;frames=[];shown=0;playbackId=inUs=selected=null;history=[];future=[];
  transport.pause();v.removeAttribute('src');v.load();closeEditor();$('welcome').hidden=true;document.body.classList.add('imageView');
  originalImageSize=m.originalSize??null;imageView.show(m.src,m.folder,m.scaled);refreshLoadedMeasurements();render();status(m.name);return;
 }
 if(m.type==='loaded'){transport.pause();$('editTools').before($('annotationTools'));imageView.reset();document.body.classList.remove('imageView');$('openedImage').hidden=true;$('openedImage').removeAttribute('src');autoPlay=m.autoPlay;displayVolume(m.volume);$('duration').textContent=fmt(m.doc.durationUs);$('rate').value='1';v.defaultPlaybackRate=transport.playbackRate=1;playbackId=m.playbackId;entryUs=m.us;reviewProxy=m.proxy;imageBase=m.images;temporary=!!m.temporary;doc=m.doc;refreshPointButton();frames=m.frames;shown=frames[0];ready=false;inUs=selected=null;history=[];future=[];closeEditor();$('welcome').hidden=true;$('seek').max=doc.durationUs;$('seek').value=0;$('seek').style.removeProperty('--played');v.src=m.src;render();status(tr('正在打开视频…'))}
 else if(m.type==='resumeReview'){seekUs(m.us);status(doc.fileName+(reviewProxy?tr(' · 临时审阅预览'):''))}
 else if(m.type==='preparingPreview')showProgress(m);
 else if(['voiceStarted','voiceFinishing','voiceStored','catalog','meters','region','recording','recordShortcut','pictureStored'].includes(m.type))return;
 else if(m.type==='busy'){busy=m.value;syncHistoryButtons();document.body.classList.toggle('busy',busy);if(busy){highlight(null);status(tr('正在处理文件…'))}else if(refreshLoadedMeasurements())render()}
 else if(m.type==='status'||m.type==='error')status(m.text,m.type==='error')});render();



