import { announcementCards, categoryFile } from "./nomination-cards.js";
import { BALLON_DOR } from "./ballon-dor.js";
import { isGenericBallotName, normalizePersonName, voterIdentityKey } from "./identity.js";
const root = document.querySelector("#admin-root");
let adminSecret = "";
let state = null;
let resultData = null;
const galleryPreviews = new Map();
let galleryObserver;

const initialVoterRoster = [
  "Mahmoud", "Blaise Loboué", "Brice", "Doudou", "Magdi", "Adjoumani", "Hossane Kader",
  "Ange, le Corps du Désir", "Qays", "Tonton Moritie", "Sidick", "Youcef", "Pelo", "Amadou",
  "Cyrille", "Sheva", "Isco", "Asco", "Abraham", "Jean René", "Youyou", "Franck Gogo",
  "Adams", "Jean-Marcel TV", "Gaoussou Diabagaté", "Bley Alexandre", "Jean Marie", "Louis Roland",
  "Momo Ouattara", "Zaha", "Dodji", "Yello", "Jean Laurent Likikouet", "Zokou", "Momo Dramera",
  "Guillaume", "Ben Ouattara", "Youssef", "Hugo Esmel", "Narcisse Kambire", "Fah Sanogo",
  "Ali Chenet Barry", "Milito", "Marc Yvan", "Junior Rasta",
];

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

