import {editor,publicField} from './team-ui.js';
import {ballot} from './data.js';
import {roster} from './lineups.js';
if(document.querySelector('#practice')){
  editor(document.querySelector('#practice'),roster(ballot.categories),'mpl-team-practice');
  document.querySelector('#print').onclick=()=>window.print();
}else{
  const status=document.querySelector('#state');
  const accessToken=location.pathname.split('/').pop().match(/^equipe-type-([a-f0-9]{64})[.]html$/)?.[1]||'';
  if(!accessToken){status.textContent='Lien d’équipe type invalide ou retiré.';throw new Error('Lien révoqué');}
  async function refresh(){
    try{
      const r=await fetch('./api/bridge',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'publicLineup',accessToken}),cache:'no-store'});
      if(!r.ok)throw Error();
      const data=await r.json();
      publicField(document.querySelector('.team-pitch'),data);
      status.textContent=(data.closed?'Scrutin clos':'En direct')+' · '+(data.total?data.formation+' · '+data.total+' composition'+(data.total>1?'s':''):'En attente de la première composition officielle');
    }catch{status.textContent='Actualisation indisponible. Nouvelle tentative dans quelques secondes.';}
    setTimeout(refresh,15000);
  }
  refresh();
}
