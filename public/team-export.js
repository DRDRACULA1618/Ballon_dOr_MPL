import {formations} from './lineups.js';

async function portrait(url) {
  if (!url) return null;
  const img = new Image();
  return new Promise(resolve => {
    const finish = value => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(()=>finish(null),6000);
    img.onload=()=>finish(img); img.onerror=()=>finish(null); img.src=url;
  });
}
async function poster(team) {
  const canvas=document.createElement('canvas'); canvas.width=1080;canvas.height=1350;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#102332';ctx.fillRect(0,0,1080,1350);
  ctx.fillStyle='#ffe19e';ctx.font='bold 29px system-ui';ctx.fillText('LE CLUB MPL 11   /   2026',52,65);
  ctx.fillStyle='white';ctx.font='bold 60px system-ui';ctx.fillText('Mon équipe type',48,142);
  ctx.font='bold 34px system-ui';ctx.textAlign='right';ctx.fillText(team.formation,1028,142);
  for(let i=0;i<8;i++){ctx.fillStyle=i%2?'#205942':'#194d3b';ctx.fillRect(32,190+i*140,1016,140);}
  ctx.strokeStyle='#84a999';ctx.lineWidth=3;ctx.strokeRect(32,190,1016,1120);
  ctx.beginPath();ctx.moveTo(32,750);ctx.lineTo(1048,750);ctx.stroke();
  ctx.beginPath();ctx.arc(540,750,95,0,Math.PI*2);ctx.stroke();
  ctx.strokeRect(350,190,380,80);ctx.strokeRect(350,1230,380,80);
  const photos=await Promise.all(team.players.map(p=>portrait(p?.photoUrl)));
  let index=0;ctx.textAlign='center';
  formations[team.formation].forEach((line,row)=>line.forEach((position,col)=>{
    const x=32+1016*(col+.5)/line.length,y=1145-row*276,p=team.players[index],img=photos[index++];
    ctx.fillStyle='#132e32';ctx.fillRect(x-115,y-78,230,190);
    ctx.save();ctx.beginPath();ctx.arc(x,y-10,57,0,Math.PI*2);ctx.clip();ctx.fillStyle='#4e7269';ctx.fillRect(x-57,y-67,114,114);
    if(img){const size=Math.min(img.width,img.height);ctx.drawImage(img,(img.width-size)/2,(img.height-size)/2,size,size,x-57,y-67,114,114);}
    else {ctx.fillStyle='white';ctx.font='bold 48px system-ui';ctx.fillText(p?.name.charAt(0) || '—',x,y+6);}
    ctx.restore();ctx.fillStyle='white';ctx.font='bold 26px system-ui';ctx.fillText(p?.name || 'Non choisi',x,y+80,218);
    ctx.fillStyle='#ffe19e';ctx.font='bold 20px system-ui';ctx.fillText(position,x,y+105);
  }));
  return canvas;
}
function encode(canvas,type){return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error()),type,.94));}
// One-page PDF with an embedded JPEG and byte-accurate cross-reference offsets.
export function pdfFromJpeg(bytes) {
  const chunks=[],offsets=[0],encoder=new TextEncoder();let length=0;
  const add=data=>{const chunk=typeof data==='string'?encoder.encode(data):data;chunks.push(chunk);length+=chunk.length;};
  const obj=(n,body)=>{offsets[n]=length;add(n+' 0 obj\n');add(body);add('\nendobj\n');};
  add('%PDF-1.4\n');obj(1,'<< /Type /Catalog /Pages 2 0 R >>');obj(2,'<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 675] /Resources << /XObject << /P 4 0 R >> >> /Contents 5 0 R >>');
  offsets[4]=length;add('4 0 obj\n<< /Type /XObject /Subtype /Image /Width 1080 /Height 1350 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+bytes.length+' >>\nstream\n');
  add(bytes);add('\nendstream\nendobj\n');
  const draw='q 540 0 0 675 0 0 cm /P Do Q';obj(5,'<< /Length '+draw.length+' >>\nstream\n'+draw+'\nendstream');
  const start=length;add('xref\n0 6\n0000000000 65535 f \n');for(const offset of offsets.slice(1))add(String(offset).padStart(10,'0')+' 00000 n \n');
  add('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF');return new Blob(chunks,{type:'application/pdf'});
}
export function exportButtons(container,getTeam){
  const status=document.createElement('p');status.setAttribute('role','status');
  for(const format of ['PNG','PDF']){
    const btn=document.createElement('button');btn.type='button';btn.textContent='Télécharger le '+format;
    btn.onclick=async()=>{
      const team=getTeam();if(!team){status.textContent='Choisis les dix joueurs de champ pour télécharger ton équipe. Le gardien est facultatif.';return;}
      btn.disabled=true;status.textContent='Préparation du '+format+'…';
      try{
        const canvas=await poster(team);
        const blob=format==='PNG'?await encode(canvas,'image/png'):pdfFromJpeg(new Uint8Array(await (await encode(canvas,'image/jpeg')).arrayBuffer()));
        const link=document.createElement('a');link.download='Mon-equipe-MPL-'+team.formation+'.'+format.toLowerCase();link.href=URL.createObjectURL(blob);
        document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),60000);status.textContent='Ton fichier est prêt.';
      }catch{status.textContent='Le téléchargement a échoué. Réessaie.';}finally{btn.disabled=false;}
    };
    container.append(btn);
  }
  container.append(status);
}