async function api(action, payload = {}) {
  const response = await fetch("/api/bridge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ action, adminSecret, ...(action === "adminState" ? { photoMetadataOnly: true } : {}), ...payload }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok === false) throw new Error(result.message || "La requête n’a pas abouti.");
  return result;
}

function showMessage(id, message, error = false) {
  const node = document.querySelector(`#${id}`);
  if (!node) return;
  node.textContent = message;
  node.classList.toggle("error", error);
  node.classList.add("visible");
}

const linkStatuses = {
  available: ['✓', 'Disponible', 'available'],
  used: ['✕', 'Déjà utilisé', 'inactive'],
  disabled: ['✕', 'Désactivé par l’organisateur', 'inactive'],
  expired: ['✕', 'Expiré', 'inactive'],
  closed: ['✕', 'Scrutin clôturé', 'inactive'],
  unrecoverable: ['!', 'Ancien lien : URL non récupérable', 'unrecoverable'],
};

function renderLinks(links, expiresAt) {
  const section = document.querySelector('#generated-links');
  if (!section) return;
  section.hidden = false;
  const deadline = expiresAt ? new Date(expiresAt).toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' }) : 'date de clôture';
  section.innerHTML = '<h3>Historique des liens personnels</h3><p class="field-note">Les liens sont conservés ici et restent consultables après reconnexion. Chaque lien ne permet qu’un seul vote et expire après utilisation ou à la clôture du scrutin (' + escapeHtml(deadline) + ', heure d’Abidjan). Les liens ne sont pas envoyés par e-mail. Une croix rouge indique un lien inutilisable.</p>' +
    (links.length ? '<div class="generated-links-grid">' + links.map((item) => {
      const status = linkStatuses[item.status] || linkStatuses.unrecoverable;
      const url = item.url ? '<input readonly aria-label="Lien de ' + escapeHtml(item.name) + '" value="' + escapeHtml(item.url) + '">' : '<p class="link-unavailable">' + (item.status === 'unrecoverable' ? 'Ce lien a été créé avant la sauvegarde sécurisée des clés. Son adresse ne peut pas être restaurée.' : 'Aucun lien actif à partager.') + '</p>';
      const copy = item.url ? '<button class="admin-button secondary copy-link" type="button">Copier</button>' : '';
      const disable = ['available', 'unrecoverable'].includes(item.status) ? '<button class="admin-button danger disable-link" data-link-id="' + escapeHtml(item.id) + '" type="button">Désactiver</button>' : '';
      const expiry = new Date(item.expiresAt).toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
      const sent = '<label class="link-sent-control"><input class="mark-link-sent" type="checkbox" data-link-id="' + escapeHtml(item.id) + '" ' + (item.linkSent ? 'checked' : '') + '> Lien envoyé</label>';
      return '<article class="generated-link-card"><div class="generated-link-top"><strong>' + escapeHtml(item.name) + '</strong><span class="link-status ' + status[2] + '"><span aria-hidden="true">' + status[0] + '</span> ' + status[1] + '</span></div><div class="generated-link-url">' + url + '</div><div class="generated-link-bottom"><small>Expire le ' + escapeHtml(expiry) + ' · Abidjan</small><div class="generated-link-actions">' + copy + disable + '</div></div>' + sent + '</article>';
    }).join('') + '</div>' : '<p class="field-note">Aucun lien personnel n’a encore été créé.</p>');
  section.querySelectorAll('.copy-link').forEach((button) => button.addEventListener('click', async () => {
    const input = button.closest('.generated-link-card').querySelector('input');
    try { await navigator.clipboard.writeText(input.value); button.textContent = 'Copié'; }
    catch { input.select(); button.textContent = 'Sélectionne puis Ctrl+C'; }
  }));
  section.querySelectorAll('.disable-link').forEach((button) => button.addEventListener('click', () => disableOfficialLink(button.dataset.linkId)));
  section.querySelectorAll('.mark-link-sent').forEach((checkbox) => checkbox.addEventListener('change', async () => {
    const previousValue = !checkbox.checked;
    checkbox.disabled = true;
    try {
      await api('adminSetOfficialLinkSent', { linkId: checkbox.dataset.linkId, sent: checkbox.checked });
      const item = (state?.links || []).find((link) => link.id === checkbox.dataset.linkId);
      if (item) item.linkSent = checkbox.checked;
    } catch (error) {
      checkbox.checked = previousValue;
      showMessage('links-message', error.message, true);
    } finally {
      checkbox.disabled = false;
    }
  }));
}
function renderResults(data) {
  resultData = data;
  const target = document.querySelector("#results-content");
  if (!target) return;
  target.innerHTML = `<p class="field-note">${data.totalBallots} bulletin(s) officiel(s) comptabilisé(s).</p>` + data.categories.map(category => {
    const ranked = category.id === BALLON_DOR;
    const legacy = ranked && data.singleChoiceBallots
      ? `<p>${data.singleChoiceBallots} ancien(s) bulletin(s) à choix unique. Ces choix figurent à part, sans points de classement.</p>` : "";
    const lines = category.nominees.map(nominee => {
      const score = ranked
        ? `${nominee.points} pts · 1er × ${nominee.places[0]}, 2e × ${nominee.places[1]}, 3e × ${nominee.places[2]}${nominee.singleChoices ? " · anciens choix : " + nominee.singleChoices : ""}`
        : nominee.votes;
      return `<div class="result-line"><span>${escapeHtml(nominee.name)}</span><strong>${score}</strong></div>`;
    }).join("");
    return `<section class="result-group"><h3>${escapeHtml(category.title)}</h3>${legacy}${lines}</section>`;
  }).join("");
  document.querySelector("#export-results").hidden = false;
}

function renderDashboard(nextState, links = null) {
  state = nextState;
  const roster = new Map();
  for (const name of [...initialVoterRoster, ...(state.links || []).map((link) => link.name)]) {
    const key = voterIdentityKey(name);
    if (key && !isGenericBallotName(name)) roster.set(key, name);
  }
  const rosterNames = [...roster.values()];
  const cards = announcementCards(state.categories, state.photoLibrary);
  const warning = state.pending?.length
    ? `<aside class="notice"><span class="notice-icon">!</span><div><strong>Le catalogue comporte des éléments à vérifier.</strong><ul>${state.pending.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul><p>Confirme les catégories et les noms avant de partager les liens du scrutin.</p></div></aside>`
    : `<p class="status-good">Catalogue chargé · ${state.categoryCount} catégories · ${state.nominationCount} nominés.</p>`;
  const closeDate = state.closesAt ? new Date(state.closesAt).toLocaleString("fr-FR", { timeZone:"Africa/Abidjan" }) : "à définir";
  root.innerHTML = `<div class="admin-intro"><p class="eyebrow">LE CLUB MPL 11 · ÉDITION 2026</p><p class="admin-message" id="admin-message" role="status"></p><h1>Scrutin officiel</h1><p>Crée autant de liens individuels que nécessaire. Chaque lien est utilisable une fois et expire après le vote ou à la clôture du scrutin.</p></div>
    <div class="demo-ribbon">MODE RÉEL — les votes officiels sont enregistrés dans Cloudflare D1 et comptés séparément des anciens bulletins de test.</div>
    ${warning}
    <section class="admin-panel"><h2>État du scrutin</h2><div class="live-stats"><p><strong>${state.officialBallots}</strong><span>votes officiels</span></p><p><strong>${state.officialLinks}</strong><span>liens non utilisés</span></p><p><strong>${state.testBallots}</strong><span>anciens tests isolés</span></p></div><p class="field-note">Clôture configurée : ${escapeHtml(closeDate)} · fuseau Abidjan.</p><button class="admin-button secondary" id="refresh-state" type="button">Actualiser l’état</button></section>
    <section class="admin-panel"><h2>Cartes des nominés</h2><div class="admin-row"><label class="field">Catégorie<select id="poster-category">${cards.map((card,i)=>`<option value="${i}">${escapeHtml(card.title)}</option>`).join("")}</select></label><button class="admin-button" id="poster-pdf" type="button">Télécharger le PDF</button><button class="admin-button secondary" id="poster-png" type="button">Télécharger l’image PNG</button></div><p id="poster-status" role="status"></p></section>
    <details class="admin-panel admin-collapsible photo-manager-panel" id="photo-manager-panel" open><summary><span><strong>Gérer les joueurs, alias et photos</strong><small>Répartis les portraits et corrige les alias</small></span><span class="photo-summary-count">${state.remainingPhotoCount ?? state.participantCount ?? 0} photos restantes / ${state.participantCount ?? 0} participants</span></summary><div class="photo-manager-content"><p>Glisse une photo de la galerie sur un participant. Un alias partagé entre plusieurs catégories reçoit la même photo partout. Les ajouts et corrections sont publiés pour les bulletins ouverts.</p><div id="nominee-manager" class="nominee-manager"></div></div></details>
    <section class="admin-panel"><h2>Liens nominatifs de vote</h2><p>Pour inscrire les noms de la liste de préparation au scrutin, clique sur « Créer les liens manquants ». L’historique indique les liens déjà créés. Coche « Lien envoyé » après avoir transmis chaque lien.</p><div class="roster-add-row"><label class="field" for="voter-name-add">Ajouter un électeur<input id="voter-name-add" type="text" list="voter-roster-options" autocomplete="off" placeholder="Commence à écrire un nom…"><datalist id="voter-roster-options">${rosterNames.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("")}</datalist></label><button class="admin-button secondary" id="add-voter-name" type="button">Ajouter à la liste</button></div><label class="field roster-field" for="voter-roster">Liste de préparation, un nom par ligne<textarea id="voter-roster" rows="12">${escapeHtml(rosterNames.join("\n"))}</textarea></label><div class="admin-row link-create-row"><button class="admin-button" id="create-named-links" type="button">Créer les liens manquants</button><span class="admin-message" id="links-message" role="status"></span></div><div id="generated-links" class="generated-links" hidden></div></section>
    <section class="admin-panel"><h2>Résultats officiels</h2><p>Les résultats sont agrégés par catégorie. Les choix individuels ne sont pas dévoilés.</p><div class="admin-row"><button class="admin-button secondary" id="load-results" type="button">Charger les résultats</button><button class="admin-button secondary" id="export-results" type="button" hidden>Exporter en CSV</button></div><div id="results-content" class="admin-results"></div></section>
    <section class="admin-panel"><h2>Clôture</h2><p>La clôture désactive immédiatement les liens encore ouverts.</p><button class="admin-button danger" id="close-vote" type="button" ${state.isOpen ? "" : "disabled"}>Clôturer le scrutin</button><span class="admin-message" id="close-message" role="status"></span></section>
    <p><a href="./">← Retour à la page publique</a></p>`;
  renderLinks(state.links || [], state.closesAt);
  renderNomineeManager(state.participants || [], state.photoLibrary || [], state);
  for (const format of ["pdf","png"]) {
    const button = document.querySelector("#poster-"+format);
    button.addEventListener("click", async () => {
      const card = cards[Number(document.querySelector("#poster-category").value)];
      const status = document.querySelector("#poster-status");
      button.disabled = true;
      status.textContent = "Préparation de la carte…";
      try {
        const file = await categoryFile(card, format);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(file);
        link.download = card.title.replace(/[^\p{L}\p{N}]+/gu,"-") + "." + format;
        link.textContent = "Télécharger « " + card.title + " » (" + format.toUpperCase() + ")";
        status.replaceChildren(link); link.click();
        setTimeout(()=>{URL.revokeObjectURL(link.href); if(link.isConnected)link.remove();},300000);
      } catch {status.textContent = "Le téléchargement a échoué. Réessaie.";}
      finally {button.disabled = false;}
    });
  }
  if (resultData) renderResults(resultData);
  document.querySelector("#refresh-state").addEventListener("click", refreshState);
  document.querySelector("#create-named-links").addEventListener("click", createNamedLinks);
  document.querySelector("#add-voter-name").addEventListener("click", addVoterName);
  document.querySelector("#voter-name-add").addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); addVoterName(); }
  });
  document.querySelector("#load-results").addEventListener("click", loadResults);
  document.querySelector("#export-results").addEventListener("click", exportResults);
  document.querySelector("#close-vote").addEventListener("click", closeVote);
}

