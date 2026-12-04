import { currentNominations } from './ballon-dor.js';
import { pdfFromJpeg } from './team-export.js';

const fairPlay = ['Adams','Louis Roland','Kader','Bley Alexandre','Ange le Corps du Désir','Junior Rasta','Junior Sallh'];
const aliasKey = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('fr').replace(/[^\p{L}\p{N}]+/gu,' ').trim();

export function announcementCards(categories, gallery = []) {
  const photos = new Map();
  for (const photo of gallery) {
    if (photo.assignedAlias) photos.set(aliasKey(photo.assignedAlias), '/api/nominee-photo?portrait='+encodeURIComponent(photo.id));
  }
  for (const category of categories) for (const nominee of category.nominees) {
    if (nominee.photoUrl) photos.set(aliasKey(nominee.name), nominee.photoUrl);
  }
  return [...currentNominations(categories), {
    id:'fair-play', title:'Fair Play',
    nominees:fairPlay.map(name => ({name, photoUrl:photos.get(aliasKey(name)) || null}))
  }];
}

function imageFrom(url) {
  if (!url) return Promise.resolve(null);
  return new Promise(resolve => {
    const image = new Image();
    const finish = value => {clearTimeout(timer); resolve(value);};
    const timer = setTimeout(()=>finish(null),8000);
    image.onload=()=>finish(image); image.onerror=()=>finish(null); image.src=url;
  });
}

function cover(ctx,img,x,y,w,h) {
  const ratio=Math.max(w/img.width,h/img.height);
  const sw=w/ratio, sh=h/ratio;
  ctx.drawImage(img,(img.width-sw)/2,(img.height-sh)/2,sw,sh,x,y,w,h);
}
function textFit(ctx,text,x,y,width,size,family,color) {
  ctx.font=size+'px '+family;
  const target=Math.min(size,size*width/Math.max(1,ctx.measureText(text).width));
  ctx.font=target+'px '+family;
  ctx.fillStyle=color;
  ctx.fillText(text,x,y);
}

export function paintCard(ctx,category,stadium,portraits) {
  const W=1080,H=1350, margin=64, gold='#f7cd82', ivory='#fff7e9';
  const serif='Georgia, "DejaVu Serif", serif', sans='Arial, "DejaVu Sans", sans-serif';
  ctx.fillStyle='#101e30';ctx.fillRect(0,0,W,H);
  if(stadium)cover(ctx,stadium,0,0,W,456);
  const shade=ctx.createLinearGradient(0,0,0,456);
  shade.addColorStop(0,'rgba(9,19,32,.66)');shade.addColorStop(.5,'rgba(9,19,32,.40)');shade.addColorStop(1,'#101e30');
  ctx.fillStyle=shade;ctx.fillRect(0,0,W,456);
  ctx.fillStyle=gold;ctx.fillRect(margin,59,6,31);
  ctx.font='bold 29px '+sans;ctx.fillText('LE CLUB MPL 11',84,84);
  ctx.textAlign='right';ctx.font='24px '+sans;ctx.fillStyle=ivory;ctx.fillText('ÉDITION 2026',W-margin,83);ctx.textAlign='left';
  ctx.fillStyle=gold;ctx.font='bold 26px '+sans;ctx.fillText('BALLON D’OR MPL',margin,206);
  textFit(ctx,category.title,margin,320,W-2*margin,92,serif,ivory);
  ctx.fillStyle=gold;ctx.font='bold 29px '+sans;ctx.fillText('LES NOMINÉS',margin,421);
  ctx.fillStyle='#9b855f';ctx.fillRect(288,412,W-margin-288,2);
  const names=category.nominees, columns=names.length>8?2:1, rows=Math.ceil(names.length/columns);
  const colGap=45, colW=(W-margin*2-(columns-1)*colGap)/columns;
  const top=464,rowH=Math.min(145,754/Math.max(1,rows));
  const start=top+(754-rowH*rows)/2;
  names.forEach((nominee,i)=>{
    const r=Math.floor(i/columns),c=i%columns;
    const x=margin+c*(colW+colGap),y=start+r*rowH,cy=y+rowH/2,photo=portraits[i];
    ctx.fillStyle='#38485a';ctx.fillRect(x,y+rowH-1,colW,1);
    let left=x+38;
    if(photo){
      const diameter=Math.min(90,rowH-12);
      ctx.save();ctx.beginPath();ctx.arc(x+diameter/2,cy,diameter/2,0,2*Math.PI);ctx.clip();
      cover(ctx,photo,x,cy-diameter/2,diameter,diameter);ctx.restore();left=x+diameter+20;
    }else{
      ctx.save();ctx.translate(x+10,cy);ctx.rotate(Math.PI/4);ctx.fillStyle=gold;ctx.fillRect(-5,-5,10,10);ctx.restore();
    }
    ctx.textBaseline='middle';textFit(ctx,nominee.name,left,cy,colW-(left-x)-5,columns===1?49:37,sans,ivory);ctx.textBaseline='alphabetic';
  });
  ctx.fillStyle=gold;ctx.fillRect(margin,1267,W-2*margin,2);
  ctx.font='bold 23px '+sans;ctx.fillText('MPL  /  2026',margin,1311);
  ctx.textAlign='right';ctx.font='23px '+sans;ctx.fillText(names.length+' NOMINÉS',W-margin,1311);ctx.textAlign='left';
}

export async function categoryFile(category,format) {
  const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1350;
  const [stadium,...portraits]=await Promise.all([imageFrom('./assets/stadium-hero.jpg'),...category.nominees.map(n=>imageFrom(n.photoUrl))]);
  paintCard(canvas.getContext('2d'),category,stadium,portraits);
  const type=format==='pdf'?'image/jpeg':'image/png';
  const bitmap=await new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Export impossible.')),type,.96));
  return format==='pdf'?pdfFromJpeg(new Uint8Array(await bitmap.arrayBuffer())):bitmap;
}
