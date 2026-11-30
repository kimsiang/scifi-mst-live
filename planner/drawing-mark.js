// Embed the paths from the site's own master so saved sheets have no external assets.
const svgNS = 'http://www.w3.org/2000/svg';
let master;

async function loadMark() {
  const response = await fetch(new URL('../assets/brand/mtl-mark.svg',import.meta.url));
  if (!response.ok) return null;
  const source = new DOMParser().parseFromString(await response.text(),'image/svg+xml').documentElement;
  if (source.localName !== 'svg') return null;
  const box = source.getAttribute('viewBox').trim().split(/[\s,]+/).map(Number);
  const paths = Array.from(source.querySelectorAll('g[fill] > path[d]'), path => ({
    d:path.getAttribute('d'),fill:path.parentElement.getAttribute('fill')
  }));
  if (box.length !== 4 || !box.every(Number.isFinite) || box[3] <= 0 || !paths.length) return null;
  return {box,paths};
}

export async function appendDrawingMark(parent,x,y,height) {
  if (!master) master = loadMark().catch(() => null);
  const source = await master;
  // The adjacent institutional name also identifies a sheet if the asset is unavailable.
  if (!source) return;
  const [left,top,,nativeHeight] = source.box;
  const group = document.createElementNS(svgNS,'g');
  group.setAttribute('data-lab-mark','');
  group.setAttribute('aria-hidden','true');
  group.setAttribute('transform',`translate(${x} ${y}) scale(${height/nativeHeight}) translate(${-left} ${-top})`);
  for (const {d,fill} of source.paths) {
    const path = document.createElementNS(svgNS,'path');
    path.setAttribute('d',d);
    path.setAttribute('fill',fill);
    group.appendChild(path);
  }
  parent.appendChild(group);
}
