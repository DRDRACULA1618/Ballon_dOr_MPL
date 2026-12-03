import {formations,roles,labels,validLineup} from './lineups.js';
import {exportButtons} from './team-export.js';
const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n;};
function avatar(p){
  if(p?.photoUrl){const img=node('img','team-avatar');img.alt='';img.draggable=false;img.src=p.photoUrl;return img;}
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
  root.innerHTML='<div class="team-controls"><label>Formation <select></select></label></div><p>Glisse une photo sur son poste, ou touche un poste puis un joueur. Choisis tes dix joueurs de champ. Le gardien est facultatif.</p><div class="team-workspace"><div class="team-pitch"></div><aside class="team-roster" aria-label="Joueurs disponibles"><h3>Joueurs</h3><div class="player-bank"></div></aside></div><p class="team-status" aria-live="polite"></p><div class="exports"></div>';
  const select=root.querySelector('select'),field=root.querySelector('.team-pitch'),bank=root.querySelector('.player-bank'),status=root.querySelector('.team-status');
  for(const name of Object.keys(formations))select.add(new Option(name,name));select.value=shape;
  const byId=new Map(players.map(p=>[p.id,p]));
  function snapshot(){return validLineup({formation:shape,ids},players)?{formation:shape,players:ids.map(id=>byId.get(id) || null)}:null;}
  function save(){try{sessionStorage.setItem(key,JSON.stringify({formation:shape,ids}));}catch{}}
  function place(id,pos){
    if(!byId.has(id))return;
    const prev=ids.indexOf(id);if(prev!==-1)ids[prev]=ids[pos];
    ids[pos]=id;active=ids.findIndex((value,index)=>index>0 && !value);if(active<0)active=ids[0]?pos:0;save();render();
  }
  function render(){
    drawField(field,shape,(pos,i)=>{
      const p=byId.get(ids[i]),card=node('button','team-card');card.type='button';card.setAttribute('aria-pressed',String(i===active));card.setAttribute('aria-label',labels[pos]+' : '+(p?.name||'Choisir'));
      card.append(node('small','',pos),avatar(p),node('b','',p?.name||(i===0?'Facultatif':'Choisir')));
      card.onclick=()=>{active=i;render();field.querySelectorAll('button')[i].focus();};
      card.dataset.slot=String(i);return card;
    });
    removeKeeper.hidden=!ids[0];
    status.textContent=ids.slice(1).filter(Boolean).length+'/10 joueurs de champ · Poste sélectionné : '+labels[formations[shape].flat()[active]];
    const scrollTop=bank.scrollTop;
    bank.replaceChildren();
    for(const p of players){
      const chip=node('button','team-chip');chip.type='button';chip.append(avatar(p),document.createTextNode(p.name+(ids.includes(p.id)?' ✓':'')));
      chip.dataset.player=p.id;chip.onclick=()=>place(p.id,active);bank.append(chip);
    }
    bank.scrollTop=scrollTop;
  }
  // Pointer capture keeps the gesture on its original tile on touch, pen and mouse.
  let gesture=null;
  function targetAt(event){
    const card=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-slot]');
    return field.contains(card)?card:null;
  }
  function cleanup(){
    if(!gesture)return;
    gesture.target?.classList.remove('team-drop-target');
    gesture.ghost?.remove();
    gesture=null;
  }
  bank.addEventListener('pointerdown',event=>{
    const chip=event.target.closest('[data-player]');
    if(!chip || !event.isPrimary || event.button!==0)return;
    gesture={pointer:event.pointerId,chip,x:event.clientX,y:event.clientY};
    chip.setPointerCapture(event.pointerId);
  });
  bank.addEventListener('pointermove',event=>{
    if(gesture?.pointer!==event.pointerId)return;
    if(!gesture.ghost){
      if(Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<7)return;
      const ghost=gesture.chip.cloneNode(true);
      ghost.tabIndex=-1;ghost.setAttribute('aria-hidden','true');
      ghost.classList.add('team-drag-preview');
      document.body.append(ghost);gesture.ghost=ghost;
    }
    gesture.ghost.style.transform='translate('+event.clientX+'px,'+event.clientY+'px) translate(-50%,-110%)';
    const target=targetAt(event);
    if(target!==gesture.target){
      gesture.target?.classList.remove('team-drop-target');
      target?.classList.add('team-drop-target');gesture.target=target;
    }
  });
  bank.addEventListener('pointerup',event=>{
    if(gesture?.pointer!==event.pointerId)return;
    const {chip,ghost}=gesture,target=targetAt(event);
    cleanup();
    if(!ghost)return;
    // A completed or cancelled drop must never also place the player by tap.
    const suppress=click=>{click.preventDefault();click.stopImmediatePropagation();};
    chip.addEventListener('click',suppress,{capture:true,once:true});
    setTimeout(()=>chip.removeEventListener('click',suppress,true),0);
    if(target)place(chip.dataset.player,Number(target.dataset.slot));
  });
  for(const type of ['pointercancel','lostpointercapture'])bank.addEventListener(type,event=>{
    if(gesture?.pointer===event.pointerId)cleanup();
  });
  select.onchange=()=>{
    const old=formations[shape].flat(),prev=ids.slice();shape=select.value;
    ids=formations[shape].flat().map(pos=>prev[old.indexOf(pos)]||'');
    const rest=prev.filter(id=>id&&!ids.includes(id));ids=ids.map((id,index)=>index===0?id:(id||rest.shift()||''));save();render();
  };
  const reset=node('button','','Effacer mon onze');reset.type='button';reset.onclick=()=>{if(ids.some(Boolean)&&confirm('Effacer ta composition ?')){ids.fill('');save();render();}};root.querySelector('.team-controls').append(reset);
  const removeKeeper=node('button','','Retirer le gardien');removeKeeper.type='button';
  removeKeeper.onclick=()=>{ids[0]='';save();render();};
  root.querySelector('.team-controls').append(removeKeeper);
  render();exportButtons(root.querySelector('.exports'),snapshot);
  return {snapshot,selection:()=>ids.some(Boolean)?{formation:shape,ids:[...ids]}:null,clear:()=>{try{sessionStorage.removeItem(key);}catch{}}};
}
