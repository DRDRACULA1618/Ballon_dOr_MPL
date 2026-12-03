import {formations,roles,labels,validLineup} from './lineups.js';
import {exportButtons} from './team-export.js';
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n;};
function avatar(p){
  if(p?.photoUrl){const img=node('img','team-avatar');img.alt='';img.src=p.photoUrl;return img;}
  return node('span','team-avatar',p?.name?.charAt(0)||'+');
}
export function drawField(field,shape,makeCard){
  field.replaceChildren();let i=0;
  formations[shape].forEach((line,role)=>{
    const row=node('div','team-line');field.append(row);
    line.forEach((pos,col)=>row.append(makeCard(pos,i++,role,col)));
  });
}
export function publicField(field,data){
  drawField(field,data.formation,(pos,i,role,col)=>{
    const player=data.lines[role][col],card=node('div','team-card');
    card.append(node('small','',roles[role]),avatar(player),node('b','',player?.name||'À pourvoir'),node('small','',player?player.votes+' voix':'—'));return card;
  });
}
export function editor(root,players,key){
  let shape='4-3-3',ids=Array(11).fill(''),active=8;
  try{const draft=JSON.parse(sessionStorage.getItem(key));if(draft&&Object.hasOwn(formations,draft.formation)&&draft.ids?.length===11){
    shape=draft.formation;ids=draft.ids.map(id=>players.some(p=>p.id===id)?id:'');
  }}catch{}
  root.innerHTML='<div class="team-controls"><label>Formation <select></select></label></div><p>Touche un poste, puis la vignette du joueur. Tu peux aussi glisser sa photo sur le terrain.</p><div class="team-pitch"></div><p class="team-status" aria-live="polite"></p><div class="player-bank"></div><div class="exports"></div>';
  const select=root.querySelector('select'),field=root.querySelector('.team-pitch'),bank=root.querySelector('.player-bank'),status=root.querySelector('.team-status');
  for(const name of Object.keys(formations))select.add(new Option(name,name));select.value=shape;
  const byId=new Map(players.map(p=>[p.id,p]));
  function snapshot(){return validLineup({formation:shape,ids},players)?{formation:shape,players:ids.map(id=>byId.get(id))}:null;}
  function save(){try{sessionStorage.setItem(key,JSON.stringify({formation:shape,ids}));}catch{}}
  function place(id,pos){
    if(!byId.has(id))return;
    const prev=ids.indexOf(id);if(prev!==-1)ids[prev]=ids[pos];
    ids[pos]=id;active=ids.indexOf('');if(active<0)active=pos;save();render();
  }
  function render(){
    drawField(field,shape,(pos,i)=>{
      const p=byId.get(ids[i]),card=node('button','team-card');card.type='button';card.setAttribute('aria-pressed',String(i===active));card.setAttribute('aria-label',labels[pos]+' : '+(p?.name||'Choisir'));
      card.append(node('small','',pos),avatar(p),node('b','',p?.name||'Choisir'));
      card.onclick=()=>{active=i;render();field.querySelectorAll('button')[i].focus();};
      card.ondragover=e=>e.preventDefault();card.ondrop=e=>{e.preventDefault();place(e.dataTransfer.getData('text/plain'),i);};return card;
    });
    status.textContent=ids.filter(Boolean).length+'/11 · Poste sélectionné : '+labels[formations[shape].flat()[active]];
    bank.replaceChildren();
    for(const p of players){
      const chip=node('button','team-chip');chip.type='button';chip.append(avatar(p),document.createTextNode(p.name+(ids.includes(p.id)?' ✓':'')));
      chip.draggable=true;chip.ondragstart=e=>e.dataTransfer.setData('text/plain',p.id);chip.onclick=()=>place(p.id,active);bank.append(chip);
    }
  }
  select.onchange=()=>{
    const old=formations[shape].flat(),prev=ids.slice();shape=select.value;
    ids=formations[shape].flat().map(pos=>prev[old.indexOf(pos)]||'');
    const rest=prev.filter(id=>id&&!ids.includes(id));ids=ids.map(id=>id||rest.shift()||'');save();render();
  };
  const reset=node('button','','Effacer mon onze');reset.type='button';reset.onclick=()=>{if(ids.some(Boolean)&&confirm('Effacer ta composition ?')){ids.fill('');save();render();}};root.querySelector('.team-controls').append(reset);
  render();exportButtons(root.querySelector('.exports'),snapshot);
  return {snapshot,selection:()=>ids.some(Boolean)?{formation:shape,ids:[...ids]}:null,clear:()=>{try{sessionStorage.removeItem(key);}catch{}}};
}
