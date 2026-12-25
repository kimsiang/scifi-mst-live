import { appendDrawingMark } from './drawing-mark.js';
import { PRINT_PIXELS_PER_MM, withPrintDensity } from './png.js';
import { clearanceEnvelope } from './clearance.js';
import { detectorPairs } from './physics.js';
import { corrosionSummary, instrumentCompatibility } from './model.js';

const namespace = 'http://www.w3.org/2000/svg';
const colors = {
  paper: '#ffffff', ink: '#162c44', muted: '#455c72', line: '#b6c6ce', grid: '#e6edf0',
  upper: '#285e9c', lower: '#126a64', roi: '#976020', exclusion: '#a53b52', cut: '#a2365e'
};
const layerNames = {parts: 'Structure', panels: 'Detectors', zones: 'ROI and exclusions', dimensions: 'Dimensions', labels: 'Labels'};
const printLabelMm = 3.2;
const precisionNote = 'Lengths and coordinates rounded to 0.01 mm · Full values in survey JSON';
const number = value => Number(value.toFixed(3));
const fmt = value => new Intl.NumberFormat('en', {maximumFractionDigits: 2}).format(value);
const plus = (a,b) => a.map((v,i) => v + b[i]);
const minus = (a,b) => a.map((v,i) => v - b[i]);
const dot = (a,b) => a.reduce((sum,v,i) => sum + v*b[i],0);
const dist = (a,b) => Math.hypot(...minus(a,b));
const vKey = p => p.map(v => Math.round(v * 1e5)).join(',');
const lineKey = (a,b) => { const x=vKey(a), y=vKey(b); return x<y ? x+'|'+y : y+'|'+x; };
const same = (a,b) => dist(a,b)<1e-7;
const meshCache = new WeakMap();

function svgNode(tag, attrs, parent, content) {
  const el = document.createElementNS(namespace,tag);
  for (const [name,val] of Object.entries(attrs || {})) if(val !== undefined) el.setAttribute(name,String(val));
  if (content !== undefined) el.textContent = content;
  if (parent) parent.appendChild(el);
  return el;
}
function label(parent,x,y,text,size=printLabelMm,extra={}) {
  return svgNode('text',{x:number(x),y:number(y),'font-size':Math.max(printLabelMm,size),fill:colors.ink,...extra},parent,text);
}
function rule(parent,a,b,attrs={}) {
  return svgNode('line',{x1:number(a[0]),y1:number(a[1]),x2:number(b[0]),y2:number(b[1]),stroke:colors.line,'stroke-width':0.28,...attrs},parent);
}
function path(points,closed=false) {
  return points.length ? 'M'+points.map(p=>p.map(number).join(' ')).join('L')+(closed?'Z':'') : '';
}
function bounds(points) {
  let lo=[Infinity,Infinity], hi=[-Infinity,-Infinity];
  for(const p of points) for(let i=0;i<2;i++){ lo[i]=Math.min(lo[i],p[i]); hi[i]=Math.max(hi[i],p[i]); }
  return Number.isFinite(lo[0]) ? {lo,hi} : null;
}
function getMesh(part) {
  if (!part.vertices?.length || !part.faces?.length) return null;
  const prior=meshCache.get(part.vertices);
  if(prior && prior.faces===part.faces) return prior;
  const triangles=part.faces.map(f=>f.map(index=>part.vertices[index]));
  const edges=new Map();
  for(const tri of triangles){
    const [a,b,c]=tri;
    const signed=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    if(Math.abs(signed)<1e-10) continue;
    for(let i=0;i<3;i++){
      const u=tri[i], v=tri[(i+1)%3], key=lineKey(u,v);
      const edge=edges.get(key) || {a:u,b:v,pos:false,neg:false,count:0};
      if(signed>0)edge.pos=true;else edge.neg=true;
      edge.count++; edges.set(key,edge);
    }
  }
  const outline=[...edges.values()].filter(e=>e.count===1 || (e.pos && e.neg)).map(e=>[e.a,e.b]);
  const mesh={triangles,outline,faces:part.faces};
  meshCache.set(part.vertices,mesh);
  return mesh;
}
function footprint(o){
  const angle=(o.yaw || 0)*Math.PI/180, c=Math.cos(angle), s=Math.sin(angle);
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j])=>{
    const x=i*o.w/2,y=j*o.d/2;
    return [o.x+x*c-y*s,o.y+x*s+y*c];
  });
}
function profiles(plan,layers){
  const panels=layers.panels?plan.panels:[];
  const clearance=panels.map(o=>clearanceEnvelope(o,plan)).filter((box,i)=>{
    const panel=panels[i];
    return box.w!==panel.w || box.d!==panel.d || Math.abs(box.t-panel.t)>1e-6;
  });
  return [
    ...(layers.parts?plan.parts.map(o=>({o,type:'parts'})):[]),
    ...clearance.map(o=>({o,type:'clearance'})),
    ...panels.map(o=>({o,type:'panels'})),
    ...(layers.zones?plan.zones.map(o=>({o,type:'zones'})):[])
  ].map(record=>({...record,foot:footprint(record.o),mesh:record.type==='parts'?getMesh(record.o):null}));
}
function cutFrame(section){
  const [a,b]=section, length=dist(a,b);
  const along=minus(b,a).map(v=>v/length), normal=[-along[1],along[0]];
  return {a,b, station:p=>dot(minus(p.slice(0,2),a),along), side:p=>dot(minus(p.slice(0,2),a),normal)};
}
function sliceEdges(vertices,cut){
  const hits=[];
  for(let i=0;i<vertices.length;i++){
    const a=vertices[i], b=vertices[(i+1)%vertices.length], sa=cut.side(a), sb=cut.side(b);
    if(Math.abs(sa)<1e-7 && !hits.some(v=>same(v,a)))hits.push(a);
    if(sa*sb < -1e-14){
      const f=sa/(sa-sb), p=a.map((v,j)=>v+(b[j]-v)*f);
      if(!hits.some(v=>same(v,p))) hits.push(p);
    }
  }
  return hits;
}
function sectionOf(record,cut){
  const {o,foot,mesh}=record;
  if(!mesh){
    const hits=sliceEdges(foot,cut);
    if(hits.length<2)return {segments:[],points:[]};
    const u=hits.map(cut.station), l=Math.min(...u), r=Math.max(...u), h=(o.t??o.h)/2;
    const points=[[l,o.z-h],[r,o.z-h],[r,o.z+h],[l,o.z+h]];
    return {segments:[],points};
  }
  const segments=new Map(), coplanar=new Map();
  for(const tri of mesh.triangles){
    const pts=tri.map(vertex=>plus(vertex,[o.x,o.y,o.z]));
    const project=p=>[cut.station(p),p[2]];
    if(pts.every(p=>Math.abs(cut.side(p))<1e-7)){
      for(let i=0;i<3;i++){
        const pair=[project(pts[i]),project(pts[(i+1)%3])], key=lineKey(...pair);
        const edge=coplanar.get(key) || {pair,count:0};
        edge.count++;coplanar.set(key,edge);
      }
    }else{
      const hits=sliceEdges(pts,cut);
      if(hits.length===2){
        const pair=hits.map(project);
        segments.set(lineKey(...pair),pair);
      }
    }
  }
  for(const [key,edge] of coplanar)if(edge.count===1)segments.set(key,edge.pair);
  return {segments:[...segments.values()],points:[]};
}
function preferredScale(min){
  const ten=Math.pow(10,Math.floor(Math.log10(Math.max(0.01,min))));
  return ([1,1.25,1.5,2,2.5,3,4,5,6.25,7.5,10].find(v=>v*ten+1e-9>=min) || 10)*ten;
}
function viewTransform(range,box,choice){
  const b=range || {lo:[-50,-50],hi:[50,50]};
  const span=minus(b.hi,b.lo);
  const needed=Math.max(span[0]/(box.w-26),span[1]/(box.h-30),0.01);
  const scale=Number(choice)>0 ? Number(choice) : preferredScale(needed);
  const c=plus(b.hi,b.lo).map(v=>v/2);
  const map=p=>[box.x+box.w/2+(p[0]-c[0])/scale,box.y+box.h/2-(p[1]-c[1])/scale];
  return {scale,map,clipped:scale+1e-9<needed,box};
}
function paint(o,type,ink){
  if(type==='clearance')return {stroke:colors.muted,fill:'none',dash:'1.8 1.2'};
  if(type==='parts')return {stroke:ink,fill:'#dfe8ed',dash:null};
  if(type==='panels')return o.role==='upper'?{stroke:colors.upper,fill:'#cbdff4'}:{stroke:colors.lower,fill:'#c5e6dd'};
  return o.kind==='roi'?{stroke:colors.roi,fill:'#fae8b6',dash:'1.8 1'}:{stroke:colors.exclusion,fill:'#f7d4d9',dash:'3 1'};
}
function shortText(value,n){const s=String(value??'');return s.length>n?s.slice(0,n-1)+'…':s;}
function drawBox(group,points,fill,stroke,width,dash){
  svgNode('path',{d:path(points,true),fill,'fill-opacity':0.65,stroke,'stroke-width':width,'stroke-dasharray':dash,'stroke-linejoin':'round'},group);
}
function projectTop(g,record,view,cfg){
  const {o,foot,type,mesh}=record,{map}=view, p=paint(o,type,cfg.ink);
  if(mesh){
    const proj=v=>map([v[0]+o.x,v[1]+o.y]);
    // A single paint operation keeps the triangle fill uniform across coplanar faces.
    const tris=mesh.triangles.map(t=>{
      const pts=t.map(proj);
      const area=(pts[1][0]-pts[0][0])*(pts[2][1]-pts[0][1])-(pts[1][1]-pts[0][1])*(pts[2][0]-pts[0][0]);
      return Math.abs(area)<1e-9?'':path(area>0?pts:[pts[0],pts[2],pts[1]],true);
    });
    svgNode('path',{d:tris.join(''),fill:p.fill,stroke:'none'},g);
    svgNode('path',{d:mesh.outline.map(pair=>path(pair.map(proj))).join(''),fill:'none',stroke:p.stroke,'stroke-width':cfg.pen},g);
  }else drawBox(g,foot.map(map),p.fill,p.stroke,cfg.pen,p.dash||undefined);
}
function clippedLine(cut,view){
  const a=view.map(cut.a), b=view.map(cut.b), v=minus(b,a), box=view.box;
  let lo=-Infinity,hi=Infinity;
  for(let i=0;i<2;i++){
    const edge=i===0?box.x:box.y, span=i===0?box.w:box.h;
    if(Math.abs(v[i])<1e-9){if(a[i]<edge||a[i]>edge+span)return null;continue;}
    const t1=(edge+5-a[i])/v[i],t2=(edge+span-5-a[i])/v[i];
    lo=Math.max(lo,Math.min(t1,t2)); hi=Math.min(hi,Math.max(t1,t2));
  }
  return lo<=hi?[lo,hi].map(t=>a.map((x,i)=>x+v[i]*t)):null;
}
// Measure at ten times print size so rounding in the canvas does not affect layout.
let metrics;
function textWidth(text){
  if(metrics===undefined){
    metrics=document.createElement?.('canvas')?.getContext?.('2d') || null;
    if(metrics)metrics.font='32px Arial, Helvetica, sans-serif';
  }
  if(metrics)return metrics.measureText(text).width/10;
  return Array.from(text).reduce((width,ch)=>width+(ch.charCodeAt(0)>255?3.2:2),0);
}
function fitText(value,width){
  if(textWidth(value)<=width)return value;
  const chars=Array.from(value);
  while(chars.length && textWidth(chars.join('')+'…')>width)chars.pop();
  return chars.join('')+'…';
}
function reserve(view,x,y,w,h){
  const {box,occupied}=view;
  if(x<box.x+1 || x+w>box.x+box.w-1 || y<box.y+1 || y+h>box.y+box.h-1)return false;
  if(occupied.some(r=>x<r.x+r.w && x+w>r.x && y<r.y+r.h && y+h>r.y))return false;
  occupied.push({x,y,w,h});
  return true;
}
function dimension(g,view,a,b,text,offset){
  const dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);
  if(len<1.5)return;
  const perp=[-dy/len,dx/len], move=(p,d)=>p.map((v,i)=>v+perp[i]*d);
  let angle=Math.atan2(dy,dx)*180/Math.PI;
  if(angle>90)angle-=180;
  if(angle< -90)angle+=180;
  const width=textWidth(text)+2;
  const w=(Math.abs(dx)*width+Math.abs(dy)*5)/len;
  const h=(Math.abs(dy)*width+Math.abs(dx)*5)/len;
  const mid=plus(a,b).map(v=>v/2);
  // Crowded measurements always remain available in the schedule.
  for(const side of [1,-1]){
    const center=move(mid,side*(offset+3));
    if(!reserve(view,center[0]-w/2,center[1]-h/2,w,h))continue;
    const l=move(a,side*offset),r=move(b,side*offset),style={stroke:colors.muted,'stroke-width':0.25};
    rule(g,a,move(l,side),style);
    rule(g,b,move(r,side),style);
    rule(g,l,r,style);
    for(const p of [l,r])rule(g,move(p,-1.15),move(p,1.15),style);
    const at=move(center,dx<0?-1.1:1.1);
    label(view.captions,at[0],at[1],text,printLabelMm,{'text-anchor':'middle',transform:`rotate(${number(angle)} ${number(at[0])} ${number(at[1])})`,'paint-order':'stroke',stroke:'white','stroke-width':1.1,'stroke-linejoin':'round',fill:colors.muted});
    return;
  }
}
function note(g,anchor,labelText,view,index){
  const text=fitText(labelText,46),w=textWidth(text)+2,h=5.2,box=view.box;
  const [x,y]=anchor, rightFirst=index%2===0;
  for(const dy of [-3,4,-10,11,-17,18,-24,25]){
    for(const right of [rightFirst,!rightFirst]){
      const xx=right?x+5:x-w-5;
      if(xx<box.x+2 || xx+w>box.x+box.w-2)continue;
      const px=xx;
      const py=Math.max(box.y+5,Math.min(y+dy,box.y+box.h-2));
      if(!reserve(view,px-1,py-3.6,w+2,h))continue;
      const join=right?px:px+w;
      rule(g,[x,y],[join,py-1.25],{stroke:colors.muted,'stroke-width':0.22});
      label(view.captions,join,py,text,printLabelMm,{'text-anchor':right?'start':'end','paint-order':'stroke',stroke:'white','stroke-width':1.35,'stroke-linejoin':'round',fill:colors.ink});
      return true;
    }
  }
  return false;
}