function addVoterName() {
  const input = document.querySelector("#voter-name-add");
  const textarea = document.querySelector("#voter-roster");
  const name = input.value.trim().replace(/\s+/g, " ");
  if (!name) return;
  const names = textarea.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const identity = voterIdentityKey(name);
  const link = (state.links || []).find((item) => voterIdentityKey(item.name) === identity);
  if (link) {
    const [, status] = linkStatuses[link.status] || linkStatuses.unrecoverable;
    showMessage("links-message", `${link.name} · ${status} · ${link.linkSent ? "Lien envoyé" : "Lien à envoyer"}`);
    return;
  }
  if (names.some((item) => voterIdentityKey(item) === identity)) {
    showMessage("links-message", `${name} figure dans la liste de préparation. Clique sur « Créer les liens manquants » pour l’inscrire au scrutin.`);
    return;
  }
  textarea.value = [...names, name].join("\n");
  input.value = "";
  showMessage("links-message", `${name} ajouté à la liste. Clique sur « Créer les liens manquants » pour générer son lien.`);
}

async function refreshState() {
  try { renderDashboard(await api("adminState")); }
  catch (error) { showMessage("login-message", error.message, true); }
}
async function createOfficialLinks() {
  const input = document.querySelector('#link-count');
  const count = Number(input.value);
  if (!Number.isSafeInteger(count) || count < 1 || count > 1000) {
    showMessage('links-message', 'Choisis un nombre entre 1 et 1 000.', true);
    return;
  }
  const button = document.querySelector('#create-official-links');
  button.disabled = true;
  showMessage('links-message', 'Création des liens…');
  try {
    await api('adminCreateOfficialLinks', { count });
    resultData = null;
    renderDashboard(await api('adminState'));
    showMessage('links-message', count + ' lien(s) ajouté(s). Ils sont conservés dans cet espace.');
  } catch (error) {
    showMessage('links-message', error.message, true);
    button.disabled = false;
  }
}

