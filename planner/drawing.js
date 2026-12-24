import { appendDrawingMark } from './drawing-mark.js';
import { clearanceEnvelope } from './clearance.js';

const namespace = 'http://www.w3.org/2000/svg';
const colors = {
  paper: '#ffffff', ink: '#162c44', muted: '#455c72', line: '#b6c6ce', grid: '#e6edf0',
  upper: '#285e9c', lower: '#126a64', roi: '#976020', exclusion: '#a53b52', cut: '#a2365e'
};
const layerNames = {parts: 'Structure', panels: 'Detectors', zones: 'Zones', dimensions: 'Dimensions', labels: 'Labels'};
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
function label(parent,x,y,text,size=3,extra={}) {
  return svgNode('text',{x:number(x),y:number(y),'font-size':Math.max(3.2,size),fill:colors.ink,...extra},parent,text);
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
function dimension(g,a,b,text,offset=0){
  const dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);
  if(len<1.5)return;
  const perp=[-dy/len,dx/len], move=(p,d)=>p.map((v,i)=>v+perp[i]*d);
  const l=move(a,offset),r=move(b,offset), style={stroke:colors.muted,'stroke-width':0.25};
  if(offset){rule(g,a,move(l,Math.sign(offset)),style);rule(g,b,move(r,Math.sign(offset)),style);}
  rule(g,l,r,style);
  for(const p of [l,r]) rule(g,move(p,-1.15),move(p,1.15),style);
  let angle=Math.atan2(dy,dx)*180/Math.PI;
  if(angle>90)angle-=180;
  if(angle< -90)angle+=180;
  const mid=plus(l,r).map(v=>v/2), at=move(mid,offset>0?3.15:-1.7);
  label(g,at[0],at[1],shortText(text,40),2.65,{'text-anchor':'middle',transform:`rotate(${number(angle)} ${number(at[0])} ${number(at[1])})`,'paint-order':'stroke',stroke:'white','stroke-width':1.1,'stroke-linejoin':'round',fill:colors.muted});
}
function note(g,occupied,anchor,labelText,view,index){
  const text=shortText(labelText,25),w=text.length*1.7+2,h=4.4,box=view.box;
  const [x,y]=anchor, rightFirst=index%2===0;
  for(const dy of [-3,4,-10,11,-17,18,-24,25]){
    for(const right of [rightFirst,!rightFirst]){
      const xx=right?x+5:x-w-5;
      if(xx<box.x+2 || xx+w>box.x+box.w-2)continue;
      const px=xx;
      const py=Math.max(box.y+5,Math.min(y+dy,box.y+box.h-2));
      if(occupied.some(r=>px<r.x+r.w && px+w>r.x && py-h<r.y+r.h && py>r.y))continue;
      occupied.push({x:px,y:py-h,w,h});
      const join=right?px:px+w;
      rule(g,[x,y],[join,py-1.25],{stroke:colors.muted,'stroke-width':0.22});
      label(g,join,py,text,3.2,{'text-anchor':right?'start':'end','paint-order':'stroke',stroke:'white','stroke-width':1.35,'stroke-linejoin':'round',fill:colors.ink});
      return;
    }
  }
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
function dimensionRows(plan,cfg,cut){
  if(!cfg.layers.dimensions)return [];
  return plan.measurements.map((measurement,index)=>{
    const {name,axis,a}=measurement, b=measurement.b.slice();
    const component='xyz'.indexOf(axis);
    if(component>=0)for(let i=0;i<3;i++)if(i!==component)b[i]=a[i];
    const code='D'+String(index+1).padStart(2,'0');
    const length=dist(a,b), xy=dist(a.slice(0,2),b.slice(0,2));
    const inSection=Math.abs(cut.side(a))<1e-4 && Math.abs(cut.side(b))<1e-4;
    return {a,b,code,name,mode:axis==='free'?'3D':axis.toUpperCase(),length,xy,inSection};
  });
}
function dimensionSchedule(svg,rows,x,y,width,spacing){
  const right=x+width;
  function entry(values,baseline,header=false){
    const [code,name,mode,length,projection,section]=values;
    const style=header?{fill:'#fff','font-weight':700}:{};
    const end={...style,'text-anchor':'end'};
    label(svg,x+1.5,baseline,code,3.2,style);
    const title=label(svg,x+13,baseline,shortText(name,Math.floor((width-95)/2.3)),3.2,style);
    if(!header)svgNode('title',{},title,name);
    label(svg,right-72,baseline,mode,3.2,end);
    label(svg,right-43,baseline,length,3.2,end);
    label(svg,right-17,baseline,projection,3.2,end);
    label(svg,right-1.5,baseline,section,3.2,end);
  }
  svgNode('rect',{x,y,width,height:spacing,fill:colors.ink},svg);
  entry(['Ref','Dimension','Axis','Length (mm)','Plan XY (mm)','A–A′'],y+spacing/2+1.1,true);
  rows.forEach((row,i)=>{
    const top=y+spacing*(i+1);
    if(i%2===0)svgNode('rect',{x,y:top,width,height:spacing,fill:colors.grid},svg);
    entry([row.code,row.name,row.mode,fmt(row.length),fmt(row.xy),row.inSection?'On':'Off'],top+spacing/2+1.1);
  });
}

function drawingFilename(name,issue,status){
  const safe=value=>value.replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').trim();
  const suffix=`-set-out-${issue.id}-R${issue.revision}-${issue.date}-${safe(issue.datum)}-${status}`;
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

export function drawSheet(plan,cfg=defaults(plan),conflicts=[]){
  const W=cfg.paper==='A3'?420:297, H=cfg.paper==='A3'?297:210, m=8, gap=5;
  const cut=cutFrame(cfg.section);
  const measurements=dimensionRows(plan,cfg,cut);
  const appendix=measurements.length>4;
  const scheduleHeight=appendix || !measurements.length ? 0 : 6*(measurements.length+1)+2;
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
  const clipped=views.map((v,i)=>v.clipped?(i?'section':'plan'):null).filter(Boolean);
  const warning=clipped.length?'Selected scale exceeds the '+clipped.join(' and ')+' frame. Choose Auto or a larger denominator.':'';
  const issue=plan.issue ?? {id:'Unassigned',revision:'—',date:'Undated',datum:'Unspecified',state:'draft'};
  const reasons=[];
  if(clipped.length)reasons.push('Clipped '+clipped.join(' and '));
  if(conflicts.length)reasons.push(conflicts.length+' unresolved · '+shortText(conflicts[0],62));
  const draft=issue.state!=='reviewed' || reasons.length>0;
  const status=draft?'DRAFT':'REVIEWED';
  const filename=drawingFilename(plan.name,issue,status);
  const issueText=[plan.name,'ID '+issue.id,'Rev '+issue.revision,issue.date,'Datum '+issue.datum,status].join(' · ');
  const marks=[];
  function newPage(title,page){
    const description=title+' · '+issueText;
    const svg=svgNode('svg',{width:W+'mm',height:H+'mm',viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':description,'font-family':'Arial, Helvetica, sans-serif'});
    svgNode('title',{},svg,description);
    svgNode('rect',{width:W,height:H,fill:colors.paper},svg);
    marks.push(appendDrawingMark(svg,m,6.5,15));
    label(svg,m+16,11,'Muon Technology Laboratory',3.8,{'font-weight':700,fill:colors.upper});
    label(svg,m+16,20.5,title,6.5,{'font-weight':700});
    label(svg,W/2,17,status,5.8,{fill:draft?colors.cut:colors.lower,'font-weight':700,'text-anchor':'middle'});
    const folio=appendix?' · Sheet '+page+' of 2':'';
    label(svg,W-m,11,'SciFi Muography'+folio,3.4,{'text-anchor':'end',fill:colors.muted});
    label(svg,W-m,19,shortText(plan.name,cfg.paper==='A4'?32:40),cfg.paper==='A4'?3.3:4.2,{'text-anchor':'end'});
    label(svg,m,27,'ID '+issue.id,3.2,{'font-weight':700});
    label(svg,m+46,27,'Rev '+issue.revision,3.2,{'font-weight':700});
    label(svg,m+86,27,issue.date);
    label(svg,m+109,27,'Datum '+issue.datum);
    rule(svg,[m,30],[W-m,30],{stroke:colors.ink,'stroke-width':0.5});
    if(reasons.length)label(svg,m,H-5,reasons.join('  /  '),3.2,{fill:colors.cut,'font-weight':700});
    if(conflicts.length)svgNode('desc',{},svg,conflicts.join('\n'));
    return svg;
  }
  const svg=newPage('Field set-out drawing',1);
  const defs=svgNode('defs',{},svg);
  views.forEach((view,i)=>{
    const {box}=view, {x,y,w,h}=box;
    label(svg,x,y-2.2,i?'Section A–A′':'Plan view',3.5,{'font-weight':700});
    label(svg,x+w,y-2.2,'1 : '+fmt(view.scale),3,{'text-anchor':'end',fill:colors.muted});
    svgNode('rect',{x,y,width:w,height:h,fill:'#fafcfd',stroke:colors.line,'stroke-width':0.3},svg);
    const clipId='drawing-clip-'+i,mask=svgNode('clipPath',{id:clipId},defs);
    svgNode('rect',{x:x+0.2,y:y+0.2,width:w-0.4,height:h-0.4},mask);
    const group=svgNode('g',{'clip-path':`url(#${clipId})`},svg);
    const pending=[];
    records.forEach((r,j)=>{
      const {o,type}=r, s=section[j];
      let pos;
      if(i===0){
        projectTop(group,r,view,cfg);
        const side=j%2===0?1:-1;
        const edge=footprint(o).reduce((best,p)=>p[0]*side>best[0]*side?p:best);
        pos=view.map([edge[0],o.y]);
      }else{
        if(!s.points.length&&!s.segments.length)return;
        const p=paint(o,type,cfg.ink);
        if(s.points.length)drawBox(group,s.points.map(view.map),p.fill,p.stroke,cfg.pen,p.dash||undefined);
        else svgNode('path',{d:s.segments.map(seg=>path(seg.map(view.map))).join(''),fill:'none',stroke:p.stroke,'stroke-width':cfg.pen},group);
        const b=bounds(s.points.length?s.points:s.segments.flat());
        pos=view.map([j%2===0?b.hi[0]:b.lo[0],(b.lo[1]+b.hi[1])/2]);
      }
      if(cfg.layers.labels && type!=='clearance')pending.push({pos,name:o.name || o.id});
    });
    if(i===0){
      const endpoints=clippedLine(cut,view);
      if(endpoints){
        rule(group,...endpoints,{stroke:colors.cut,'stroke-width':0.35,'stroke-dasharray':'4 1 0.6 1'});
        endpoints.forEach((p,j)=>{
          svgNode('circle',{cx:number(p[0]),cy:number(p[1]),r:2.8,fill:'white',stroke:colors.cut,'stroke-width':0.3},group);
          label(group,p[0],p[1]+1,j?'A′':'A',2.9,{'text-anchor':'middle',fill:colors.cut,'font-weight':'700'});
        });
      }
      if(cfg.layers.dimensions && topHull){
        const b=topHull;
        dimension(group,view.map([b.lo[0],b.lo[1]]),view.map([b.hi[0],b.lo[1]]),fmt(b.hi[0]-b.lo[0])+' mm',6);
      }
      for(const m of measurements) dimension(group,view.map(m.a),view.map(m.b),m.code+' · XY '+fmt(m.xy)+' mm',1.65);
    }else{
      const visible=records.map((r,j)=>r.type==='panels'&&section[j].points.length?r.o:null).filter(Boolean);
      if(cfg.layers.dimensions && visible.length>1){
        const z=visible.map(o=>o.z), hull=bounds(secPts),lo=Math.min(...z),hi=Math.max(...z);
        if(hull)dimension(group,view.map([hull.hi[0],lo]),view.map([hull.hi[0],hi]),fmt(hi-lo)+' mm centres',5.5);
      }
      for(const m of inPlane) dimension(group,view.map([cut.station(m.a),m.a[2]]),view.map([cut.station(m.b),m.b[2]]),m.code+' · '+m.mode+' '+fmt(m.length)+' mm',1.65);
      if(!section.some(s=>s.points.length||s.segments.length))label(group,x+w/2,y+h/2,'No visible geometry intersects this section',3.2,{'text-anchor':'middle',fill:colors.muted});
    }
    const occupied=[];
    pending.forEach(({pos,name},j)=>note(group,occupied,pos,name,view,j));
    scaleBar(group,view);
    if(i===0)north(group,box,cfg.northDeg);
  });
  const y=footer;
  if(scheduleHeight)dimensionSchedule(svg,measurements,m,y-scheduleHeight+1,W-2*m,6);
  rule(svg,[m,y+1],[W-m,y+1],{stroke:colors.ink,'stroke-width':0.45});
  const symbolSet=[['Upper',colors.upper],['Lower',colors.lower],['ROI',colors.roi],['Exclusion',colors.exclusion]];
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
  label(svg,W-m,y+7.3,appendix?'Dimensions in mm · Schedule on sheet 2':'Dimensions in mm',3,{'text-anchor':'end',fill:colors.muted});
  rule(svg,[m,y+10.5],[W-m,y+10.5]);
  label(svg,m,y+16.5,'Section endpoints  ·  (x, y) mm',3,{'font-weight':'700'});
  label(svg,m,y+22.1,cfg.section.map((p,i)=>(i?'A′':'A')+' ('+p.map(fmt).join(', ')+')').join('    /    '),2.9);
  label(svg,W-m,y+16.5,'North '+fmt(((cfg.northDeg%360)+360)%360)+'° from +Y toward +X',2.9,{'text-anchor':'end'});
  label(svg,W-m,y+22.1,cfg.paper+' landscape  ·  Print at 100%',2.9,{'text-anchor':'end'});
  const pages=[svg];
  if(appendix){
    const list=newPage('Dimension schedule',2);
    const split=measurements.length>32;
    const spacing=Math.min(7,(H-46)/(Math.min(32,measurements.length)+1));
    dimensionSchedule(list,measurements.slice(0,32),m,33,split?boxW:W-2*m,spacing);
    if(split)dimensionSchedule(list,measurements.slice(32),m+boxW+gap,33,boxW,spacing);
    pages.push(list);
  }
  return {svg,pages,warning,clipped,draft,filename,issueText,measurements,W,H,brandReady:Promise.all(marks)};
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
    const canvas=document.createElement('canvas'), pixelsPerMm=300/25.4;
    canvas.width=Math.round(sheet.W*pixelsPerMm);canvas.height=Math.round(sheet.H*pixelsPerMm*sheet.pages.length);
    const context=canvas.getContext('2d');
    if(!context)throw new Error('Insufficient memory for the PNG. Download SVG or print to PDF.');
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG encoding failed. Download SVG or print to PDF.')),'image/png'));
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

export function createDrawing(host,{onChange,onPick,onPending}){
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
        <span role="status"></span>
        <button type="button" data-act="auto-fit">Auto fit</button>
        <label><input type="checkbox" data-draft> Allow clipped export marked DRAFT</label>
      </div>
      <div class="fd-preview-controls"><h2>Drawing preview</h2><label>Zoom<select data-zoom><option value="1">Fit width</option><option value="1.5">150%</option><option value="2">200%</option><option value="3">300%</option></select></label></div>
      <div class="fd-sheet" tabindex="0" aria-label="Drawing preview"></div>
    </section>
    <section class="fd-setup" aria-labelledby="fd-setup-title">
      <h2 id="fd-setup-title">Sheet settings</h2>
      <div class="fd-fields">
        <label>Sheet<select data-key="paper"><option>A3</option><option>A4</option></select></label>
        <label>Plan scale<select data-key="planScale"></select></label>
        <label>Section scale<select data-key="sectionScale"></select></label>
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
            <div class="fd-actions"><button type="button" data-act="section">Apply section</button><button type="button" data-act="discard">Discard edits</button><button type="button" data-act="pick-section">Pick on scene</button></div>
          </fieldset>
          <fieldset><legend>Orientation and linework</legend>
            <div class="fd-fields">
              <label>North clockwise from +Y (°)<input type="number" step="any" data-key="northDeg"></label>
              <label>Structure ink<input type="color" data-key="ink"></label>
              <label>Line weight<select data-key="weight"><option value="standard">Standard</option><option value="bold">Bold</option></select></label>
            </div>
            <button type="button" data-act="pick-north">Pick north on scene</button>
          </fieldset>
        </div>
        <div class="fd-layer-list" aria-label="Drawing layers"></div>
      </details>
      <div class="fd-pending" role="status" hidden>Apply or discard the edited section before export. <button type="button" data-act="review">Review section</button></div>
      <p class="fd-blocked" role="status" hidden></p>
      <p class="fd-draft" hidden>Unresolved clearance conflicts. Every export is marked DRAFT.</p>
      <p class="fd-print-guide">Print <strong data-paper></strong> landscape at 100% with zero margins and browser headers and footers off. Check the printed scale bar.</p>
      <div class="fd-actions fd-export" aria-label="Drawing exports">
        <button type="button" data-act="svg">Download SVG</button>
        <button type="button" data-act="png">Download PNG</button>
        <button type="button" data-act="print">Print / PDF</button>
      </div>
      <p class="fd-status" aria-live="polite"></p>
    </section>`;
  host.appendChild(root);
  const $=q=>root.querySelector(q);
  const keys=['paper','planScale','sectionScale','northDeg','ink','weight'];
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
  function report(s){$('.fd-status').textContent=s;}
  function sectionPending(){
    if(!cfg)return false;
    const applied=cfg.section.flat();
    return inputs.some((field,i)=>field.valueAsNumber!==applied[i]);
  }
  function blocked(){return exportBlock || sectionPending() || (sheet.warning && !draft.checked);}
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
    if(!cfg)return;
    cfg.section.flat().forEach((v,i)=>{inputs[i].value=String(v);});
    report('');
    refreshActions();
  }
  root.addEventListener('input',e=>{
    if(e.target.hasAttribute('data-xy'))refreshActions();
  });
  root.addEventListener('change',e=>{
    const key=e.target.dataset.key, val=e.target.value;
    if(e.target===draft || e.target.hasAttribute('data-xy')){refreshActions();return;}
    if(e.target.hasAttribute('data-zoom')){root.style.setProperty('--fd-zoom',val);return;}
    if(e.target.dataset.layer){
      onChange({layers:{...cfg.layers,[e.target.dataset.layer]:e.target.checked}});
    }else if(key){
      if(key==='northDeg' && (!val.trim()||!Number.isFinite(Number(val)))){report('Enter a numeric north angle.');return;}
      const numeric=key==='northDeg'||(key.endsWith('Scale')&&val!=='auto');
      onChange({[key]:numeric?Number(val):val});report('');
    }
  });
  root.addEventListener('click',async e=>{
    const action=e.target.closest('[data-act]')?.dataset.act;
    if(!action || !sheet)return;
    const output=sheet, base=output.filename;
    const exporting=['svg','png','print'].includes(action);
    try{
      if(action==='discard'){reset();inputs[0].focus();return;}
      if(action==='review'){$('.fd-details').open=true;inputs[0].focus();return;}
      if(action==='auto-fit'){
        onChange(Object.fromEntries(output.clipped.map(view=>[view+'Scale','auto'])));
        return;
      }
      if(action==='section'){
        if(inputs.some(i=>!i.value.trim() || !Number.isFinite(Number(i.value)) || Math.abs(Number(i.value))>1e7)){
          report('Enter four finite section coordinates within ±10,000,000 mm.');return;
        }
        const [ax,ay,bx,by]=inputs.map(i=>Number(i.value));
        if(Math.hypot(ax-bx,ay-by)<1e-6){report('Use two distinct section points.');return;}
        if(onChange({section:[[ax,ay],[bx,by]]})!==false)reset();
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
  return {reset,sectionPending,render(plan,conflictMessages=[],blockedReason=''){
    const pending=sectionPending();
    cfg=defaults(plan);sheet=drawSheet(plan,cfg,conflictMessages);
    exportBlock=blockedReason;
    $('.fd-blocked').textContent=exportBlock;
    $('.fd-blocked').hidden=!exportBlock;
    draft.checked=false;
    report('');
    for(const key of keys){
      const el=$(`[data-key="${key}"]`), value=String(cfg[key]);
      if(key.endsWith('Scale') && !Array.from(el.options).some(opt=>opt.value===value))el.add(new Option('1 : '+value,value));
      el.value=value;
    }
    if(!pending)cfg.section.flat().forEach((v,i)=>{inputs[i].value=String(v);});
    root.querySelectorAll('[data-layer]').forEach(el=>{el.checked=cfg.layers[el.dataset.layer];});
    $('.fd-warn').hidden=!sheet.warning;
    $('.fd-warn span').textContent=sheet.warning;
    $('.fd-draft').hidden=!conflictMessages.length;
    $('[data-paper]').textContent=cfg.paper;
    $('.fd-sheet').replaceChildren(...sheet.pages);
    refreshActions();
  }};
}