// Prefer a reference at the region centre. Keep coincident regions legible
// by moving their references to the nearest free position on the sheet.
function regionTag(g,view,centre,ref){
  const {box}=view;
  const [x,y]=centre;
  let position=centre;
  if(!reserve(view,x-5,y-3,10,6)){
    const candidates=[];
    for(let px=box.x+6;px<=box.x+box.w-6;px+=10){
      for(let py=box.y+4;py<=box.y+box.h-4;py+=6)candidates.push([px,py]);
    }
    const distance=([px,py])=>(px-x)**2+(py-y)**2;
    candidates.sort((a,b)=>distance(a)-distance(b));
    position=candidates.find(([px,py])=>reserve(view,px-5,py-3,10,6));
    if(!position)return; // The schedule also gives each centre in survey coordinates.
    rule(g,centre,position,{stroke:colors.muted,'stroke-width':0.22});
  }
  const [px,py]=position;
  label(view.captions,px,py+1.1,ref,printLabelMm,{'text-anchor':'middle','font-weight':700,
    'paint-order':'stroke',stroke:'white','stroke-width':1.25,'stroke-linejoin':'round'});
}
function north(g,box,deg){
  const x=box.x+box.w-10,y=box.y+12;
  svgNode('circle',{cx:x,cy:y,r:7.8,fill:'white',stroke:colors.line,'stroke-width':0.25},g);
  const arr=svgNode('g',{transform:`translate(${x} ${y}) rotate(${number(deg)})`},g);
  svgNode('path',{d:'M0 -5.6 L2.5 3.5 L0 2 L-2.5 3.5Z',fill:colors.ink},arr);
  label(g,x,y+11.8,'N',2.7,{'text-anchor':'middle','font-weight':'700'});
}
function scaleBar(g,view){
  const {scale,box}=view, target=(box.w/5)*scale;
  const power=10**Math.floor(Math.log10(target));
  const length=([5,2,1].find(v=>v*power<=target)||1)*power;
  const draw=length/scale,x=box.x+4,y=box.y+box.h-3;
  svgNode('rect',{x:x-1,y:y-6.4,width:draw+4,height:7.5,fill:'white','fill-opacity':0.9},g);
  rule(g,[x,y],[x+draw,y],{stroke:colors.ink,'stroke-width':0.6});
  for(const xx of [x,x+draw])rule(g,[xx,y-1],[xx,y+0.8],{stroke:colors.ink,'stroke-width':0.45});
  label(g,x,y-2.2,fmt(length)+' mm',2.6);
}
function defaults(plan) {
  const d=plan.drawing || {}, arr=plan.parts.length?plan.parts:plan.panels;
  const sample=arr[0], x=sample?.x || 0,y=sample?.y || 0, half=Math.max(sample?.w/2 || 250,1);
  const defaultCut=[[x-half,y],[x+half,y]];
  const section=d.section?.length===2 && d.section.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)) && dist(...d.section)>1e-6 ? d.section : defaultCut;
  const layers=Object.fromEntries(Object.keys(layerNames).map(k=>[k,d.layers?.[k]!==false]));
  return {paper:d.paper==='A4'?'A4':'A3',planScale:d.planScale??'auto',sectionScale:d.sectionScale??'auto',section,northDeg:Number(d.northDeg)||0,layers,ink:/^#[a-f\d]{6}$/i.test(d.ink)?d.ink:'#334b63',weight:d.weight==='bold'?'bold':'standard',pen:d.weight==='bold'?0.55:0.31};
}
function dimensionRows(plan,cut){
  return plan.measurements.map((measurement,index)=>{
    const {name,axis,a}=measurement, b=measurement.b.slice();
    const component='xyz'.indexOf(axis);
    if(component>=0)for(let i=0;i<3;i++)if(i!==component)b[i]=a[i];
    const code='D'+String(index+1).padStart(2,'0');
    const length=dist(a,b), xy=dist(a.slice(0,2),b.slice(0,2));
    const inSection=Math.abs(cut.side(a))<1e-4 && Math.abs(cut.side(b))<1e-4;
    return {id:measurement.id,a,b,code,name,mode:axis==='free'?'3D':axis.toUpperCase(),length,xy,inSection};
  });
}