async function createNamedLinks() {
  const button = document.querySelector('#create-named-links');
  const names = document.querySelector('#voter-roster').value.split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
  if (!names.length) return showMessage('links-message', 'Ajoute au moins un nom.', true);
  button.disabled = true;
  showMessage('links-message', 'Création des liens nominatifs…');
  try {
    const result = await api('adminCreateOfficialLinks', { names });
    resultData = null;
    renderDashboard(await api('adminState'));
    showMessage('links-message', result.skipped ? 'Tous ces noms ont déjà un lien.' : `${result.links.length} lien(s) nominatif(s) créé(s). Les noms déjà associés à un lien ont été ignorés.`);
  } catch (error) {
    showMessage('links-message', error.message, true);
    button.disabled = false;
  }
}

async function disableOfficialLink(linkId) {
  if (!window.confirm('Désactiver ce lien ? Il ne pourra plus être utilisé pour voter.')) return;
  try {
    await api('adminDisableOfficialLink', { linkId });
    resultData = null;
    renderDashboard(await api('adminState'));
    showMessage('links-message', 'Le lien a été désactivé.');
  } catch (error) {
    showMessage('links-message', error.message, true);
  }
}
async function loadResults() {
  try { renderResults(await api("adminResults")); }
  catch (error) { showMessage("login-message", error.message, true); }
}
function exportResults() {
  if (!resultData) return;
  const rows = [["Catégorie", "Nominé", "Votes ou présences dans le trio", "Points", "1er", "2e", "3e", "Anciens choix uniques"]];
  for (const category of resultData.categories) {
    for (const nominee of category.nominees) {
      const details = category.id === BALLON_DOR ? [nominee.points, ...nominee.places, nominee.singleChoices] : ["", "", "", "", ""];
      rows.push([category.title, nominee.name, nominee.votes, ...details]);
    }
  }
  const csv = "\uFEFF" + rows.map((row) => row.map((value) => `"${String(value).replaceAll('"','""')}"`).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type:"text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "resultats-officiels-mpl.csv";
  link.click();
  URL.revokeObjectURL(url);
}
async function closeVote() {
  if (!window.confirm("Clôturer le scrutin maintenant ? Les liens encore ouverts cesseront de fonctionner.")) return;
  const button = document.querySelector("#close-vote");
  button.disabled = true;
  try { await api("adminCloseVote"); resultData = null; renderDashboard(await api("adminState")); }
  catch (error) { showMessage("close-message", error.message, true); button.disabled = false; }
}

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  adminSecret = document.querySelector("#admin-secret").value;
  showMessage("login-message", "Vérification…");
  try { renderDashboard(await api("adminState")); }
  catch (error) { adminSecret = ""; showMessage("login-message", error.message, true); }
});


