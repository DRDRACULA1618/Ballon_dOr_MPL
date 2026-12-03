export const formations = {
  '4-3-3': [['GB'], ['DG','DCG','DCD','DD'], ['MCG','MDC','MCD'], ['AG','AC','AD']],
  '4-4-2': [['GB'], ['DG','DCG','DCD','DD'], ['MG','MCG','MCD','MD'], ['ACG','ACD']],
  '3-4-3': [['GB'], ['DCG','DC','DCD'], ['MG','MCG','MCD','MD'], ['AG','AC','AD']]
};
export const roles = ['Gardien','Défense','Milieu','Attaque'];
export const labels = {GB:'Gardien', DG:'Latéral gauche', DD:'Latéral droit', DC:'Défenseur central', DCG:'Central gauche', DCD:'Central droit', MG:'Milieu gauche', MD:'Milieu droit', MCG:'Milieu central gauche', MCD:'Milieu central droit', MDC:'Milieu défensif', AG:'Ailier gauche', AD:'Ailier droit', AC:'Avant-centre', ACG:'Attaquant gauche', ACD:'Attaquant droit'};
export function roster(categories) {
  const byName = new Map();
  for (const { nominees } of categories) for (const n of nominees) {
    const key = n.name.trim().normalize('NFC').toLocaleLowerCase('fr');
    if (!byName.has(key)) byName.set(key,{id:n.id,name:n.name,photoUrl:n.photoUrl || null});
    else if (n.photoUrl) byName.get(key).photoUrl ||= n.photoUrl;
  }
  return [...byName.values()].sort((a,b)=>a.name.localeCompare(b.name,'fr') || a.id.localeCompare(b.id));
}
export function validLineup(team, players) {
  if (!team || !Object.hasOwn(formations, team.formation) || !Array.isArray(team.ids) || team.ids.length !== 11) return false;
  const [keeper, ...outfield] = team.ids;
  const chosen = keeper === '' || keeper === null ? outfield : team.ids;
  return new Set(chosen).size === chosen.length && chosen.every(id => players.some(player => player.id === id));
}
// Dynamic programming assigns each player once while respecting all four line capacities.
export function collective(counts, players, shape) {
  const caps = formations[shape].map(line=>line.length);
  let states = new Map([['0,0,0,0',{used:[0,0,0,0],score:0,picks:[[],[],[],[]]}]]);
  for (const p of players) {
    const votes = counts.get(p.id);
    if (!votes) continue;
    const next = new Map(states);
    for (const state of states.values()) for (let role=0; role<4; role++) {
      if (!votes[role] || state.used[role]>=caps[role]) continue;
      const used=state.used.slice(); used[role]++;
      const key=used.join(','), score=state.score+votes[role];
      if (next.has(key) && next.get(key).score>=score) continue;
      const picks=state.picks.slice();
      picks[role]=[...picks[role],{...p,votes:votes[role]}];
      next.set(key,{used,score,picks});
    }
    states=next;
  }
  const size=s=>s.used.reduce((a,b)=>a+b,0);
  const best=[...states.values()].sort((a,b)=>size(b)-size(a)||b.score-a.score)[0];
  return best.picks.map(line=>line.sort((a,b)=>b.votes-a.votes||a.name.localeCompare(b.name,'fr')));
}