// Keep the original text, including spaces at word breaks, in every export.
function scheduleLines(name,width){
  if(textWidth(name)<=width)return [name];
  const lines=[];
  let line='';
  for(const char of name){
    while(line && textWidth(line+char)>width){
      const split=line.lastIndexOf(' ')+1 || line.length;
      lines.push(line.slice(0,split));
      line=line.slice(split);
    }
    line+=char;
  }
  lines.push(line);
  return lines;
}

function dimensionLayout(rows,width,height,gap){
  // Keep the compact two-column appendix only when both columns fit in full.
  const half=(width-gap)/2;
  const split=rows.length>32 && rows.every(row=>textWidth(row.name)<=half-95);
  const tableWidth=split?half:width;
  const spacing=rows.length<=4 ? 6 : Math.min(7,height/(Math.min(32,rows.length)+1));
  const tables=[[]];
  let used=spacing;
  for(const row of rows){
    const lines=scheduleLines(row.name,tableWidth-95);
    const rowHeight=spacing+4.5*(lines.length-1);
    if(used+rowHeight>height+1e-6 || (split && tables.at(-1).length===32)){
      tables.push([]);
      used=spacing;
    }
    tables.at(-1).push({...row,lines,height:rowHeight});
    used+=rowHeight;
  }
  // A wrapped inline schedule must leave at least as much drawing space as
  // the original four single-line rows and their header.
  const inlineHeight=rows.length && rows.length<=4 && used<=30 ? used+2 : 0;
  return {tables,split,spacing,width:tableWidth,inlineHeight};
}

function dimensionSchedule(svg,rows,x,y,width,spacing){
  const right=x+width;
  function entry(group,values,baseline,header=false){
    const [code,name,mode,length,projection,section]=values;
    const style=header?{fill:'#fff','font-weight':700}:{};
    const end={...style,'text-anchor':'end'};
    label(group,x+1.5,baseline,code,3.2,style);
    label(group,x+13,baseline,name,printLabelMm,style);
    label(group,right-72,baseline,mode,3.2,end);
    label(group,right-43,baseline,length,3.2,end);
    label(group,right-17,baseline,projection,3.2,end);
    label(group,right-1.5,baseline,section,3.2,end);
  }
  svgNode('rect',{x,y,width,height:spacing,fill:colors.ink},svg);
  entry(svg,['Ref','Dimension','Axis','Length (mm)','Plan XY (mm)','A–A′'],y+spacing/2+1.1,true);
  y+=spacing;
  rows.forEach((row,i)=>{
    const group=svgNode('g',{'data-dimension-id':row.id,'data-dimension-ref':row.code,'aria-label':row.name},svg);
    if(i%2===0)svgNode('rect',{x,y,width,height:row.height,fill:colors.grid},group);
    const baseline=y+spacing/2+1.1;
    entry(group,[row.code,row.lines[0],row.mode,fmt(row.length),fmt(row.xy),row.inSection?'On':'Off'],baseline);
    row.lines.slice(1).forEach((line,i)=>label(group,x+13,baseline+4.5*(i+1),line));
    y+=row.height;
  });
}

function regionSchedule(rows,pages,newPage,W,H,m){
  const right=W-m;
  const nameX=m+14, kindX=right-108;
  const columns=[m+1.5,nameX,kindX,right-58,right-30,right-2];
  let page,y;
  function entry(group,values,baseline,header=false){
    const style=header?{fill:'#fff','font-weight':700}:{};
    values.forEach((value,i)=>label(group,columns[i],baseline,value,printLabelMm,
      {...style,'text-anchor':i<3?'start':'end'}));
  }
  rows.forEach(({zone,ref},index)=>{
    const lines=scheduleLines(zone.name,kindX-nameX-4);
    const height=6+4.5*(lines.length-1);
    if(!page || y+height>H-18){
      page=newPage('Region schedule');
      pages.push(page);
      svgNode('rect',{x:m,y:33,width:W-2*m,height:7,fill:colors.ink},page);
      entry(page,['Ref','Region name','Type','X (mm)','Y (mm)','Z (mm)'],37.6,true);
      y=40;
    }
    const row=svgNode('g',{'data-zone-id':zone.id,'data-zone-ref':ref,'aria-label':zone.name},page);
    if(index%2===0)svgNode('rect',{x:m,y,width:W-2*m,height,fill:colors.grid},row);
    entry(row,[ref,lines[0],zone.kind==='roi'?'ROI':'Exclusion',fmt(zone.x),fmt(zone.y),fmt(zone.z)],y+4.1);
    lines.slice(1).forEach((line,i)=>label(row,nameX,y+4.1+4.5*(i+1),line));
    y+=height;
  });
}

function drawingFilename(name,issue,status){
  const safe=value=>value.replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').trim();
  const key=issue.revisionId ? '-'+issue.revisionId : '';
  const suffix=`-set-out-${issue.id}-R${issue.revision}${key}-${issue.date}-${safe(issue.datum)}-${status}`;
  // Keep the issue fields intact even for long, multibyte survey names.
  const encoder=new TextEncoder();
  let remaining=250-encoder.encode(suffix).length;
  let prefix='';
  for(const ch of safe(name || 'SciFi')){
    remaining-=encoder.encode(ch).length;
    if(remaining<0)break;
    prefix+=ch;
  }
  return prefix+suffix;
}

function hiddenContent(plan) {
  const layers = plan.drawing.layers || {};
  const groups = [];
  const objects = [];
  for (const [key, items] of Object.entries({
    panels:plan.panels, parts:plan.parts, zones:plan.zones, dimensions:plan.measurements
  })) {
    if (!items.length || layers[key] !== false) continue;
    groups.push(layerNames[key] + ' (' + items.length + ')');
    objects.push(...items.map(item => item.name || item.id));
  }
  if (layers.labels === false) groups.push('Labels');
  return {groups, objects};
}

export function reviewContent(plan) {
  if (!plan.panels.length) return 'Add a detector in Layout before field review.';
  const {groups} = hiddenContent(plan);
  return groups.length ? 'Show hidden layers for review · ' + groups.join(', ') + '.' : '';
}