function renderNomineeManager(participants, photoLibrary, dashboardState) {
  const target = document.querySelector("#nominee-manager");
  if (!target) return;
  const selectedPhoto = window.selectedLibraryPhotoId || "";
  target.innerHTML = `
    <div class="photo-progress" role="status"><strong>${dashboardState.remainingPhotoCount ?? 0}</strong><span>photos restantes</span><span class="photo-progress-divider">/</span><strong>${dashboardState.participantCount ?? participants.length}</strong><span>participants</span><span class="photo-progress-filled">${dashboardState.assignedParticipantCount ?? 0} photo(s) attribuée(s)</span></div>
    <div class="photo-manager-columns">
      <section class="alias-board"><header><h3>Participants et alias</h3><p>Chaque carte accepte une photo par glisser-déposer.</p></header>
        <div class="alias-board-list">${participants.map((person) => `
          <article class="alias-card" data-alias="${escapeHtml(person.name)}">
            <div class="alias-card-photo-wrap"><div class="alias-card-photo">${person.photoUrl ? `<img src="${escapeHtml(person.photoUrl)}" alt="Portrait de ${escapeHtml(person.name)}">` : `<span>${escapeHtml(person.name.trim().slice(0,1).toUpperCase() || "?")}</span>`}</div></div>
            <div class="alias-card-info"><label>Alias<input class="alias-name-input" maxlength="80" value="${escapeHtml(person.name)}"></label></div>
            <div class="alias-card-actions"><button class="admin-button secondary save-alias" type="button">Corriger l’alias</button><button class="admin-button assign-selected-photo" type="button" ${selectedPhoto ? "" : "disabled"}>Associer la photo choisie</button><button class="admin-button secondary unassign-photo" data-photo-id="${escapeHtml(photoLibrary.find((photo) => normalizePersonName(photo.assignedAlias) === normalizePersonName(person.name))?.id || '')}" type="button" ${person.photoUrl ? "" : "hidden"}>Dissocier la photo</button></div>
            <div class="alias-drop-target" tabindex="0" role="button">Déposer la photo ici</div>
          </article>`).join("") || `<p class="field-note">Aucun participant dans le catalogue.</p>`}</div>
      </section>
      <section class="photo-library-board"><header><div><h3>Galerie des photos reçues</h3><p>${photoLibrary.length} photo(s) dans la galerie. Sélectionne un portrait puis associe-le à son alias.</p></div><div class="photo-library-actions"><button class="admin-button danger delete-all-photos" type="button" ${photoLibrary.length ? "" : "disabled"}>Tout supprimer</button><label class="admin-button secondary add-photo-button">Ajouter des photos<input id="add-participant-photos" type="file" accept="image/*" multiple></label></div></header>
        <div class="photo-library-grid">${photoLibrary.map((photo) => `
          <article class="library-photo-card ${photo.id === selectedPhoto ? "is-selected" : ""}" draggable="true" data-photo-id="${escapeHtml(photo.id)}" tabindex="0" role="button" aria-label="Photo ${escapeHtml(photo.name)}${photo.assignedAlias ? ", associée à " + escapeHtml(photo.assignedAlias) : ", non attribuée"}">
            <button class="library-photo-delete" type="button" aria-label="Supprimer ${escapeHtml(photo.name)}" title="Supprimer cette photo">×</button>
            <button class="library-photo-art" type="button" aria-label="Choisir le portrait de ${escapeHtml(photo.name)}">
              <img data-library-id="${escapeHtml(photo.id)}" alt="" draggable="false">

            </button>
            <button type="button" class="admin-button secondary photo-gallery-thumb">Agrandir</button>
            <strong>${escapeHtml(photo.name)}</strong>
            <small>${photo.assignedAlias ? "Associée · " + escapeHtml(photo.assignedAlias) : "À attribuer"}</small>
          </article>`).join("") || `<div class="photo-library-empty"><strong>Aucune photo dans la galerie</strong><span>Ajoute les portraits reçus avec le bouton ci-dessus.</span></div>`}</div>
      </section>
    </div>
    <dialog class="photo-preview-dialog" id="photo-preview-dialog" aria-label="Aperçu du portrait">
      <form method="dialog"><button class="photo-preview-close" aria-label="Fermer">×</button></form>
      <h3></h3><div class="photo-preview-pair"><figure class="is-focused"><img alt=""></figure></div>
    </dialog>`;

  target.querySelectorAll(".library-photo-card").forEach((card) => {
    card.addEventListener("dragstart", (event) => {
      event.dataTransfer?.setData("text/plain", card.dataset.photoId);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
    });
    card.addEventListener("click", (event) => {
      if (event.target.closest(".library-photo-delete,.photo-gallery-thumb")) return;
      window.selectedLibraryPhotoId = card.dataset.photoId;
      renderNomineeManager(participants, photoLibrary, dashboardState);
    });
    card.querySelector(".photo-gallery-thumb").addEventListener("click", async event => {
      event.stopPropagation();
      try {
        const id = card.dataset.photoId;
        const src = await (galleryPreviews.get(id) || api("adminGetLibraryPhoto", { photoId: id }).then(result => result.photoData));
        const dialog = target.querySelector("#photo-preview-dialog");
        const photo = photoLibrary.find(item => item.id === id);
        dialog.querySelector("h3").textContent = photo.name;
        const img = dialog.querySelector("img");
        img.src = src;
        img.alt = photo.name;
        dialog.showModal();
      } catch (error) { managerMessage(error.message, true); }
    });
    card.querySelector(".library-photo-delete")?.addEventListener("click", async (event) => {
      event.stopPropagation();
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api("adminDeletePhoto", { photoId: card.dataset.photoId });
        if (window.selectedLibraryPhotoId === card.dataset.photoId) window.selectedLibraryPhotoId = "";
        resultData = null;
        renderDashboard(await api("adminState"));
        managerMessage("Photo supprimée de la galerie.");
      } catch (error) { managerMessage(error.message, true); button.disabled = false; }
    });
    card.addEventListener("keydown", (event) => { if (event.target === card && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); card.click(); } });
  });
  target.querySelectorAll(".alias-card").forEach((card) => {
    const drop = card.querySelector(".alias-drop-target");
    card.querySelector(".save-alias").addEventListener("click", () => saveAlias(card));
    card.querySelector(".unassign-photo").addEventListener("click", () => unassignPhoto(card));
    card.querySelector(".assign-selected-photo").addEventListener("click", () => assignPhoto(card, selectedPhoto));
    drop.addEventListener("dragover", (event) => { event.preventDefault(); drop.classList.add("is-dragging"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("is-dragging"));
    drop.addEventListener("drop", (event) => {
      event.preventDefault(); drop.classList.remove("is-dragging");
      assignPhoto(card, event.dataTransfer?.getData("text/plain"));
    });
    drop.addEventListener("click", () => { if (selectedPhoto) assignPhoto(card, selectedPhoto); });
    drop.addEventListener("keydown", (event) => { if ((event.key === "Enter" || event.key === " ") && selectedPhoto) { event.preventDefault(); assignPhoto(card, selectedPhoto); } });
  });
  target.querySelector("#add-participant-photos").addEventListener("change", (event) => addPhotoFiles([...event.target.files]));
  target.querySelector(".delete-all-photos")?.addEventListener("click", deleteAllPhotos);
  for (const id of galleryPreviews.keys()) {
    if (!photoLibrary.some(photo => photo.id === id)) galleryPreviews.delete(id);
  }
  galleryObserver?.disconnect();
  galleryObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const img = entry.target;
      galleryObserver.unobserve(img);
      const id = img.dataset.libraryId;
      if (!galleryPreviews.has(id)) {
        galleryPreviews.set(id, api("adminGetLibraryPhoto", { photoId: id }).then(result => result.photoData));
      }
      galleryPreviews.get(id).then(src => { img.src = src; }).catch(error => {
        galleryPreviews.delete(id);
        if (img.isConnected) managerMessage(error.message, true);
      });
    }
  }, { rootMargin: "250px" });
  target.querySelectorAll("img[data-library-id]").forEach(img => galleryObserver.observe(img));
}