export function reviewScope(plan) {
  const pairCount = detectorPairs(plan.panels).length;
  const label = pairCount
    ? 'Geometry and exposure · ' + pairCount + (pairCount === 1 ? ' valid pair' : ' valid pairs')
    : 'Geometry only · 0 valid pairs';
  const action = pairCount ? 'Mark reviewed' : 'Review geometry only';
  return {pairCount, label, action:plan.issue?.state === 'reviewed' ? 'Return to draft' : action};
}

export function reviewSummary(plan, sheet) {
  const {issue, settings, zones} = plan;
  const scope = sheet.scope ?? reviewScope(plan);
  const north = ((plan.drawing.northDeg % 360) + 360) % 360;
  const exclusions = zones.filter(zone => zone.kind === 'exclusion');
  const regionCount = zones.length - exclusions.length;
  const instrument = plan.instrument && instrumentCompatibility(plan);
  return [
    plan.name + ' · R' + issue.revision + ' · ' + issue.datum,
    scope.label,
    'North ' + fmt(north) + '° · Plan 1 : ' + fmt(sheet.scales[0]) + ' · Section 1 : ' + fmt(sheet.scales[1]),
    'Detectors ' + plan.panels.length + ' · Regions ' + regionCount + ' · Exclusions ' + exclusions.length,
    instrument?.ok && 'Rebar corrosion · ' + corrosionSummary(instrument.parameters),
    exclusions.length ? 'Keep clear · ' + exclusions.map(z => z.name).join(', ') : '',
    scope.pairCount && 'Exposure ' + settings.days + ' d · Flux ' + settings.intensity + ' m⁻² s⁻¹ sr⁻¹',
    scope.pairCount && 'Efficiency ' + +(100 * settings.efficiency).toPrecision(12) + '% · Transmission ' + +(100 * settings.transmission).toPrecision(12) + '%'
  ].filter(Boolean).join('\n');
}