function managerMessage(message, error = false) {
  showMessage("admin-message", message, error);
}


async function deleteAllPhotos(event) {
  const count = state?.photoLibrary?.length || 0;
  if (!count) return;
  if (!window.confirm(`Supprimer les ${count} photos de la galerie ? Les portraits associés aux alias disparaîtront aussi des pages publiques.`)) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api("adminDeleteAllPhotos");
    window.selectedLibraryPhotoId = "";
    resultData = null;
    renderDashboard(await api("adminState"));
    managerMessage(`${result.deletedCount} photo(s) supprimée(s) de la galerie.`);
  } catch (error) {
    managerMessage(error.message, true);
    button.disabled = false;
  }
}

async function saveAlias(card) {
  const oldAlias = card.dataset.alias;
  const name = card.querySelector(".alias-name-input").value.trim();
  if (!name) return managerMessage("Un alias ne peut pas être vide.", true);
  const button = card.querySelector(".save-alias");
  button.disabled = true;
  try {
    const result = await api("adminRenameAlias", { oldAlias, name });
    window.selectedLibraryPhotoId = "";
    resultData = null;
    renderDashboard(await api("adminState"));
    managerMessage(`Alias corrigé dans ${result.changed} nomination(s).`);
  } catch (error) { managerMessage(error.message, true); button.disabled = false; }
}

async function assignPhoto(card, photoId) {
  if (!photoId) return managerMessage("Choisis une photo dans la galerie ou dépose-la sur le participant.", true);
  const aliasName = card.dataset.alias;
  const button = card.querySelector(".assign-selected-photo");
  button.disabled = true;
  try {
    const result = await api("adminAssignPhotoToAlias", { photoId, aliasName });
    window.selectedLibraryPhotoId = "";
    resultData = null;
    renderDashboard(await api("adminState"));
    managerMessage(`Photo associée à « ${result.aliasName} » pour ${result.nominations} nomination(s).`);
  } catch (error) { managerMessage(error.message, true); button.disabled = false; }
}


async function unassignPhoto(card) {
  const button = card.querySelector(".unassign-photo");
  const photoId = button.dataset.photoId;
  if (!photoId) return managerMessage("La photo associée est introuvable dans la galerie.", true);
  button.disabled = true;
  try {
    await api("adminUnassignPhotoFromAlias", { photoId });
    window.selectedLibraryPhotoId = photoId;
    resultData = null;
    renderDashboard(await api("adminState"));
    managerMessage("Photo dissociée et replacée dans la galerie de droite.");
  } catch (error) { managerMessage(error.message, true); button.disabled = false; }
}

async function addPhotoFiles(files) {
  if (!files.length) return;
  const input = document.querySelector("#add-participant-photos");
  if (input) input.disabled = true;
  let uploaded = 0;
  try {
    for (const file of files) {
      const photoData = await imageDataUrl(file);
      await api("adminAddPhoto", { photoId: crypto.randomUUID(), name: file.name.split(".").slice(0, -1).join(".") || file.name, photoData });
      uploaded++;
    }
    renderDashboard(await api("adminState"));
    managerMessage(`${uploaded} photo(s) ajoutée(s) à la galerie. Fais glisser chaque portrait vers son alias.`);
  } catch (error) { managerMessage(`${uploaded} photo(s) ajoutée(s). ${error.message}`, true); }
  finally { const nextInput = document.querySelector("#add-participant-photos"); if (nextInput) nextInput.disabled = false; }
}