export function drawSheet(plan,cfg=defaults(plan),conflicts=[]){
  const W=cfg.paper==='A3'?420:297, H=cfg.paper==='A3'?297:210, m=8, gap=5;
  const cut=cutFrame(cfg.section);
  const allMeasurements=dimensionRows(plan,cut);
  const measurements=cfg.layers.dimensions?allMeasurements:[];
  const schedule=dimensionLayout(measurements,W-2*m,H-33-18,gap);
  const scheduleHeight=schedule.inlineHeight;
  const appendix=measurements.length>0 && !scheduleHeight;
  const boxW=(W-2*m-gap)/2,header=37,footer=H-36, boxH=footer-header-3-scheduleHeight;
  const boxes=[{x:m,y:header,w:boxW,h:boxH},{x:m+boxW+gap,y:header,w:boxW,h:boxH}];
  const records=profiles(plan,cfg.layers);
  const section=records.map(r=>sectionOf(r,cut));
  const topPts=records.flatMap(({mesh,foot,o})=>mesh?o.vertices.map(p=>[p[0]+o.x,p[1]+o.y]):foot);
  const secPts=section.flatMap(s=>s.points.concat(s.segments.flat()));
  const topHull=bounds(topPts);
  for(const {a,b} of measurements) topPts.push(a.slice(0,2),b.slice(0,2));
  const inPlane=measurements.filter(m=>m.inSection);
  for(const {a,b} of inPlane)secPts.push([cut.station(a),a[2]],[cut.station(b),b[2]]);
  const views=[viewTransform(bounds(topPts),boxes[0],cfg.planScale),viewTransform(bounds(secPts),boxes[1],cfg.sectionScale)];
  // The locator follows the same projections as the dimension leaders. A
  // vertical off-section distance has a single XY position in the plan.
  for (const row of measurements) {
    const mid = plus(row.a, row.b).map(value => value / 2);
    const view = views[row.inSection ? 1 : 0];
    const [x, y] = view.map(row.inSection ? [cut.station(mid), mid[2]] : mid);
    const box = view.box;
    if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
      row.anchor = {x, y, view:row.inSection ? 'section' : 'plan'};
    }
  }
  const clipped=views.map((v,i)=>v.clipped?(i?'section':'plan'):null).filter(Boolean);
  let warning = '';
  if (clipped.length === 2) warning = 'Plan and section exceed sheet.';
  else if (clipped.length) warning = clipped[0] === 'plan' ? 'Plan exceeds sheet.' : 'Section exceeds sheet.';
  const issue=plan.issue ?? {id:'Unassigned',revision:'—',date:'Undated',datum:'Unspecified',state:'draft'};
  const contentWarning = reviewContent(plan);
  const hiddenLayers = Object.entries(layerNames).filter(([key]) => !cfg.layers[key]).map(([,name]) => name);
  const reasons = [];
  if (contentWarning) reasons.push(plan.panels.length ? 'Required layers hidden' : 'Detector geometry missing');
  if(clipped.length)reasons.push('Clipped '+clipped.join(' and '));
  if(conflicts.length)reasons.push(conflicts.length+' unresolved · '+shortText(conflicts[0],62));
  const draft=issue.state!=='reviewed' || reasons.length>0;
  const status=draft?'DRAFT':'REVIEWED';
  const scope=reviewScope(plan);
  const filename=drawingFilename(plan.name,issue,status);
  const issueText=[plan.name,'ID '+issue.id,'Rev '+issue.revision,issue.revisionId,
    issue.parentRevisionId && 'Parent '+issue.parentRevisionId,issue.date,'Datum '+issue.datum,status,scope.label].filter(Boolean).join(' · ');
  // Match the Z numbers used for duplicate names elsewhere in this revision.
  const regions=plan.zones.map((zone,i)=>({zone,ref:'Z'+(i+1)}));
  let needsRegions=false;
  const marks=[],folios=[];
  function newPage(title){
    const description=title+' · '+issueText;
    const svg=svgNode('svg',{width:W+'mm',height:H+'mm',viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':description,'font-family':'Arial, Helvetica, sans-serif'});
    svgNode('title',{},svg,description);
    svgNode('rect',{width:W,height:H,fill:colors.paper},svg);
    marks.push(appendDrawingMark(svg,m,6.5,15));
    label(svg,m+16,11,'Muon Technology Laboratory',3.8,{'font-weight':700,fill:colors.upper});
    label(svg,m+16,20.5,title,6.5,{'font-weight':700});
    if (issue.revisionId) label(svg,W/2,10,'Key '+issue.revisionId,3.2,{'text-anchor':'middle',fill:colors.muted});
    label(svg,W/2,17,status,5.8,{fill:draft?colors.cut:colors.lower,'font-weight':700,'text-anchor':'middle'});
    label(svg,W/2,22,scope.label,3.2,{'font-weight':700,'text-anchor':'middle'});
    folios.push(label(svg,W-m,11,'SciFi Muography',3.4,{'text-anchor':'end',fill:colors.muted}));
    label(svg,W-m,19,shortText(plan.name,cfg.paper==='A4'?32:40),cfg.paper==='A4'?3.3:4.2,{'text-anchor':'end'});
    label(svg,m,27,'ID '+issue.id,3.2,{'font-weight':700});
    label(svg,m+46,27,'Rev '+issue.revision,3.2,{'font-weight':700});
    label(svg,m+86,27,issue.date);
    label(svg,m+109,27,'Datum '+issue.datum);
    rule(svg,[m,30],[W-m,30],{stroke:colors.ink,'stroke-width':0.5});
    if (hiddenLayers.length) label(svg,m,H-8.7,'Hidden layers · '+hiddenLayers.join(', '),3.2,{fill:colors.cut});
    if (issue.parentRevisionId) label(svg,W-m,H-8.7,'Parent '+issue.parentRevisionId,3.2,{'text-anchor':'end',fill:colors.muted});
    if(reasons.length)label(svg,m,H-5,reasons.join('  /  '),3.2,{fill:colors.cut,'font-weight':700});
    if(conflicts.length)svgNode('desc',{},svg,conflicts.join('\n'));
    return svg;
  }
  const svg=newPage('Field set-out drawing');
  const defs=svgNode('defs',{},svg);
  views.forEach((view,i)=>{
    const {box}=view, {x,y,w,h}=box;
    label(svg,x,y-2.2,i?'Section A–A′':'Plan view',3.5,{'font-weight':700});
    label(svg,x+w,y-2.2,'1 : '+fmt(view.scale),3,{'text-anchor':'end',fill:colors.muted});
    svgNode('rect',{'data-frame':i?'section':'plan',x,y,width:w,height:h,fill:'#fafcfd',stroke:colors.line,'stroke-width':0.3},svg);
    const clipId='drawing-clip-'+i,mask=svgNode('clipPath',{id:clipId},defs);
    svgNode('rect',{x:x+0.2,y:y+0.2,width:w-0.4,height:h-0.4},mask);
    const group=svgNode('g',{'clip-path':`url(#${clipId})`},svg);
    const pending=[],regionLabels=[];
    records.forEach((r,j)=>{
      const {o,type}=r, s=section[j];
      let pos,centre;
      if(i===0){
        projectTop(group,r,view,cfg);
        const side=j%2===0?1:-1;
        const edge=footprint(o).reduce((best,p)=>p[0]*side>best[0]*side?p:best);
        pos=view.map([edge[0],o.y]);
        if(type==='zones')centre=view.map([o.x,o.y]);
      }else{
        if(!s.points.length&&!s.segments.length)return;
        const p=paint(o,type,cfg.ink);
        if(s.points.length)drawBox(group,s.points.map(view.map),p.fill,p.stroke,cfg.pen,p.dash||undefined);
        else svgNode('path',{d:s.segments.map(seg=>path(seg.map(view.map))).join(''),fill:'none',stroke:p.stroke,'stroke-width':cfg.pen},group);
        const b=bounds(s.points.length?s.points:s.segments.flat());
        pos=view.map([j%2===0?b.hi[0]:b.lo[0],(b.lo[1]+b.hi[1])/2]);
        if(type==='zones')centre=view.map([(b.hi[0]+b.lo[0])/2,o.z]);
      }
      if(!cfg.layers.labels || type==='clearance')return;
      if(type==='zones'){
        const {ref}=regions.find(row=>row.zone===o);
        regionLabels.push({pos,centre,ref,name:ref+' · '+o.name});
      }else pending.push({pos,name:o.name || o.id});
    });
    const leaders=svgNode('g',{},group);
    view.captions=svgNode('g',{'data-captions':i?'section':'plan'},group);
    view.occupied=[{x:x+2,y:y+h-11,w:w/5+7,h:11}];
    if(i===0){
      view.occupied.push({x:x+w-20,y,w:20,h:27});
      const endpoints=clippedLine(cut,view);
      if(endpoints){
        rule(leaders,...endpoints,{stroke:colors.cut,'stroke-width':0.35,'stroke-dasharray':'4 1 0.6 1'});
        endpoints.forEach((p,j)=>{
          view.occupied.push({x:p[0]-4,y:p[1]-4,w:8,h:8});
          svgNode('circle',{cx:number(p[0]),cy:number(p[1]),r:2.8,fill:'white',stroke:colors.cut,'stroke-width':0.3},group);
          label(group,p[0],p[1]+1,j?'A′':'A',2.9,{'text-anchor':'middle',fill:colors.cut,'font-weight':'700'});
        });
      }
    }
    // Reserve the 24 possible references before optional dimension leaders
    // and structural captions can consume the remaining space.
    regionLabels.forEach(({pos,centre,ref,name},j)=>{
      if(regions.length<=4 && textWidth(name)<=46 && note(leaders,pos,name,view,j))return;
      needsRegions=true;
      regionTag(leaders,view,centre,ref);
    });
    if(i===0){
      if(cfg.layers.dimensions && topHull){
        const b=topHull;
        dimension(leaders,view,view.map([b.lo[0],b.lo[1]]),view.map([b.hi[0],b.lo[1]]),fmt(b.hi[0]-b.lo[0])+' mm',6);
      }
      for(const m of measurements) dimension(leaders,view,view.map(m.a),view.map(m.b),m.code+' · XY '+fmt(m.xy)+' mm',1.65);
    }else{
      const visible=records.map((r,j)=>r.type==='panels'&&section[j].points.length?r.o:null).filter(Boolean);
      if(cfg.layers.dimensions && visible.length>1){
        const z=visible.map(o=>o.z), hull=bounds(secPts),lo=Math.min(...z),hi=Math.max(...z);
        if(hull)dimension(leaders,view,view.map([hull.hi[0],lo]),view.map([hull.hi[0],hi]),fmt(hi-lo)+' mm centres',5.5);
      }
      if(!section.some(s=>s.points.length||s.segments.length)){
        view.occupied.push({x,y:y+h/2-4,w,h:6});
        label(group,x+w/2,y+h/2,'No visible geometry intersects this section',3.2,{'text-anchor':'middle',fill:colors.muted});
      }
      for(const m of inPlane) dimension(leaders,view,view.map([cut.station(m.a),m.a[2]]),view.map([cut.station(m.b),m.b[2]]),m.code+' · '+m.mode+' '+fmt(m.length)+' mm',1.65);
    }
    pending.forEach(({pos,name},j)=>note(leaders,pos,name,view,j));
    scaleBar(group,view);
    if(i===0)north(group,box,cfg.northDeg);
  });
  const y=footer;
  if(scheduleHeight)dimensionSchedule(svg,schedule.tables[0],m,y-scheduleHeight+1,schedule.width,schedule.spacing);
  rule(svg,[m,y+1],[W-m,y+1],{stroke:colors.ink,'stroke-width':0.45});
  const symbolSet=[
    ['Upper',colors.upper, 'upper'], ['Lower',colors.lower, 'lower'],
    ['ROI',colors.roi, 'roi'], ['Exclusion',colors.exclusion, 'exclusion']
  ].filter(([, , key]) => records.some(({type,o}) =>
    (type==='panels' && o.role===key) || (type==='zones' && o.kind===key)));
  let xpos=m;
  for(const [text,stroke] of symbolSet){
    svgNode('rect',{x:xpos,y:y+4.8,width:3.4,height:2.6,stroke,fill:'white','stroke-width':0.55,'stroke-dasharray':text==='Exclusion'?'1.2 0.45':undefined},svg);
    label(svg,xpos+5,y+7.3,text,2.8);
    xpos+=text.length*1.7+9;
  }
  if(records.some(r=>r.type==='clearance')){
    rule(svg,[xpos,y+6.1],[xpos+7,y+6.1],{stroke:colors.muted,'stroke-width':0.5,'stroke-dasharray':'1.8 1.2'});
    label(svg,xpos+9,y+7.3,'Clearance envelope');
  }
  const pages=[svg];
  if(appendix){
    schedule.tables.forEach((rows,i)=>{
      const secondColumn=schedule.split && i===1;
      if(!secondColumn)pages.push(newPage('Dimension schedule'));
      dimensionSchedule(pages.at(-1),rows,secondColumn?m+boxW+gap:m,33,schedule.width,schedule.spacing);
    });
  }
  const schedules=[appendix && 'Dimensions p. 2',needsRegions && 'Regions p. '+(pages.length+1)].filter(Boolean);
  label(svg,W-m,y+7.3,['Dimensions in mm',...schedules].join(' · '),3,{'text-anchor':'end',fill:colors.muted});
  rule(svg,[m,y+10.5],[W-m,y+10.5]);
  label(svg,m,y+16.5,'Section endpoints  ·  (x, y) mm',3,{'font-weight':'700'});
  label(svg,W/2,y+16.5,precisionNote,printLabelMm,{'text-anchor':'middle',fill:colors.muted});
  label(svg,m,y+22.1,cfg.section.map((p,i)=>(i?'A′':'A')+' ('+p.map(fmt).join(', ')+')').join('    /    '),2.9);
  label(svg,W-m,y+16.5,'North '+fmt(((cfg.northDeg%360)+360)%360)+'° from +Y toward +X',2.9,{'text-anchor':'end'});
  label(svg,W-m,y+22.1,cfg.paper+' landscape  ·  Print at 100%',2.9,{'text-anchor':'end'});
  if(needsRegions)regionSchedule(regions,pages,newPage,W,H,m);
  for(const page of pages.slice(1))label(page,m,H-14,precisionNote,printLabelMm,{fill:colors.muted});
  if(pages.length>1)folios.forEach((folio,i)=>{folio.textContent+=' · Sheet '+(i+1)+' of '+pages.length;});
  return {
    svg,pages,warning,clipped,draft,status,issue,scope,contentWarning,filename,issueText,W,H,brandReady:Promise.all(marks),
    scales:views.map(view => view.scale),
    measurements:allMeasurements, frames:{plan:boxes[0],section:boxes[1]}
  };
}

function download(blob,filename) {
  const url=URL.createObjectURL(blob), a=document.createElement('a');
  a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function serialize({pages,W,H,issueText}){
  const serializer=new XMLSerializer();
  if(pages.length===1)return serializer.serializeToString(pages[0]);
  const height=H*pages.length;
  const stack=svgNode('svg',{width:W+'mm',height:height+'mm',viewBox:`0 0 ${W} ${height}`});
  svgNode('title',{},stack,issueText);
  pages.forEach((page,i)=>{
    const copy=page.cloneNode(true);
    copy.setAttribute('width',W);
    copy.setAttribute('height',H);
    copy.setAttribute('y',i*H);
    stack.appendChild(copy);
  });
  return serializer.serializeToString(stack);
}
async function pngBlob(sheet){
  const src=new Blob([serialize(sheet)],{type:'image/svg+xml;charset=utf-8'});
  const url=URL.createObjectURL(src);
  try{
    const image=new Image();
    await new Promise((resolve,reject)=>{ image.onload=resolve;image.onerror=()=>reject(new Error('Unable to rasterize this drawing.'));image.src=url; });
    const canvas=document.createElement('canvas');
    canvas.width=Math.round(sheet.W*PRINT_PIXELS_PER_MM);
    canvas.height=Math.round(sheet.H*PRINT_PIXELS_PER_MM*sheet.pages.length);
    const context=canvas.getContext('2d');
    if(!context)throw new Error('Insufficient memory for the PNG. Download SVG or print to PDF.');
    context.drawImage(image,0,0,canvas.width,canvas.height);
    const png=await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG encoding failed. Download SVG or print to PDF.')),'image/png'));
    return withPrintDensity(png);
  }finally{URL.revokeObjectURL(url);}
}
function printSheet(sheet){
  const frame=document.createElement('iframe');
  frame.setAttribute('title','Printable field drawing');
  frame.style.cssText='position:fixed;width:1px;height:1px;right:0;bottom:0;opacity:0;pointer-events:none;border:0';
  document.body.appendChild(frame);
  const doc=frame.contentDocument;
  doc.open();
  doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
  doc.close();
  doc.title=sheet.filename;
  const style=doc.createElement('style');
  style.textContent=`@page{size:${sheet.W}mm ${sheet.H}mm;margin:0}html,body{margin:0;padding:0}svg{display:block;width:${sheet.W}mm;height:${sheet.H}mm}svg+svg{break-before:page}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}`;
  doc.head.appendChild(style);
  for(const page of sheet.pages)doc.body.appendChild(doc.importNode(page,true));
  const win=frame.contentWindow;
  win.addEventListener('afterprint',()=>setTimeout(()=>frame.remove(),500),{once:true});
  // A layout pass before print includes the imported vector sheet in the printable document.
  void doc.body.offsetHeight;
  win.focus(); win.print();
  setTimeout(()=>frame.remove(),300000);
}

// Keep screen cropping independent of the full-size SVG used by every export.
function previewFrame(sheet,frame){
  const {x,y,w,h}=frame;
  const svg=sheet.svg.cloneNode(true);
  svg.setAttribute('viewBox',[x-1,y-6,w+2,h+7].join(' '));
  svg.setAttribute('width',w+2);
  svg.setAttribute('height',h+7);
  return svg;
}
function dimensionList(list,rows,locate,visible){
  list.replaceChildren();
  for(const row of rows){
    const item=document.createElement('li');
    const code=document.createElement('span');
    code.className='fd-reference';
    code.textContent=row.code;
    const name=document.createElement('strong');
    name.textContent=row.name;
    const length=document.createElement('span');
    length.className='fd-length';
    length.textContent=row.mode+' · '+fmt(row.length)+' mm';
    const projection=document.createElement('span');
    projection.className='fd-projection';
    projection.textContent='Plan XY '+fmt(row.xy)+' mm · '+(row.inSection?'On':'Off')+' section A–A′';
    item.append(code,name,length,projection);
    if (row.anchor) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Locate in ' + row.anchor.view;
      button.setAttribute('aria-label', button.textContent + ' · ' + row.code + ' ' + row.name);
      button.onclick = () => locate(row);
      item.append(button);
    } else if (visible) {
      projection.append(' · Outside frame. Choose Auto fit.');
    }
    list.appendChild(item);
  }
}

export function createDrawing(host,{onChange,onPick,onPending,onReview}){
  if(!document.querySelector('link[data-scifi-drawing]')){
    const css=document.createElement('link');
    css.rel='stylesheet';css.href=new URL('./drawing.css',import.meta.url).href;
    css.dataset.scifiDrawing='';document.head.appendChild(css);
  }
  const root=document.createElement('div');
  root.className='field-drawing';
  root.innerHTML=`
    <section class="fd-worktable" aria-label="Field sheet">
      <div class="fd-warn" hidden>
        <span><span data-reason></span> Choose Auto fit or a larger denominator.</span>
        <button type="button" data-act="auto-fit">Auto fit</button>
        <label><input type="checkbox" data-draft> Allow clipped export marked DRAFT</label>
      </div>
      <div class="fd-preview-controls">
        <h2>Drawing preview</h2>
        <div class="fd-preview-views" role="group" aria-label="Drawing view">
          <button type="button" data-view="sheet" aria-pressed="true">Sheet</button>
          <button type="button" data-view="plan" aria-pressed="false">Plan</button>
          <button type="button" data-view="section" aria-pressed="false">Section</button>
        </div>
        <div class="fd-preview-zoom">
          <label><span>Zoom</span><select data-zoom>
            <option value="1">Fit width</option>
            <option value="labels">Read labels</option>
            <option value="1.5">150%</option>
            <option value="2">200%</option>
            <option value="3">300%</option>
            <option value="4">400%</option>
          </select></label>
          <button type="button" data-toggle-zoom>Read labels</button>
        </div>
      </div>
      <p class="fd-pan" hidden>Drag the scrollbars or swipe to read the full drawing.</p>
      <p class="fd-location" id="fd-location" role="status"></p>
      <div class="fd-sheet" role="region" tabindex="0" aria-label="Drawing preview" aria-describedby="fd-location"></div>
      <details class="fd-review-panel">
        <summary class="fd-review">Review survey</summary>
        <div class="fd-summary"></div>
        <p class="fd-review-hold" role="status" tabindex="-1" hidden></p>
        <p class="fd-omitted" hidden></p>
        <button type="button" class="fd-restore" hidden>Show all layers</button>
        <button type="button" class="fd-approve">Mark reviewed</button>
      </details>
      <details class="fd-dimensions" open>
        <summary>Dimensions (<span data-count></span>)</summary>
        <ol class="fd-dimension-list" tabindex="0" aria-label="Dimension values"></ol>
      </details>
    </section>
    <section class="fd-setup" aria-labelledby="fd-setup-title">
      <h2 id="fd-setup-title">Sheet settings</h2>
      <div class="fd-fields">
        <label>Sheet<select data-key="paper"><option>A3</option><option>A4</option></select></label>
        <label>Plan scale<select data-key="planScale"></select></label>
        <label>Section scale<select data-key="sectionScale"></select></label>
      </div>
      <div class="fd-warn fd-scale-warning" hidden>
        <span data-reason id="fd-scale-reason" role="status"></span>
        <button type="button" data-act="auto-fit" aria-describedby="fd-scale-reason">Auto fit</button>
      </div>
      <details class="fd-details">
        <summary>Section, north and drawing style</summary>
        <div class="fd-detail-grid">
          <fieldset><legend>Section A–A′</legend>
            <div class="fd-coords">
              <label>A x (mm)<input type="number" step="any" data-xy="0"></label>
              <label>A y (mm)<input type="number" step="any" data-xy="1"></label>
              <label>A′ x (mm)<input type="number" step="any" data-xy="2"></label>
              <label>A′ y (mm)<input type="number" step="any" data-xy="3"></label>
            </div>
            <p id="section-error" class="fd-invalid" role="alert" hidden></p>
            <div class="fd-actions"><button type="button" data-act="section">Apply section</button><button type="button" data-act="discard">Discard edits</button><button type="button" data-act="pick-section">Pick on scene</button></div>
          </fieldset>
          <fieldset><legend>Orientation and linework</legend>
            <div class="fd-fields">
              <label>North clockwise from +Y (°)<input type="number" step="any" required data-key="northDeg"></label>
              <label>Structure ink<input type="color" data-key="ink"></label>
              <label>Line weight<select data-key="weight"><option value="standard">Standard</option><option value="bold">Bold</option></select></label>
            </div>
            <p class="fd-invalid fd-north-error" role="alert" hidden></p>
            <button type="button" data-act="restore-north" hidden>Restore applied north</button>
            <button type="button" data-act="pick-north">Pick north on scene</button>
          </fieldset>
        </div>
        <div class="fd-layer-list" role="group" aria-label="Drawing layers"></div>
      </details>
      <div class="fd-pending" role="status" hidden>Apply or discard the edited section before export. <button type="button" data-act="review">Review section</button></div>
      <p class="fd-blocked" role="status" hidden></p>
      <p class="fd-draft" hidden>Unresolved clearance conflicts. Every export is marked DRAFT.</p>
      <p class="fd-print-guide">Print <strong data-paper></strong> landscape at 100% with zero margins and browser headers and footers off. Check the printed scale bar.</p>
      <p class="fd-issue" role="status"><strong></strong><span class="fd-scope"></span><span class="fd-name"></span><span></span></p>
      <div class="fd-warn fd-export-warning" hidden>
        <span data-reason id="fd-export-reason"></span>
        <button type="button" data-act="auto-fit" aria-describedby="fd-export-reason">Auto fit</button>
      </div>
      <div class="fd-actions fd-export" role="group" aria-label="Drawing exports" aria-describedby="fd-export-reason">
        <button type="button" data-act="svg">Download SVG</button>
        <button type="button" data-act="png">Download PNG</button>
        <button type="button" data-act="print">Print / PDF</button>
      </div>
      <p class="fd-status" aria-live="polite"></p>
    </section>`;
  host.appendChild(root);
  const $=q=>root.querySelector(q);
  const keys=['paper','planScale','sectionScale','northDeg','ink','weight'];
  const review = $('.fd-review-panel');
  const approve = $('.fd-approve');
  const hold = $('.fd-review-hold');
  const restore = $('.fd-restore');
  approve.onclick = onReview;
  review.ontoggle = () => {
    if (!review.open || document.activeElement !== $('.fd-review')) return;
    const control = approve.disabled ? hold : approve;
    control.focus({preventScroll:true});
    control.scrollIntoView({block:'nearest'});
  };
  function reviewAvailability(reason) {
    approve.disabled = Boolean(reason);
    hold.hidden = !reason;
    hold.textContent = reason;
  }
  restore.onclick = () => {
    const visible = Object.fromEntries(Object.keys(layerNames).map(key => [key,true]));
    if (onChange({layers:visible}) !== false) (approve.disabled ? hold : approve).focus();
  };
  const layers=$('.fd-layer-list');
  for(const [key,name] of Object.entries(layerNames)){
    const lab=document.createElement('label'), input=document.createElement('input');
    input.type='checkbox';input.dataset.layer=key;lab.append(input,document.createTextNode(name));layers.appendChild(lab);
  }
  const scales=['auto',0.5,1,2,2.5,5,10,20,25,50,100,200,500,1000];
  for(const key of ['planScale','sectionScale']){
    const select=$( `[data-key="${key}"]`);
    for(const val of scales)select.add(new Option(val==='auto'?'Auto fit':'1 : '+val,String(val)));
  }
  let cfg, sheet, preparing=false, wasPending=false, exportBlock='';
  const inputs=Array.from(root.querySelectorAll('[data-xy]'));
  const draft=$('[data-draft]');
  const preview=$('.fd-sheet'), zoom=$('[data-zoom]');
  const toggleZoom=$('[data-toggle-zoom]');
  let view='sheet';
  function setZoom(){
    const readable=zoom.value==='labels';
    toggleZoom.textContent=readable?'Fit width':'Read labels';
    $('.fd-pan').hidden = zoom.value === '1';
    const width=sheet.frames[view]?sheet.frames[view].w+2:sheet.W;
    preview.style.setProperty('--fd-zoom',readable?'1':zoom.value);
    preview.style.setProperty('--fd-label-width',readable?width*16/printLabelMm+'px':'0px');
  }
  function centreLabels(){
    // The centre of a whole sheet is the gutter. Follow a located dimension
    // first, then the selected frame on the first page of a multi-page set.
    const frame=view==='section'?'section':'plan';
    const marker=preview.querySelector('.fd-locator');
    const target=marker || preview.querySelector('[data-frame="'+frame+'"]');
    const area=preview.getBoundingClientRect();
    const box=target.getBoundingClientRect();
    let left=box.left+(box.width-preview.clientWidth)/2;
    // On a narrow phone the frame centre may cut through both detector names.
    // Pan only as far as necessary to show a complete nearby caption.
    if (!marker) {
      const captions=preview.querySelectorAll('[data-captions="'+frame+'"] text');
      const centreY=box.top+box.height/2;
      let pan=Infinity;
      for (const caption of captions) {
        const bounds=caption.getBoundingClientRect();
        if (bounds.width+16>preview.clientWidth || Math.abs(bounds.top-centreY)>preview.clientHeight/2-bounds.height) continue;
        const shift=Math.max(bounds.right+8-preview.clientWidth-left, Math.min(0,bounds.left-8-left));
        if (Math.abs(shift)<Math.abs(pan)) pan=shift;
      }
      if (Math.abs(pan)<preview.clientWidth/2) left+=pan;
    }
    preview.scrollLeft+=left-area.left-preview.clientLeft;
    preview.scrollTop+=box.top+box.height/2-area.top-preview.clientTop-preview.clientHeight/2;
  }
  function zoomAtCentre(){
    if(zoom.value==='labels'){
      setZoom();
      centreLabels();
      return;
    }
    if(zoom.value==='1'){
      setZoom();
      preview.scrollLeft=preview.scrollTop=0;
      return;
    }
    const x=(preview.scrollLeft+preview.clientWidth/2)/preview.scrollWidth;
    const y=(preview.scrollTop+preview.clientHeight/2)/preview.scrollHeight;
    setZoom();
    preview.scrollLeft=x*preview.scrollWidth-preview.clientWidth/2;
    preview.scrollTop=y*preview.scrollHeight-preview.clientHeight/2;
  }
  zoom.onchange=zoomAtCentre;
  toggleZoom.onclick=()=>{
    zoom.value=zoom.value==='labels'?'1':'labels';
    zoomAtCentre();
  };
  function showView(){
    $('.fd-location').textContent = '';
    const frame=sheet.frames[view];
    if(frame)preview.replaceChildren(previewFrame(sheet,frame));
    else preview.replaceChildren(...sheet.pages);
    setZoom();
  }
  function selectView(next){
    view=next;
    for(const button of root.querySelectorAll('[data-view]'))button.setAttribute('aria-pressed',String(button.dataset.view===view));
    zoom.value=view==='sheet'?'1':'labels';
    showView();
    if(view==='sheet')preview.scrollLeft=preview.scrollTop=0;
    else centreLabels();
  }
  function locateDimension(row) {
    const {x, y, view} = row.anchor;
    selectView(view);
    // Only the cloned, cropped preview receives a marker. The physical sheet
    // and its appendix stay identical across image and print exports.
    const marker = svgNode('g', {class:'fd-locator', 'aria-hidden':'true'}, preview.firstElementChild);
    svgNode('circle', {cx:x, cy:y, r:2.3, fill:'none', stroke:'white', 'stroke-width':1.35}, marker);
    svgNode('circle', {cx:x, cy:y, r:2.3, fill:'none', stroke:colors.upper, 'stroke-width':0.7}, marker);
    const position = row.inSection ? 'Section A–A′' : 'Plan position';
    $('.fd-location').textContent = position + ' · ' + row.code + ' · ' + row.mode + ' ' + fmt(row.length) + ' mm';
    preview.focus({preventScroll:true});
    marker.scrollIntoView({block:'center', inline:'center'});
  }
  $('.fd-preview-views').addEventListener('click',e=>{
    const selected=e.target.closest('[data-view]');
    if(selected && sheet)selectView(selected.dataset.view);
  });
  function report(s){$('.fd-status').textContent=s;}
  const northField = $('[data-key="northDeg"]');
  function northPending() {
    return northField.hasAttribute('data-pending');
  }
  function setNorthPending(pending) {
    northField.toggleAttribute('data-pending',pending);
    const invalid=pending && !northField.validity.valid;
    northField.setAttribute('aria-invalid',String(invalid));
    $('.fd-north-error').hidden=!invalid;
    $('.fd-north-error').textContent=invalid ? 'Enter a numeric north angle. Applied value '+fmt(cfg.northDeg)+'°.' : '';
    $('[data-act="restore-north"]').hidden=!pending;
  }
  function sectionError(index, message = '') {
    const error = $('#section-error');
    error.hidden = !message;
    error.textContent = message;
    for (const field of inputs) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    }
    if (!message) return;
    const field = inputs[index];
    field.setAttribute('aria-invalid','true');
    field.setAttribute('aria-describedby',error.id);
    field.focus({preventScroll:true});
    field.closest('fieldset').scrollIntoView({block:'center'});
  }
  function sectionPending(){
    if(!cfg)return false;
    const applied=cfg.section.flat();
    return inputs.some((field,i)=>field.valueAsNumber!==applied[i]);
  }
  function blocked(){return exportBlock || northPending() || sectionPending() || (sheet.warning && !draft.checked);}
  function refreshActions(){
    const pending=sectionPending();
    $('.fd-pending').hidden=!pending;
    $('[data-act="pick-section"]').disabled=pending;
    $('[data-act="discard"]').disabled=!pending;
    for(const button of root.querySelectorAll('.fd-export button'))button.disabled=Boolean(preparing || blocked());
    if(wasPending!==pending){
      wasPending=pending;
      onPending?.(pending);
    }
  }
  function reset(){
    draft.checked=false;
    review.open = false;
    sectionError();
    if(!cfg)return;
    setNorthPending(false);
    northField.value=String(cfg.northDeg);
    cfg.section.flat().forEach((v,i)=>{inputs[i].value=String(v);});
    report('');
    refreshActions();
  }
  root.addEventListener('input',e=>{
    if(e.target.hasAttribute('data-xy')){
      sectionError();
      refreshActions();
    }
    if(e.target===northField){
      setNorthPending(!northField.validity.valid || northField.valueAsNumber!==cfg.northDeg);
      refreshActions();
      onPending?.();
    }
  });
  root.addEventListener('change',e=>{
    const key=e.target.dataset.key, val=e.target.value;
    if(e.target===draft || e.target.hasAttribute('data-xy')){refreshActions();return;}
    if(e.target.dataset.layer){
      onChange({layers:{...cfg.layers,[e.target.dataset.layer]:e.target.checked}});
    }else if(key){
      if(key==='northDeg'){
        if(!northField.validity.valid) return;
        setNorthPending(false);
      }
      const numeric=key==='northDeg'||(key.endsWith('Scale')&&val!=='auto');
      onChange({[key]:numeric?Number(val):val});report('');
      if (sheet.warning && (key === 'paper' || key.endsWith('Scale'))) {
        $('.fd-scale-warning').scrollIntoView({block:'nearest'});
      }
    }
  });
  root.addEventListener('click',async e=>{
    const action=e.target.closest('[data-act]')?.dataset.act;
    if(!action || !sheet)return;
    const output=sheet, base=output.filename;
    const exporting=['svg','png','print'].includes(action);
    try{
      if(action==='restore-north'){
        northField.value=String(cfg.northDeg);
        setNorthPending(false);
        refreshActions();
        onPending?.();
        northField.focus();
        return;
      }
      if(action==='discard'){
        sectionError();
        cfg.section.flat().forEach((v,i)=>{inputs[i].value=String(v);});
        report('');
        refreshActions();
        inputs[0].focus();
        return;
      }
      if(action==='review'){$('.fd-details').open=true;inputs[0].focus();return;}
      if(action==='auto-fit'){
        const fromExports = e.target.closest('.fd-export-warning');
        const scales = output.clipped.map(view => view + 'Scale');
        if (onChange(Object.fromEntries(scales.map(key => [key,'auto']))) === false) return;
        const target = (fromExports && $('.fd-export button:enabled')) || $(`[data-key="${scales[0]}"]`);
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'center'});
        return;
      }
      if(action==='section'){
        const coordinates = inputs.map(field => field.valueAsNumber);
        const invalid = coordinates.findIndex(v => !Number.isFinite(v) || Math.abs(v) > 1e7);
        if (invalid >= 0) {
          sectionError(invalid,'Enter a coordinate within ±10,000,000 mm.');
          return;
        }
        const [ax,ay,bx,by] = coordinates;
        if (Math.hypot(ax-bx,ay-by) < 1e-6) {
          sectionError(2,'Use two distinct section points. Change A′ x or A′ y.');
          return;
        }
        sectionError();
        if(onChange({section:[[ax,ay],[bx,by]]})!==false)refreshActions();
        return;
      }
      if(action==='pick-section'||action==='pick-north')onPick(action==='pick-section'?'section':'north');
      if(!exporting || preparing || blocked())return;
      preparing=true;
      refreshActions();
      await output.brandReady;
      if(sheet!==output || blocked())return;
      if(action==='svg'){download(new Blob([serialize(output)],{type:'image/svg+xml;charset=utf-8'}),base+'.svg');report('SVG drawing exported.');}
      if(action==='png'){
        report('Preparing PNG…');
        const blob=await pngBlob(output);
        if(sheet!==output || blocked()){report('Drawing changed. Export the updated sheet.');return;}
        download(blob,base+'.png');
        report('PNG drawing exported at 300 pixels per inch of sheet size.');
      }
      if(action==='print')printSheet(output);
    }catch(error){report(error?.message || 'The export could not be completed on this device.');}
    finally{if(exporting){preparing=false;refreshActions();}}
  });
  return {reset,sectionPending,northPending,reviewAvailability,render(plan,conflictMessages=[],blockedReason=''){
    const pending=sectionPending();
    cfg=defaults(plan);sheet=drawSheet(plan,cfg,conflictMessages);
    exportBlock=blockedReason;
    $('.fd-blocked').textContent=exportBlock;
    $('.fd-blocked').hidden=!exportBlock;
    draft.checked=false;
    report('');
    for(const key of keys){
      if(key==='northDeg' && northPending())continue;
      const el=$(`[data-key="${key}"]`), value=String(cfg[key]);
      if(key.endsWith('Scale') && !Array.from(el.options).some(opt=>opt.value===value))el.add(new Option('1 : '+value,value));
      el.value=value;
    }
    if(!pending)cfg.section.flat().forEach((v,i)=>{inputs[i].value=String(v);});
    root.querySelectorAll('[data-layer]').forEach(el=>{el.checked=cfg.layers[el.dataset.layer];});
    for (const warning of root.querySelectorAll('.fd-warn')) {
      warning.hidden = !sheet.warning;
      warning.querySelector('[data-reason]').textContent = sheet.warning;
    }
    for (const view of ['plan','section']) {
      const scale = $(`[data-key="${view}Scale"]`);
      if (sheet.clipped.includes(view)) scale.setAttribute('aria-describedby','fd-scale-reason');
      else scale.removeAttribute('aria-describedby');
    }
    $('.fd-draft').hidden=!conflictMessages.length && !sheet.contentWarning;
    $('.fd-draft').textContent=(sheet.contentWarning || 'Unresolved clearance conflicts.')+' Every export is marked DRAFT.';
    $('[data-paper]').textContent=cfg.paper;
    const issue = $('.fd-issue');
    issue.dataset.state = sheet.draft ? 'draft' : 'reviewed';
    review.hidden = !onReview;
    $('.fd-review').textContent = sheet.draft ? 'Review survey' : 'Reviewed survey · R' + sheet.issue.revision;
    $('.fd-summary').textContent = reviewSummary(plan,sheet);
    approve.textContent = sheet.scope.action;
    const hidden = hiddenContent(plan);
    restore.hidden = !hidden.groups.length;
    $('.fd-omitted').hidden = !hidden.objects.length;
    $('.fd-omitted').textContent = 'Omitted · ' + hidden.objects.join(', ');
    issue.querySelector('strong').textContent = sheet.status + ' · R' + sheet.issue.revision;
    issue.querySelector('.fd-scope').textContent = sheet.scope.label;
    issue.querySelector('.fd-name').textContent = plan.name;
    issue.lastElementChild.textContent = 'Key ' + (sheet.issue.revisionId || sheet.issue.id);
    showView();
    $('.fd-dimensions').hidden=!sheet.measurements.length;
    $('[data-count]').textContent=sheet.measurements.length;
    dimensionList($('.fd-dimension-list'),sheet.measurements,locateDimension,cfg.layers.dimensions);
    refreshActions();
  }};
}