async function saveNomineeName(row) {
  const name = row.querySelector(".nominee-name-input").value.trim();
  if (!name) return nomineeMessage(row, "Le nom ne peut pas être vide.", true);
  const button = row.querySelector(".save-nominee-name");
  button.disabled = true;
  nomineeMessage(row, "Enregistrement…");
  try {
    await api("adminUpdateNomineeName", { categoryId: row.dataset.categoryId, nomineeId: row.dataset.nomineeId, name });
    resultData = null;
    renderDashboard(await api("adminState"));
    showMessage("login-message", "Nom mis à jour.");
  } catch (error) { nomineeMessage(row, error.message, true); button.disabled = false; }
}

async function imageDataUrl(file) {
  if (!file.type.startsWith("image/")) throw new Error("Choisis un fichier image.");
  const source = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const longest = Math.max(source.width, source.height);
  try {
    for (let edge = Math.min(2048, longest); ; edge = Math.max(1, Math.floor(edge * 0.8))) {
      canvas.width = Math.max(1, Math.round(source.width * edge / longest));
      canvas.height = Math.max(1, Math.round(source.height * edge / longest));
      const context = canvas.getContext("2d");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.95, 0.89, 0.83]) {
        const data = canvas.toDataURL("image/webp", quality);
        if (data.startsWith("data:image/") && data.length <= 900000) return data;
      }
      if (edge === 1) throw new Error("Impossible de préparer cette image.");
    }
  } finally {
    source.close();
  }
}

async function uploadNomineePhoto(row, file) {
  const drop = row.querySelector(".nominee-dropzone");
  drop.classList.add("is-uploading");
  nomineeMessage(row, "Préparation et envoi de la photo…");
  try {
    const photoData = await imageDataUrl(file);
    await api("adminSetNomineePhoto", { categoryId: row.dataset.categoryId, nomineeId: row.dataset.nomineeId, photoData });
    resultData = null;
    renderDashboard(await api("adminState"));
    showMessage("login-message", "Photo attribuée au nominé.");
  } catch (error) { nomineeMessage(row, error.message, true); drop.classList.remove("is-uploading"); }
}
