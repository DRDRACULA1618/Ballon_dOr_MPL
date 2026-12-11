import { formations, roster, validLineup, collective } from "../../public/lineups.js";
import { ballot } from "../../public/data.js";

import { BALLON_DOR, POINTS, validTrio, currentNominations } from "../../public/ballon-dor.js";
import { normalizePersonName } from "../../public/identity.js";

const SESSION_LIFETIME_MS = 20 * 60 * 1000;
const TEST_LINK_LIFETIME_MS = 60 * 60 * 1000;

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function fail(status, message) {
  return reply({ ok: false, message }, status);
}

async function digest(value) {
  const bytes = new TextEncoder().encode(String(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeEqual(left, right) {
  const a = new TextEncoder().encode(String(left));
  const b = new TextEncoder().encode(String(right));
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function base64UrlDecode(value) {
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function tokenEncryptionKey(secret) {
  const material = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mpl-official-invite-token-v1:' + secret));
  return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptInviteToken(token, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await tokenEncryptionKey(secret);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
  return { tokenCiphertext: base64UrlEncode(new Uint8Array(ciphertext)), tokenIv: base64UrlEncode(iv) };
}

async function decryptInviteToken(ciphertext, iv, secret) {
  const key = await tokenEncryptionKey(secret);
  const cleartext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64UrlDecode(iv) }, key, base64UrlDecode(ciphertext));
  return new TextDecoder().decode(cleartext);
}
async function ensureSchema(db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS voters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      voted INTEGER NOT NULL DEFAULT 0,
      is_test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      identity_name TEXT,
      identity_key TEXT,
      link_sent INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS invite_links (
      token_hash TEXT PRIMARY KEY,
      voter_id TEXT NOT NULL REFERENCES voters(id),
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      token_ciphertext TEXT,
      token_iv TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      session_hash TEXT PRIMARY KEY,
      voter_id TEXT NOT NULL REFERENCES voters(id),
      link_hash TEXT NOT NULL REFERENCES invite_links(token_hash),
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS ballots (
      ballot_id TEXT PRIMARY KEY,
      voter_id TEXT NOT NULL UNIQUE REFERENCES voters(id),
      created_at TEXT NOT NULL,
      catalog_hash TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      is_test INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS lineup_votes (ballot_id TEXT PRIMARY KEY REFERENCES ballots(ballot_id) ON DELETE CASCADE, formation TEXT NOT NULL, ids TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS nominee_photos (
      nominee_id TEXT PRIMARY KEY,
      category_id TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      data_base64 TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
`CREATE TABLE IF NOT EXISTS photo_library (
      id TEXT PRIMARY KEY,
      source_key TEXT UNIQUE,
      display_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      data_base64 TEXT NOT NULL,
      original_mime_type TEXT,
      original_data_base64 TEXT,
      assigned_alias TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS audit (
      event_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL
    )`,
    "CREATE INDEX IF NOT EXISTS idx_links_voter ON invite_links(voter_id)",
    "CREATE INDEX IF NOT EXISTS idx_sessions_voter ON sessions(voter_id)",
    "CREATE INDEX IF NOT EXISTS idx_ballots_test ON ballots(is_test, created_at)",
  ];
  await db.batch(statements.map((sql) => db.prepare(sql)));

  const photoColumns = await db.prepare('PRAGMA table_info(nominee_photos)').all();
  const existingPhotoColumns = new Set((photoColumns.results || []).map((column) => column.name));
  if (!existingPhotoColumns.has('library_photo_id')) await db.prepare('ALTER TABLE nominee_photos ADD COLUMN library_photo_id TEXT').run();

  const libraryColumns = await db.prepare('PRAGMA table_info(photo_library)').all();
  const existingLibraryColumns = new Set((libraryColumns.results || []).map((column) => column.name));
  if (!existingLibraryColumns.has('original_mime_type')) await db.prepare('ALTER TABLE photo_library ADD COLUMN original_mime_type TEXT').run();
  if (!existingLibraryColumns.has('original_data_base64')) await db.prepare('ALTER TABLE photo_library ADD COLUMN original_data_base64 TEXT').run();

  const voterColumns = await db.prepare('PRAGMA table_info(voters)').all();
  const existingVoterColumns = new Set((voterColumns.results || []).map((column) => column.name));
  if (!existingVoterColumns.has('identity_name')) await db.prepare('ALTER TABLE voters ADD COLUMN identity_name TEXT').run();
  if (!existingVoterColumns.has('identity_key')) await db.prepare('ALTER TABLE voters ADD COLUMN identity_key TEXT').run();
  if (!existingVoterColumns.has('link_sent')) await db.prepare('ALTER TABLE voters ADD COLUMN link_sent INTEGER NOT NULL DEFAULT 0').run();
  await db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_voters_identity_key ON voters(identity_key) WHERE identity_key IS NOT NULL').run();

  const linkColumns = await db.prepare('PRAGMA table_info(invite_links)').all();
  const existingColumns = new Set((linkColumns.results || []).map((column) => column.name));
  if (!existingColumns.has('token_ciphertext')) await db.prepare('ALTER TABLE invite_links ADD COLUMN token_ciphertext TEXT').run();
  if (!existingColumns.has('token_iv')) await db.prepare('ALTER TABLE invite_links ADD COLUMN token_iv TEXT').run();

  const catalogHash = await digest(JSON.stringify(ballot));
  const defaults = [
    ["title", ballot.title],
    ["closing_date", ballot.closingDate],
    ["closes_at", ballot.closesAt],
    ["is_open", "0"],
    ["test_mode", "0"],
    ["catalog_hash", catalogHash],
    ["catalog_json", JSON.stringify(ballot)],
  ];
  await db.batch(defaults.map(([key, value]) => db.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
  ).bind(key, value)));

  const renameKey = 'renamed_zaha_zokou';
  if (!await db.prepare("SELECT 1 FROM settings WHERE key = ?").bind(renameKey).first()) {
    const { value: previous } = await db.prepare("SELECT value FROM settings WHERE key = 'catalog_json'").first();
    const catalog = JSON.parse(previous);
    for (const category of catalog.categories) for (const nominee of category.nominees) {
      if (participantAlias(nominee.name) === 'zaha zokou') nominee.name = 'Zaha';
    }
    const updated = JSON.stringify(catalog);
    const current = "EXISTS (SELECT 1 FROM settings WHERE key = 'catalog_json' AND value = ?)";
    await db.batch([
      db.prepare(`UPDATE photo_library SET assigned_alias = 'Zaha' WHERE lower(trim(assigned_alias)) = 'zaha zokou' AND ${current}`).bind(previous),
      db.prepare(`UPDATE settings SET value = ? WHERE key = 'catalog_hash' AND ${current}`).bind(await digest(updated), previous),
      db.prepare(`INSERT OR IGNORE INTO settings (key, value) SELECT ?, '1' WHERE ${current}`).bind(renameKey, previous),
      db.prepare("UPDATE settings SET value = ? WHERE key = 'catalog_json' AND value = ?").bind(updated, previous),
    ]);
  }

  // Existing invitations store a copy of the closing date.
  const previousDeadline = "2026-12-01T23:59:59.000Z";
  const migration = "extended_deadline_20261211";
  if (!await db.prepare("SELECT value FROM settings WHERE key = ?").bind(migration).first()) {
    await db.batch([
      db.prepare(`UPDATE invite_links SET expires_at = ? WHERE expires_at = ? AND used = 0
        AND voter_id IN (SELECT id FROM voters WHERE active = 1 AND voted = 0 AND is_test = 0)
        AND (SELECT value FROM settings WHERE key = 'closes_at') = ?`)
        .bind(ballot.closesAt, previousDeadline, previousDeadline),
      db.prepare("UPDATE settings SET value = ? WHERE key = 'closing_date' AND value = '2026-12-01' AND (SELECT value FROM settings WHERE key = 'closes_at') = ?")
        .bind(ballot.closingDate, previousDeadline),
      db.prepare("UPDATE settings SET value = ? WHERE key = 'closes_at' AND value = ?")
        .bind(ballot.closesAt, previousDeadline),
      db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')").bind(migration),
    ]);
  }
  const noonMigration = "official_deadline_20261211_noon";
  if (!await db.prepare("SELECT 1 FROM settings WHERE key = ?").bind(noonMigration).first()) {
    await db.batch([
      db.prepare(`UPDATE invite_links SET expires_at = ? WHERE used = 0
        AND voter_id IN (SELECT id FROM voters WHERE active = 1 AND voted = 0 AND is_test = 0)`).bind(ballot.closesAt),
      db.prepare("UPDATE settings SET value = ? WHERE key = 'closes_at' AND (SELECT value FROM settings WHERE key = 'test_mode') = '0'").bind(ballot.closesAt),
      db.prepare("UPDATE settings SET value = ? WHERE key = 'closing_date'").bind(ballot.closingDate),
      db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, '1')").bind(noonMigration),
    ]);
  }
}

async function getSettings(db) {
  const result = await db.prepare("SELECT key, value FROM settings").all();
  return Object.fromEntries((result.results || []).map(({ key, value }) => [key, value]));
}

function catalogFromSettings(settings) {
  try {
    const catalog = JSON.parse(settings.catalog_json || '');
    if (catalog && Array.isArray(catalog.categories) && catalog.catalogVersion === ballot.catalogVersion) {
      if (!catalog.captainGuillaumeAdded) {
        const captains = catalog.categories.find(category => category.id === "C07");
        if (captains && !captains.nominees.some(nominee => participantAlias(nominee.name) === "guillaume")) {
          captains.nominees.push({ id: "C07-GUILLAUME", name: "Guillaume" });
        }
        catalog.captainGuillaumeAdded = true;
      }
      if (!catalog.belierYouyouAdded) {
        const midfielders = catalog.categories.find(category => category.id === "C03");
        if (midfielders && !midfielders.nominees.some(nominee => participantAlias(nominee.name) === "youyou")) {
          midfielders.nominees.push({ id: "C03-YOUYOU", name: "Youyou" });
        }
        catalog.belierYouyouAdded = true;
      }
      if (!catalog.categories.some(category => category.id === 'C12')) {
        catalog.categories.push(structuredClone(ballot.categories.find(category => category.id === 'C12')));
      }
      return catalog;
    }
  } catch {}
  return ballot;
}
function validateSelections(selections, categories) {
  if (!selections || typeof selections !== "object" || Array.isArray(selections)) return "Le bulletin est incomplet.";
  if (!Object.hasOwn(selections, 'C12') && categories.some(category => category.id === 'C12')) {
    return "Le bulletin comprend maintenant le Fair Play. Actualise la page et choisis un nominé dans cette catégorie.";
  }
  if (Object.keys(selections).length !== categories.length) return "Choisis un nominé dans chaque catégorie.";
  for (const category of categories) {
    if (category.id === BALLON_DOR) {
      if (!validTrio(selections[category.id], category.nominees)) {
        return "Classe trois joueurs différents au Ballon d’Or, puis envoie ton bulletin.";
      }
      continue;
    }
    if (typeof selections[category.id] !== "string" || !category.nominees.some((nominee) => nominee.id === selections[category.id])) {
      return `Le choix de « ${category.title} » est invalide.`;
    }
  }
  return "";
}

async function requireAdmin(request, env, input) {
  const expected = String(env.ADMIN_SECRET || "");
  if (expected.length < 32) return { error: fail(503, "La clé organisateur doit être configurée dans Cloudflare avant le test.") };
  if (!safeEqual(input.adminSecret || "", expected)) return { error: fail(401, "Clé organisateur incorrecte.") };
  return { ok: true };
}

function participantAlias(name) {
  return normalizePersonName(name);
}

function voterIdentityAlias(name, categories) {
  const key = participantAlias(name);
  const knownAliases = new Map([
    ['gaoussou diabagate', 'gaoussou'], ['gaoussou diabate', 'gaoussou'],
    ['blaise loboue', 'blaise'], ['blaise loboué', 'blaise'],
    ['hossane kader', 'kader'],
    ['dodji', 'dodji d.'],
    ['jean-marcel tv', 'tehui'], ['jean martial tehui', 'tehui'],
    ['zaha zokou', 'zaha'],
  ]);
  const alias = knownAliases.get(key);
  if (alias) return alias;
  return participantAlias(nomineeIdentity(name, categories) || name);
}

function withNomineePhotos(categories, rows, gallery) {
  const assignedPhotos = new Map();
  for (const photo of gallery) {
    const alias = participantAlias(photo.assigned_alias);
    if (alias && !assignedPhotos.has(alias)) assignedPhotos.set(alias, photo);
  }
  const photosById = new Map(rows.map(row => [row.nominee_id, row]));
  const photosByAlias = new Map();
  // Use the same first available portrait that the organizer sees for this alias.
  for (const category of categories) {
    for (const nominee of category.nominees) {
      const alias = participantAlias(nominee.name);
      const photo = photosById.get(nominee.id);
      if (alias && photo && !photosByAlias.has(alias)) photosByAlias.set(alias, photo);
    }
  }
  return categories.map(category => ({
    ...category,
    nominees: category.nominees.map(nominee => {
      const alias = participantAlias(nominee.name);
      const assigned = assignedPhotos.get(alias);
      if (assigned) {
        return { ...nominee, photoUrl: '/api/nominee-photo?portrait=' + encodeURIComponent(assigned.id) };
      }
      const photo = photosById.get(nominee.id) || photosByAlias.get(alias);
      const photoUrl = photo
        ? '/api/nominee-photo?id=' + encodeURIComponent(photo.nominee_id) + '&v=' + encodeURIComponent(photo.updated_at)
        : null;
      return { ...nominee, photoUrl };
    }),
  }));
}

async function adminState(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const columns = input.photoMetadataOnly ? "id, source_key, display_name, assigned_alias, created_at"
    : "id, source_key, display_name, mime_type, data_base64, original_mime_type, original_data_base64, assigned_alias, created_at";
  const galleryQuery = db.prepare("SELECT " + columns + " FROM photo_library ORDER BY created_at DESC, id");
  const [testStats, liveStats, linkStats, latestLive, linkRows, photoRows, libraryRows] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS total FROM ballots WHERE is_test = 1').first(),
    db.prepare('SELECT COUNT(*) AS total FROM ballots WHERE is_test = 0').first(),
    db.prepare("SELECT COUNT(*) AS total FROM invite_links l JOIN voters v ON v.id = l.voter_id WHERE v.is_test = 0 AND v.active = 1 AND v.voted = 0 AND l.used = 0 AND l.expires_at > ? AND (SELECT value FROM settings WHERE key = 'is_open') = '1'").bind(new Date().toISOString()).first(),
    db.prepare('SELECT MAX(created_at) AS created_at FROM ballots WHERE is_test = 0').first(),
    db.prepare("SELECT v.id AS id, COALESCE(NULLIF(v.identity_name, ''), v.name) AS name, v.name AS stored_name, v.active AS active, v.voted AS voted, v.link_sent AS link_sent, l.used AS used, l.expires_at AS expires_at, l.created_at AS created_at, l.token_ciphertext AS token_ciphertext, l.token_iv AS token_iv FROM invite_links l JOIN voters v ON v.id = l.voter_id WHERE v.is_test = 0 ORDER BY l.created_at DESC").all(),
    db.prepare('SELECT nominee_id, updated_at FROM nominee_photos').all(),
    galleryQuery.all(),
  ]);
  const now = Date.now();
  const origin = new URL(request.url).origin;
  const categories = withNomineePhotos(catalog.categories, photoRows.results || [], libraryRows.results || []);
  const aliasesMap = new Map();
  for (const category of categories) for (const nominee of category.nominees) {
    const key = participantAlias(nominee.name);
    const record = aliasesMap.get(key) || { key, name: nominee.name, nomineeIds: [], categoryIds: [], photoUrl: null };
    record.nomineeIds.push(nominee.id);
    record.categoryIds.push(category.id);
    if (!record.photoUrl && nominee.photoUrl) record.photoUrl = nominee.photoUrl;
    aliasesMap.set(key, record);
  }
  const participants = [...aliasesMap.values()].map((item) => ({ ...item, categoryIds: [...new Set(item.categoryIds)] }));
  const originalPhotos = photoRows.results || [];
  const originalById = new Map(originalPhotos.map((row) => [row.nominee_id, row]));
  const aliasNames = new Map();
  for (const category of catalog.categories) for (const nominee of category.nominees) {
    const key = participantAlias(nominee.name);
    if (!aliasNames.has(key)) aliasNames.set(key, nominee.name);
  }
  const libraryAliasKeys = new Set((libraryRows.results || []).map((row) => participantAlias(row.assigned_alias)));
  const migratedOriginals = [];
  const migratedKeys = new Set(libraryAliasKeys);
  for (const category of catalog.categories) for (const nominee of category.nominees) {
    const key = participantAlias(nominee.name);
    const original = originalById.get(nominee.id);
    if (!original || migratedKeys.has(key)) continue;
    const id = 'original-' + nominee.id;
    migratedOriginals.push(db.prepare(
      'INSERT OR IGNORE INTO photo_library (id, source_key, display_name, mime_type, data_base64, assigned_alias, created_at) SELECT ?, ?, ?, mime_type, data_base64, ?, updated_at FROM nominee_photos WHERE nominee_id = ?'
    ).bind(id, 'existing-' + nominee.id, 'Photo originale ' + nominee.name, nominee.name, nominee.id));
    migratedKeys.add(key);
  }
  if (migratedOriginals.length) await db.batch(migratedOriginals);
  const refreshedLibrary = migratedOriginals.length
    ? await galleryQuery.all()
    : { results: libraryRows.results || [] };
  const photoLibrary = (refreshedLibrary.results || []).map((row) => ({
    id: row.id, sourceKey: row.source_key, name: row.display_name, assignedAlias: row.assigned_alias,
    createdAt: row.created_at, needsPixelation: false,
    ...(input.photoMetadataOnly ? {} : {
      photoData: 'data:' + row.mime_type + ';base64,' + row.data_base64,
      originalData: 'data:' + (row.original_mime_type || row.mime_type) + ';base64,' + (row.original_data_base64 || row.data_base64),
    }),
  }));
  const assignedParticipants = participants.filter((person) => person.photoUrl).length;
  const officialLinkItems = await Promise.all((linkRows.results || []).map(async (row) => {
    let status = 'available';
    if (Number(row.voted) === 1) status = 'used';
    else if (Number(row.active) !== 1) status = 'disabled';
    else if (Number(row.used) === 1) status = 'used';
    else if (Date.parse(row.expires_at) <= now) status = 'expired';
    else if (settings.is_open !== '1') status = 'closed';
    let url = null;
    if (status === 'available' && row.token_ciphertext && row.token_iv) {
      try {
        const token = await decryptInviteToken(row.token_ciphertext, row.token_iv, String(env.ADMIN_SECRET || ''));
        url = origin + '/#t=' + encodeURIComponent(token);
      } catch { status = 'unrecoverable'; }
    } else if (status === 'available') status = 'unrecoverable';
    return { id: row.id, name: row.name, status, url, expiresAt: row.expires_at, createdAt: row.created_at, linkSent: Number(row.link_sent) === 1 };
  }));
  const nominationCount = categories.reduce((count, category) => count + category.nominees.length, 0);
  return reply({
    ok: true, title: settings.title || catalog.title || ballot.title,
    isOpen: settings.is_open === '1' && Date.parse(settings.closes_at || '') > Date.now(),
    testMode: settings.test_mode === '1', closesAt: settings.closes_at || ballot.closesAt,
    categoryCount: categories.length, nominationCount, categories, participants, photoLibrary,
    participantCount: participants.length, assignedParticipantCount: assignedParticipants,
    remainingPhotoCount: Math.max(0, participants.length - assignedParticipants), pending: catalog.pending || [],
    testBallots: Number(testStats?.total || 0), officialBallots: Number(liveStats?.total || 0),
    officialLinks: Number(linkStats?.total || 0), links: officialLinkItems, lastOfficialBallotAt: latestLive?.created_at || null,
  });
}
async function createTestLink(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const liveActivity = await db.prepare("SELECT (SELECT COUNT(*) FROM ballots WHERE is_test = 0) + (SELECT COUNT(*) FROM voters WHERE is_test = 0 AND active = 1) AS total").first();
  if (Number(liveActivity?.total || 0) > 0) return fail(409, "Des liens officiels existent déjà; le mode test est désactivé.");
  const token = randomToken();
  const tokenHash = await digest(token);
  const voterId = crypto.randomUUID();
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + TEST_LINK_LIFETIME_MS).toISOString();
  const voterName = String(input.name || "Vote test").trim().slice(0, 100) || "Vote test";
  const email = `test-${voterId}@invalid.local`;
  await db.batch([
    db.prepare("INSERT INTO voters (id, name, email, active, voted, is_test, created_at) VALUES (?, ?, ?, 1, 0, 1, ?)")
      .bind(voterId, voterName, email, createdAt),
    db.prepare("INSERT INTO invite_links (token_hash, voter_id, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)")
      .bind(tokenHash, voterId, expiresAt, createdAt),
    db.prepare("INSERT INTO settings (key, value) VALUES ('test_mode', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"),
    db.prepare("INSERT INTO settings (key, value) VALUES ('is_open', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"),
    db.prepare("INSERT INTO settings (key, value) VALUES ('closes_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(expiresAt),
    db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'createTestLink', ?)")
      .bind(crypto.randomUUID(), createdAt, JSON.stringify({ voterId, expiresAt })),
  ]);
  const url = new URL(request.url);
  return reply({ ok: true, testUrl: `${url.origin}/#t=${encodeURIComponent(token)}`, expiresAt });
}

async function createOfficialLinks(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const namedMode = Array.isArray(input.names);
  let requestedNames = [];
  if (namedMode) {
    const seen = new Set();
    requestedNames = input.names.map((value) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 100))
      .filter((name) => {
        const key = participantAlias(name);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    if (!requestedNames.length || requestedNames.length > 1000) return fail(400, 'Ajoute entre 1 et 1 000 noms uniques.');
  }
  let requestedCount = namedMode ? requestedNames.length : Number(input.count ?? 7);
  if (!namedMode && (!Number.isSafeInteger(requestedCount) || requestedCount < 1 || requestedCount > 1000)) {
    return fail(400, 'Choisis entre 1 et 1 000 liens par création.');
  }
  const settings = await getSettings(db);
  const linkIdentityCategories = currentNominations(catalogFromSettings(settings).categories);
  const closesAtMs = Date.parse(settings.test_mode === '1' ? ballot.closesAt : settings.closes_at || ballot.closesAt);
  if (!Number.isFinite(closesAtMs) || closesAtMs <= Date.now()) return fail(409, 'La date de clôture du bulletin est passée ou invalide.');
  const totalExisting = await db.prepare('SELECT COUNT(*) AS total FROM invite_links l JOIN voters v ON v.id = l.voter_id WHERE v.is_test = 0').first();
  const existingCount = Number(totalExisting?.total || 0);
  if (existingCount > 0 && settings.is_open !== '1') return fail(409, 'Le scrutin est fermé. Aucun lien supplémentaire ne peut être activé.');
  if (namedMode) {
    const rosterRows = await db.prepare('SELECT name, identity_name FROM voters WHERE is_test = 0').all();
    const existingNames = new Set((rosterRows.results || []).flatMap((row) => [row.name, row.identity_name]
      .filter(Boolean).map((name) => voterIdentityAlias(String(name).replace(/\s+/g, ' '), linkIdentityCategories))));
    const uniqueIdentities = new Set();
    requestedNames = requestedNames.filter((name) => {
      const identity = voterIdentityAlias(name, linkIdentityCategories);
      if (existingNames.has(identity) || uniqueIdentities.has(identity)) return false;
      uniqueIdentities.add(identity);
      return true;
    });
    if (!requestedNames.length) return reply({ ok: true, expiresAt: new Date(closesAtMs).toISOString(), links: [], skipped: true });
    requestedCount = requestedNames.length;
  }
  const firstNumber = existingCount + 1;
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(closesAtMs).toISOString();
  const links = [];
  for (let index = 0; index < requestedCount; index += 1) {
    const token = randomToken();
    const encrypted = await encryptInviteToken(token, String(env.ADMIN_SECRET || ''));
    links.push({
      token, tokenHash: await digest(token), tokenCiphertext: encrypted.tokenCiphertext, tokenIv: encrypted.tokenIv,
      voterId: crypto.randomUUID(), name: namedMode ? requestedNames[index] : 'Bulletin ' + String(firstNumber + index).padStart(3, '0'),
    });
  }
  for (let start = 0; start < links.length; start += 100) {
    const chunk = links.slice(start, start + 100);
    const inserts = chunk.flatMap((link) => [
      db.prepare('INSERT INTO voters (id, name, email, active, voted, is_test, created_at) VALUES (?, ?, ?, 1, 0, 0, ?)')
        .bind(link.voterId, link.name, 'bulletin-' + link.voterId + '@invalid.local', createdAt),
      db.prepare('INSERT INTO invite_links (token_hash, voter_id, expires_at, used, created_at, token_ciphertext, token_iv) VALUES (?, ?, ?, 0, ?, ?, ?)')
        .bind(link.tokenHash, link.voterId, expiresAt, createdAt, link.tokenCiphertext, link.tokenIv),
    ]);
    await db.batch(inserts);
  }
  await db.batch([
    db.prepare("INSERT INTO settings (key, value) VALUES ('test_mode', '0') ON CONFLICT(key) DO UPDATE SET value = '0'"),
    db.prepare("INSERT INTO settings (key, value) VALUES ('is_open', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"),
    db.prepare("INSERT INTO settings (key, value) VALUES ('closes_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(expiresAt),
    db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'addOfficialLinks', ?)")
      .bind(crypto.randomUUID(), createdAt, JSON.stringify({ count: links.length, expiresAt })),
  ]);
  const origin = new URL(request.url).origin;
  return reply({ ok: true, expiresAt, links: links.map((link) => ({ id: link.voterId, name: link.name, url: origin + '/#t=' + encodeURIComponent(link.token) })) });
}

async function adminSetOfficialLinkSent(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const id = String(input.linkId || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(400, 'Ce lien est invalide.');
  const sent = input.sent === true || input.sent === 1 || input.sent === '1';
  const result = await db.prepare('UPDATE voters SET link_sent = ? WHERE id = ? AND is_test = 0').bind(sent ? 1 : 0, id).run();
  if (!result.meta?.changes) return fail(404, 'Ce lien nominatif est introuvable.');
  await db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'setOfficialLinkSent', ?)")
    .bind(crypto.randomUUID(), new Date().toISOString(), JSON.stringify({ voterId: id, sent })).run();
  return reply({ ok: true, sent });
}

async function disableOfficialLink(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const id = String(input.linkId || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(400, 'Ce lien est invalide.');
  const createdAt = new Date().toISOString();
  const result = await db.batch([
    db.prepare('UPDATE voters SET active = 0 WHERE id = ? AND is_test = 0 AND active = 1 AND voted = 0').bind(id),
    db.prepare('UPDATE invite_links SET used = 1 WHERE voter_id = ? AND used = 0 AND EXISTS (SELECT 1 FROM voters WHERE id = ? AND active = 0 AND voted = 0)').bind(id, id),
    db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) SELECT ?, ?, 'disableOfficialLink', ? WHERE EXISTS (SELECT 1 FROM voters WHERE id = ? AND active = 0 AND voted = 0)")
      .bind(crypto.randomUUID(), createdAt, JSON.stringify({ voterId: id }), id),
  ]);
  if (!result[0]?.meta?.changes) return fail(409, 'Ce lien n’est plus disponible ou a déjà été utilisé.');
  return reply({ ok: true });
}
async function adminUpdateNomineeName(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const categoryId = String(input.categoryId || '');
  const nomineeId = String(input.nomineeId || '');
  const name = String(input.name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 80) return fail(400, 'Le nom doit contenir entre 1 et 80 caractères.');
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const category = catalog.categories.find((item) => item.id === categoryId);
  const nominee = category?.nominees.find((item) => item.id === nomineeId);
  if (!nominee) return fail(404, 'Ce nominé n’existe pas dans cette catégorie.');
  nominee.name = name;
  const catalogJson = JSON.stringify(catalog);
  const catalogHash = await digest(catalogJson);
  await db.batch([
    db.prepare("UPDATE settings SET value = ? WHERE key = 'catalog_json'").bind(catalogJson),
    db.prepare("UPDATE settings SET value = ? WHERE key = 'catalog_hash'").bind(catalogHash),
    db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'renameNominee', ?)").bind(crypto.randomUUID(), new Date().toISOString(), JSON.stringify({ categoryId, nomineeId, name })),
  ]);
  return reply({ ok: true, nomineeId, name });
}


async function adminAddPhoto(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const dataUrl = String(input.photoData || '');
  const match = dataUrl.match(/^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (input.originalData && input.originalData !== dataUrl) {
    return fail(409, 'Actualise la page admin pour importer le portrait en haute définition.');
  }
  if (!match || match[2].length > 900000) return fail(400, 'Image invalide ou trop volumineuse.');
  const id = String(input.photoId || crypto.randomUUID()).slice(0, 80);
  const sourceKey = input.sourceKey ? String(input.sourceKey).slice(0, 120) : null;
  const displayName = String(input.name || 'Portrait ajouté').slice(0, 120);
  const createdAt = new Date().toISOString();
  await db.prepare('INSERT OR IGNORE INTO photo_library (id, source_key, display_name, mime_type, data_base64, original_mime_type, original_data_base64, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, sourceKey, displayName, match[1], match[2], null, null, createdAt).run();
  return reply({ ok: true, id, sourceKey });
}


async function adminGetLibraryPhoto(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const photo = await db.prepare("SELECT mime_type, data_base64 FROM photo_library WHERE id = ?")
    .bind(String(input.photoId || "")).first();
  if (!photo) return fail(404, "Cette photo n’est plus dans la galerie.");
  return reply({ ok: true, photoData: "data:" + photo.mime_type + ";base64," + photo.data_base64 });
}

async function adminDeletePhoto(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const photoId = String(input.photoId || '');
  const photo = await db.prepare('SELECT id, assigned_alias FROM photo_library WHERE id = ?').bind(photoId).first();
  if (!photo) return fail(404, 'Cette photo n’est plus dans la galerie.');
  const writes = [];
  if (photo.assigned_alias) {
    const settings = await getSettings(db);
    const catalog = catalogFromSettings(settings);
    const normalize = participantAlias;
    for (const category of catalog.categories) for (const nominee of category.nominees) {
      if (normalize(nominee.name) === normalize(photo.assigned_alias)) {
        writes.push(db.prepare('DELETE FROM nominee_photos WHERE nominee_id = ?').bind(nominee.id));
      }
    }
  }
  writes.push(db.prepare('DELETE FROM nominee_photos WHERE library_photo_id = ?').bind(photoId));
  writes.push(db.prepare('DELETE FROM photo_library WHERE id = ?').bind(photoId));
  writes.push(db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'deletePhoto', ?)")
    .bind(crypto.randomUUID(), new Date().toISOString(), JSON.stringify({ photoId, assignedAlias: photo.assigned_alias || null })));
  await db.batch(writes);
  return reply({ ok: true, photoId });
}

async function adminDeleteAllPhotos(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const photoRows = await db.prepare('SELECT id, assigned_alias FROM photo_library').all();
  const photos = photoRows.results || [];
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const normalize = participantAlias;
  const aliases = new Set(photos.map((photo) => normalize(photo.assigned_alias)).filter(Boolean));
  const nomineeIds = new Set();
  for (const category of catalog.categories) for (const nominee of category.nominees) {
    if (aliases.has(normalize(nominee.name))) nomineeIds.add(nominee.id);
  }
  const writes = [
    ...[...nomineeIds].map((id) => db.prepare('DELETE FROM nominee_photos WHERE nominee_id = ?').bind(id)),
    db.prepare('DELETE FROM nominee_photos WHERE library_photo_id IS NOT NULL'),
    db.prepare('DELETE FROM photo_library'),
    db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'deleteAllPhotos', ?)")
      .bind(crypto.randomUUID(), new Date().toISOString(), JSON.stringify({ count: photos.length })),
  ];
  await db.batch(writes);
  return reply({ ok: true, deletedCount: photos.length });
}


async function adminUnassignPhotoFromAlias(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const photoId = String(input.photoId || '');
  const photo = await db.prepare('SELECT id, assigned_alias FROM photo_library WHERE id = ?').bind(photoId).first();
  if (!photo) return fail(404, 'Cette photo n’est plus dans la galerie.');
  if (!photo.assigned_alias) return reply({ ok: true, photoId, unassigned: true });
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const normalize = participantAlias;
  const writes = [db.prepare('DELETE FROM nominee_photos WHERE library_photo_id = ?').bind(photoId)];
  for (const category of catalog.categories) for (const nominee of category.nominees) {
    if (normalize(nominee.name) === normalize(photo.assigned_alias)) {
      writes.push(db.prepare('DELETE FROM nominee_photos WHERE nominee_id = ?').bind(nominee.id));
    }
  }
  writes.push(db.prepare('UPDATE photo_library SET assigned_alias = NULL WHERE id = ?').bind(photoId));
  writes.push(db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'unassignPhotoFromAlias', ?)")
    .bind(crypto.randomUUID(), new Date().toISOString(), JSON.stringify({ photoId, aliasName: photo.assigned_alias })));
  await db.batch(writes);
  return reply({ ok: true, photoId, aliasName: photo.assigned_alias });
}

async function adminRenameAlias(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const oldAlias = String(input.oldAlias || '').trim();
  const name = String(input.name || '').trim().replace(/\s+/g, ' ');
  if (!oldAlias || !name || name.length > 80) return fail(400, 'Saisis un alias valide (1 à 80 caractères).');
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const normalize = participantAlias;
  let changed = 0;
  for (const category of catalog.categories) for (const nominee of category.nominees) {
    if (normalize(nominee.name) === normalize(oldAlias)) { nominee.name = name; changed++; }
  }
  if (!changed) return fail(404, 'Cet alias n’existe plus dans le catalogue.');
  const catalogJson = JSON.stringify(catalog);
  const catalogHash = await digest(catalogJson);
  const assigned = await db.prepare('SELECT id, assigned_alias FROM photo_library WHERE assigned_alias IS NOT NULL').all();
  const renamedPhotos = (assigned.results || []).filter(photo => normalize(photo.assigned_alias) === normalize(oldAlias));
  await db.batch([
    ...renamedPhotos.map(photo => db.prepare('UPDATE photo_library SET assigned_alias = ? WHERE id = ?').bind(name, photo.id)),
    db.prepare("UPDATE settings SET value = ? WHERE key = 'catalog_json'").bind(catalogJson),
    db.prepare("UPDATE settings SET value = ? WHERE key = 'catalog_hash'").bind(catalogHash),
    db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'renameAlias', ?)").bind(crypto.randomUUID(), new Date().toISOString(), JSON.stringify({ oldAlias, name, changed })),
  ]);
  return reply({ ok: true, name, changed });
}

async function adminAssignPhotoToAlias(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const photoId = String(input.photoId || '');
  const aliasName = String(input.aliasName || '').trim();
  const photo = await db.prepare('SELECT id, assigned_alias FROM photo_library WHERE id = ?').bind(photoId).first();
  if (!photo) return fail(404, 'La photo sélectionnée n’est plus disponible.');
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const normalize = participantAlias;
  const nominees = catalog.categories.flatMap((category) => category.nominees
    .filter((nominee) => normalize(nominee.name) === normalize(aliasName))
    .map((nominee) => ({ ...nominee, categoryId: category.id })));
  if (!nominees.length) return fail(404, 'Cet alias n’existe plus dans le catalogue.');
  const updatedAt = new Date().toISOString();
  const writes = [];
  if (photo.assigned_alias && normalize(photo.assigned_alias) !== normalize(nominees[0].name)) {
    writes.push(db.prepare('DELETE FROM nominee_photos WHERE library_photo_id = ?').bind(photoId));
    for (const category of catalog.categories) for (const oldNominee of category.nominees) {
      if (normalize(oldNominee.name) === normalize(photo.assigned_alias)) {
        writes.push(db.prepare('DELETE FROM nominee_photos WHERE nominee_id = ?').bind(oldNominee.id));
      }
    }
  }
  const assigned = await db.prepare('SELECT id, assigned_alias FROM photo_library WHERE assigned_alias IS NOT NULL').all();
  for (const existing of assigned.results || []) {
    if (existing.id !== photoId && normalize(existing.assigned_alias) === normalize(aliasName)) {
      writes.push(db.prepare('UPDATE photo_library SET assigned_alias = NULL WHERE id = ?').bind(existing.id));
    }
  }
  const upsertSql = 'INSERT INTO nominee_photos (nominee_id, category_id, mime_type, data_base64, updated_at, library_photo_id) SELECT ?, ?, mime_type, data_base64, ?, id FROM photo_library WHERE id = ? ON CONFLICT(nominee_id) DO UPDATE SET category_id = excluded.category_id, mime_type = excluded.mime_type, data_base64 = excluded.data_base64, updated_at = excluded.updated_at, library_photo_id = excluded.library_photo_id';
  writes.push(...nominees.map((nominee) => db.prepare(upsertSql).bind(nominee.id, nominee.categoryId, updatedAt, photoId)));
  writes.push(db.prepare('UPDATE photo_library SET assigned_alias = ? WHERE id = ?').bind(nominees[0].name, photoId));
  writes.push(db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'assignPhotoToAlias', ?)").bind(crypto.randomUUID(), updatedAt, JSON.stringify({ photoId, aliasName: nominees[0].name, nominations: nominees.length })));
  await db.batch(writes);
  return reply({ ok: true, aliasName: nominees[0].name, nominations: nominees.length });
}

async function adminSetNomineePhoto(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const categoryId = String(input.categoryId || '');
  const nomineeId = String(input.nomineeId || '');
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const category = catalog.categories.find((item) => item.id === categoryId);
  if (!category?.nominees.some((item) => item.id === nomineeId)) return fail(404, 'Ce nominé n’existe pas dans cette catégorie.');
  const dataUrl = String(input.photoData || '');
  const match = dataUrl.match(/^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || match[2].length > 1300000) return fail(400, 'Image invalide ou trop volumineuse. Choisis une image de moins de 1 Mo.');
  const encoded = match[2];
  const updatedAt = new Date().toISOString();
  await db.batch([
    db.prepare('INSERT INTO nominee_photos (nominee_id, category_id, mime_type, data_base64, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(nominee_id) DO UPDATE SET category_id = excluded.category_id, mime_type = excluded.mime_type, data_base64 = excluded.data_base64, updated_at = excluded.updated_at').bind(nomineeId, categoryId, match[1], encoded, updatedAt),
    db.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'setNomineePhoto', ?)").bind(crypto.randomUUID(), updatedAt, JSON.stringify({ categoryId, nomineeId })),
  ]);
  return reply({ ok: true, nomineeId, updatedAt, photoUrl: '/api/nominee-photo?id=' + encodeURIComponent(nomineeId) + '&v=' + encodeURIComponent(updatedAt) });
}
async function adminResults(db, env, input, request) {
  const auth = await requireAdmin(request, env, input);
  if (auth.error) return auth.error;
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const rows = await db.prepare('SELECT answers_json FROM ballots WHERE is_test = 0').all();
  const ranked = catalog.categories.find(category => category.id === BALLON_DOR);
  const counts = new Map(catalog.categories.map(category => [category.id,
    new Map(category.nominees.map(nominee => [nominee.id, {
      ...nominee, votes: 0, points: 0, places: [0, 0, 0], singleChoices: 0,
    }]))
  ]));
  let singleChoiceBallots = 0;
  for (const row of rows.results || []) {
    let selections;
    try { selections = JSON.parse(row.answers_json); } catch { continue; }
    for (const [id, choice] of Object.entries(selections || {})) {
      const nominees = counts.get(id);
      if (!nominees) continue;
      if (id !== BALLON_DOR) {
        const nominee = nominees.get(choice);
        if (nominee) nominee.votes++;
      } else if (validTrio(choice, ranked.nominees)) {
        choice.forEach((nomineeId, index) => {
          const nominee = nominees.get(nomineeId);
          nominee.votes++;
          nominee.places[index]++;
          nominee.points += POINTS[index];
        });
      } else if (nominees.has(choice)) {
        nominees.get(choice).singleChoices++;
        singleChoiceBallots++;
      }
    }
  }
  return reply({
    ok: true, totalBallots: (rows.results || []).length, singleChoiceBallots,
    categories: catalog.categories.map(category => {
      const nominees = Array.from(counts.get(category.id).values());
      if (category.id === BALLON_DOR) nominees.sort((a, b) => b.points - a.points);
      return { id: category.id, title: category.title, nominees };
    }),
  });
}
function nomineeIdentity(value, categories) {
  const key = participantAlias(String(value || '').replace(/\s+/g, ' '));
  if (!key || key.length > 100) return '';
  for (const category of categories) {
    const nominee = category.nominees.find(candidate => participantAlias(candidate.name) === key);
    if (nominee) return nominee.name.trim().replace(/\s+/g, ' ');
  }
  return '';
}

async function assignVoterIdentity(db, voterId, proposedName, categories) {
  const existing = await db.prepare('SELECT name, identity_name, identity_key FROM voters WHERE id = ? AND is_test = 0').bind(voterId).first();
  if (!existing) return { error: fail(404, 'Ce lien de vote est introuvable.') };
  const linkedName = String(existing.name || '').trim().replace(/\s+/g, ' ');
  const isGenericLink = /^Bulletin \d+$/i.test(linkedName);
  const roster = await db.prepare("SELECT COALESCE(NULLIF(identity_name, ''), name) AS name FROM voters WHERE is_test = 0 AND active = 1 AND COALESCE(NULLIF(identity_name, ''), name) <> '' AND (identity_name IS NOT NULL OR name NOT GLOB 'Bulletin [0-9]*')").all();
  const rosterNames = [
    ...(roster.results || []).map((row) => String(row.name || '').trim().replace(/\s+/g, ' ')),
    ...currentNominations(categories).flatMap((category) => category.nominees.map((nominee) => String(nominee.name || '').trim().replace(/\s+/g, ' '))),
  ];
  const identityName = rosterNames
    .find((name) => participantAlias(name) === participantAlias(proposedName));
  if (!identityName || (!isGenericLink && participantAlias(identityName) !== participantAlias(linkedName))) {
    return { error: fail(400, 'Choisis le nom associé à ce lien personnel.') };
  }
  const identityKey = voterIdentityAlias(identityName, categories);
  if (existing.identity_key) {
    if (existing.identity_key === identityKey) return { identityName, identityKey };
    const storedIdentityKey = voterIdentityAlias(existing.identity_name || linkedName, categories);
    if (storedIdentityKey !== identityKey) return { error: fail(409, 'Ce lien est déjà associé à un autre nom.') };
    if (await hasDuplicateVoterIdentity(db, voterId, identityKey, categories, 0)) {
      return { error: fail(409, 'Ce nom est déjà associé à un autre bulletin. Vérifie ton nom auprès de l’organisateur.') };
    }
    try {
      const migrated = await db.prepare('UPDATE voters SET identity_key = ? WHERE id = ? AND identity_key = ?')
        .bind(identityKey, voterId, existing.identity_key).run();
      if (migrated.meta?.changes) return { identityName, identityKey };
    } catch (error) {
      if (/unique constraint/i.test(error?.message || '')) return { error: fail(409, 'Ce nom est déjà associé à un autre bulletin. Vérifie ton nom auprès de l’organisateur.') };
      throw error;
    }
    const current = await db.prepare('SELECT identity_name, identity_key FROM voters WHERE id = ?').bind(voterId).first();
    if (current?.identity_key === identityKey) return { identityName: current.identity_name, identityKey };
    return { error: fail(409, 'Ce lien est déjà associé à un autre nom.') };
  }
  if (await hasDuplicateVoterIdentity(db, voterId, identityKey, categories, 0)) {
    return { error: fail(409, 'Ce nom est déjà associé à un autre bulletin. Vérifie ton nom auprès de l’organisateur.') };
  }
  try {
    const result = await db.prepare('UPDATE voters SET identity_name = ?, identity_key = ? WHERE id = ? AND identity_key IS NULL')
      .bind(identityName, identityKey, voterId).run();
    if (result.meta?.changes) return { identityName, identityKey };
  } catch (error) {
    if (/unique constraint/i.test(error?.message || '')) return { error: fail(409, 'Ce nom est déjà associé à un autre bulletin. Vérifie ton nom auprès de l’organisateur.') };
    throw error;
  }
  const current = await db.prepare('SELECT identity_name, identity_key FROM voters WHERE id = ?').bind(voterId).first();
  if (current?.identity_key === identityKey) return { identityName: current.identity_name, identityKey };
  return { error: fail(409, 'Ce lien est déjà associé à un autre nom.') };
}

async function hasDuplicateVoterIdentity(db, voterId, identityKey, categories, isTest) {
  const rows = await db.prepare(`SELECT id, identity_name FROM voters
    WHERE id <> ? AND is_test = ? AND active = 1 AND identity_name IS NOT NULL AND identity_name <> ''`).bind(voterId, Number(isTest)).all();
  return (rows.results || []).some((row) => voterIdentityAlias(row.identity_name, categories) === identityKey);
}

async function voterChoices(db, input) {
  const token = String(input.token || '');
  const session = String(input.session || '');
  let voterId = '';
  if (token && /^[a-f0-9]{64}$/i.test(token)) {
    const tokenHash = await digest(token);
    const row = await db.prepare(`SELECT v.id, v.identity_name, v.identity_key, v.active, v.voted, v.is_test,
      l.used, l.expires_at FROM invite_links l JOIN voters v ON v.id=l.voter_id WHERE l.token_hash=?`).bind(tokenHash).first();
    if (!row || row.active !== 1 || row.voted === 1 || row.used === 1 || Date.parse(row.expires_at) <= Date.now()) return fail(410, 'Ce lien a expiré ou a déjà servi à voter.');
    voterId = row.id;
  } else if (/^[a-f0-9]{64}$/i.test(session)) {
    const hash = await digest(session);
    const row = await db.prepare(`SELECT v.id, v.identity_name, v.identity_key, v.active, v.voted, v.is_test,
      s.expires_at AS session_expires, s.used AS session_used, l.expires_at AS link_expires, l.used AS link_used
      FROM sessions s JOIN invite_links l ON l.token_hash=s.link_hash JOIN voters v ON v.id=s.voter_id
      WHERE s.session_hash=?`).bind(hash).first();
    if (!row || row.active !== 1 || row.voted === 1 || row.session_used === 1 || row.link_used === 1 ||
      Date.parse(row.session_expires) <= Date.now() || Date.parse(row.link_expires) <= Date.now()) return fail(410, 'Cette session a expiré.');
    voterId = row.id;
  } else return fail(401, 'Ouvre ton lien personnel pour choisir ton nom.');
  const settings = await getSettings(db);
  if (settings.is_open !== '1' || Date.parse(settings.closes_at || '') <= Date.now()) return fail(410, 'La période du scrutin est terminée.');
  const catalog = catalogFromSettings(settings);
  const nameRows = await db.prepare(`SELECT DISTINCT COALESCE(NULLIF(identity_name, ''), name) AS name FROM voters
    WHERE is_test = 0 AND active = 1 AND COALESCE(NULLIF(identity_name, ''), name) <> ''
      AND (identity_name IS NOT NULL OR name NOT GLOB 'Bulletin [0-9]*')
    ORDER BY name COLLATE NOCASE`).all();
  const namesByIdentity = new Map();
  const eligibleNames = [
    ...(nameRows.results || []).map((row) => row.name),
    ...currentNominations(catalog.categories).flatMap((category) => category.nominees.map((nominee) => nominee.name)),
  ];
  for (const value of eligibleNames) {
    const name = String(value || '').trim().replace(/\s+/g, ' ');
    const key = participantAlias(name);
    if (key && !namesByIdentity.has(key)) namesByIdentity.set(key, name);
  }
  const names = [...namesByIdentity.values()];
  const current = await db.prepare('SELECT identity_name FROM voters WHERE id = ?').bind(voterId).first();
  return reply({ ok: true, names, identityName: current?.identity_name || '' });
}

async function claimInvite(db, input) {
  const token = String(input.token || "");
  if (!/^[a-f0-9]{64}$/i.test(token)) return fail(401, "Lien invalide ou expiré.");
  const tokenHash = await digest(token);
  const row = await db.prepare(`
    SELECT l.token_hash, l.expires_at, l.used, v.id AS voter_id, v.voted, v.active, v.is_test
    FROM invite_links l JOIN voters v ON v.id = l.voter_id
    WHERE l.token_hash = ?
  `).bind(tokenHash).first();
  const settings = await getSettings(db);
  if (!row || row.active !== 1 || row.voted === 1 || row.used === 1
      || Date.parse(row.expires_at) <= Date.now()
      || settings.test_mode !== String(row.is_test)
      || settings.is_open !== "1" || Date.parse(settings.closes_at || "") <= Date.now()) {
    return fail(410, "Ce lien a expiré ou a déjà servi à voter.");
  }
  const catalog = catalogFromSettings(settings);
  const identity = await assignVoterIdentity(db, row.voter_id, input.voterName, catalog.categories);
  if (identity.error) return identity.error;

  const session = randomToken();
  const sessionHash = await digest(session);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS).toISOString();
  const created = await db.prepare(`
    INSERT INTO sessions (session_hash, voter_id, link_hash, expires_at, used, created_at)
    SELECT ?, ?, ?, ?, 0, ?
    WHERE EXISTS (
      SELECT 1 FROM invite_links l JOIN voters v ON v.id = l.voter_id
      WHERE l.token_hash = ? AND l.used = 0 AND l.expires_at > ? AND v.voted = 0 AND v.active = 1 AND v.is_test = ?
        AND v.identity_key = ?
    )
  `).bind(sessionHash, row.voter_id, tokenHash, expiresAt, now, tokenHash, now, Number(row.is_test), identity.identityKey).run();
  if (!created.meta?.changes) return fail(410, "Ce lien a expiré ou a déjà servi à voter.");
  return reply({ ok: true, session, voterName: identity.identityName, expiresAt });
}

async function setVoterIdentity(db, input) {
  const sessionHash = await digest(String(input.session || ''));
  const row = await db.prepare(`SELECT v.id, v.active, v.voted, v.is_test, s.used AS session_used, s.expires_at AS session_expires,
    l.used AS link_used, l.expires_at AS link_expires
    FROM sessions s JOIN invite_links l ON l.token_hash=s.link_hash JOIN voters v ON v.id=s.voter_id
    WHERE s.session_hash=?`).bind(sessionHash).first();
  const settings = await getSettings(db);
  if (!row || row.active !== 1 || row.voted === 1 || row.session_used === 1 || row.link_used === 1
    || Date.parse(row.session_expires) <= Date.now() || Date.parse(row.link_expires) <= Date.now()
    || settings.test_mode !== String(row.is_test) || settings.is_open !== '1' || Date.parse(settings.closes_at || '') <= Date.now()) {
    return fail(410, 'Ce lien a expiré ou a déjà servi à voter.');
  }
  const identity = await assignVoterIdentity(db, row.id, input.voterName, catalogFromSettings(settings).categories);
  if (identity.error) return identity.error;
  return reply({ok:true, voterName:identity.identityName});
}

async function getBallot(db, input) {
  const sessionHash = await digest(String(input.session || ''));
  const row = await db.prepare(`
    SELECT s.expires_at AS session_expires, s.used AS session_used,
      l.expires_at AS link_expires, l.used AS link_used, v.voted, v.active, v.is_test, v.identity_name
    FROM sessions s JOIN invite_links l ON l.token_hash = s.link_hash
    JOIN voters v ON v.id = s.voter_id WHERE s.session_hash = ?
  `).bind(sessionHash).first();
  const settings = await getSettings(db);
  if (!row || row.active !== 1 || row.voted === 1 || row.link_used === 1 || row.session_used === 1
      || Date.parse(row.session_expires) <= Date.now() || Date.parse(row.link_expires) <= Date.now()) {
    return fail(401, 'La session de vote a expiré. Ouvre à nouveau ton lien personnel.');
  }
  if (settings.test_mode !== String(row.is_test) || settings.is_open !== '1' || Date.parse(settings.closes_at || '') <= Date.now()) {
    return fail(410, 'La période du scrutin est terminée.');
  }
  const catalog = catalogFromSettings(settings);
  const [photoRows, libraryRows] = await Promise.all([
    db.prepare('SELECT nominee_id, updated_at FROM nominee_photos').all(),
    db.prepare('SELECT id, assigned_alias FROM photo_library WHERE assigned_alias IS NOT NULL ORDER BY created_at DESC, id').all(),
  ]);
  const categories = withNomineePhotos(catalog.categories, photoRows.results || [], libraryRows.results || []);
  return reply({ ok: true, title: settings.title || catalog.title || ballot.title, closesAt: settings.closes_at, categories: currentNominations(categories), players: roster(categories), voterName: row.identity_name || "", serverTime: Date.now() });
}
async function submitBallot(db, input) {
  const sessionToken = String(input.session || "");
  if (!/^[a-f0-9]{64}$/i.test(sessionToken)) return fail(401, "La session de vote a expiré.");
  const sessionHash = await digest(sessionToken);
  const sessionInfo = await db.prepare(`
    SELECT v.id AS voter_id, v.is_test, v.identity_name, v.identity_key FROM sessions s
    JOIN invite_links l ON l.token_hash = s.link_hash
    JOIN voters v ON v.id = s.voter_id
    WHERE s.session_hash = ?
  `).bind(sessionHash).first();
  if (!sessionInfo) return fail(401, "La session de vote a expiré.");
  const isTest = Number(sessionInfo.is_test);
  const settings = await getSettings(db);
  if (settings.test_mode !== String(isTest) || settings.is_open !== "1" || Date.parse(settings.closes_at || "") <= Date.now()) {
    return fail(410, "La période du scrutin est terminée.");
  }
  const catalog = catalogFromSettings(settings);
  const votingCategories = currentNominations(catalog.categories);
  const voterIdentityKey = voterIdentityAlias(sessionInfo.identity_name, votingCategories);
  if (!sessionInfo.identity_key || !voterIdentityKey) return fail(400, "Choisis ton nom avant de voter.");
  if (await hasDuplicateVoterIdentity(db, sessionInfo.voter_id, voterIdentityKey, votingCategories, isTest)) {
    return fail(409, 'Ce nom est déjà associé à un autre bulletin. Vérifie ton nom auprès de l’organisateur.');
  }
  if (sessionInfo.identity_key !== voterIdentityKey) {
    await db.prepare('UPDATE voters SET identity_key = ? WHERE id = ?').bind(voterIdentityKey, sessionInfo.voter_id).run();
  }
  const selectionError = validateSelections(input.selections, votingCategories);
  if (selectionError) return fail(400, selectionError);
  for (const category of votingCategories) {
    const self = category.nominees.find(nominee => voterIdentityAlias(nominee.name, votingCategories) === voterIdentityKey);
    if (!self) continue;
    const choice = input.selections[category.id];
    if (category.id === BALLON_DOR ? choice.includes(self.id) : choice === self.id) {
      return fail(400, 'Tu ne peux pas voter pour ton propre nom.');
    }
  }
  const team = input.lineup;
  if (team != null && !validLineup(team, roster(catalog.categories).filter(player => voterIdentityAlias(player.name, votingCategories) !== voterIdentityKey))) return fail(400, "Choisis dix joueurs de champ différents. Le gardien est facultatif.");
  const ballotId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const catalogHash = await digest(JSON.stringify(catalog));
  const auditAction = isTest ? "submitTestBallot" : "submitOfficialBallot";
  const result = await db.batch([
    db.prepare(`
      INSERT OR IGNORE INTO ballots (ballot_id, voter_id, created_at, catalog_hash, answers_json, is_test)
      SELECT ?, v.id, ?, ?, ?, v.is_test
      FROM sessions s JOIN invite_links l ON l.token_hash = s.link_hash JOIN voters v ON v.id = s.voter_id
      WHERE s.session_hash = ? AND s.used = 0 AND s.expires_at > ?
        AND l.used = 0 AND l.expires_at > ? AND v.active = 1 AND v.voted = 0
        AND v.is_test = ?
        AND (SELECT value FROM settings WHERE key = 'test_mode') = ?
        AND (SELECT value FROM settings WHERE key = 'is_open') = '1'
        AND (SELECT value FROM settings WHERE key = 'closes_at') > ?
    `).bind(ballotId, createdAt, catalogHash, JSON.stringify(input.selections), sessionHash, createdAt, createdAt, isTest, String(isTest), createdAt),
    ...(team ? [db.prepare("INSERT INTO lineup_votes (ballot_id, formation, ids) SELECT ballot_id, ?, ? FROM ballots WHERE ballot_id = ?").bind(team.formation, JSON.stringify(team.ids), ballotId)] : []),
    db.prepare("UPDATE voters SET voted = 1 WHERE id = (SELECT voter_id FROM ballots WHERE ballot_id = ?) AND voted = 0").bind(ballotId),
    db.prepare("UPDATE invite_links SET used = 1 WHERE token_hash = (SELECT link_hash FROM sessions WHERE session_hash = ?) AND EXISTS (SELECT 1 FROM ballots WHERE ballot_id = ?)").bind(sessionHash, ballotId),
    db.prepare("UPDATE sessions SET used = 1 WHERE session_hash = ? AND EXISTS (SELECT 1 FROM ballots WHERE ballot_id = ?)").bind(sessionHash, ballotId),
    db.prepare(`INSERT INTO audit (event_id, created_at, action, details_json) SELECT ?, ?, '${auditAction}', ? WHERE EXISTS (SELECT 1 FROM ballots WHERE ballot_id = ?)`)
      .bind(crypto.randomUUID(), createdAt, JSON.stringify({ ballotId, catalogHash }), ballotId),
  ]);
  if (!result[0]?.meta?.changes) return fail(409, "Ce lien a déjà servi à voter ou le scrutin est fermé.");
  return reply({ ok: true, receipt: ballotId });
}

async function publicLineup(db) {
  const settings = await getSettings(db);
  const catalog = catalogFromSettings(settings);
  const [photos, gallery, totals] = await Promise.all([
    db.prepare('SELECT nominee_id, updated_at FROM nominee_photos').all(),
    db.prepare('SELECT id, assigned_alias FROM photo_library WHERE assigned_alias IS NOT NULL ORDER BY created_at DESC, id').all(),
    db.prepare(`SELECT t.formation, j.key AS slot, j.value AS player, COUNT(*) AS votes
      FROM lineup_votes t JOIN ballots b ON b.ballot_id=t.ballot_id, json_each(t.ids) j
      WHERE b.is_test=0 GROUP BY t.formation, j.key, j.value`).all()
  ]);
  const players = roster(withNomineePhotos(catalog.categories, photos.results, gallery.results));
  const votesByFormation = Object.fromEntries(Object.keys(formations).map(shape => [shape,0]));
  const counts = new Map();
  for (const {formation, slot, player, votes} of totals.results) {
    if (slot === 0) votesByFormation[formation] += votes;
    if (!player) continue; // A vacant keeper counts for the formation only.
    const lines = formations[formation];
    let index = slot;
    const role = lines.findIndex(line => {
      if (index < line.length) return true;
      index -= line.length;
      return false;
    });
    if (!counts.has(player)) counts.set(player, [0,0,0,0]);
    counts.get(player)[role] += votes;
  }
  const formation = Object.keys(formations).sort((a,b)=>votesByFormation[b]-votesByFormation[a])[0];
  return reply({ok:true,formation,lines:collective(counts,players,formation),total:Object.values(votesByFormation).reduce((a,b)=>a+b,0),
    closed:settings.is_open !== '1' || Date.parse(settings.closes_at) <= Date.now(), closesAt:settings.closes_at});
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return fail(403, "Origine de requête refusée.");
  if (!env.DB) return fail(503, "La base D1 n’est pas reliée au site.");

  let input;
  try {
    const body = await request.text();
    if (body.length > 1400000) return fail(413, "Image trop volumineuse. Réduis sa taille puis réessaie.");
    input = JSON.parse(body || "{}");
  } catch {
    return fail(400, "Requête illisible.");
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail(400, "Requête invalide.");

  try {
    if (input.action === "adminGetLibraryPhoto") return await adminGetLibraryPhoto(env.DB, env, input, request);
    if (input.action === "publicLineup") {
      try {
        return await publicLineup(env.DB);
      } catch (error) {
        if (!/no such table/i.test(error.message || "")) throw error;
        await ensureSchema(env.DB);
        return await publicLineup(env.DB);
      }
    }
    await ensureSchema(env.DB);
    switch (String(input.action || "")) {
      case "getVoterNames": return await voterChoices(env.DB, input);
      case "setVoterIdentity": return await setVoterIdentity(env.DB, input);
      case "claimInvite": return await claimInvite(env.DB, input);
      case "getBallot": return await getBallot(env.DB, input);
      case "submitBallot": return await submitBallot(env.DB, input);
      case "adminState": return await adminState(env.DB, env, input, request);
      case "adminCreateTestLink": return await createTestLink(env.DB, env, input, request);
      case "adminCreateOfficialLinks": return await createOfficialLinks(env.DB, env, input, request);
      case "adminSetOfficialLinkSent": return await adminSetOfficialLinkSent(env.DB, env, input, request);
      case "adminDisableOfficialLink": return await disableOfficialLink(env.DB, env, input, request);
      case "adminUpdateNomineeName": return await adminUpdateNomineeName(env.DB, env, input, request);
      case "adminSetNomineePhoto": return await adminSetNomineePhoto(env.DB, env, input, request);
      case "adminAddPhoto": return await adminAddPhoto(env.DB, env, input, request);
      case "adminPixelateLibraryPhoto": return fail(409, "Actualise la page admin pour importer les portraits en haute définition.");
      case "adminDeletePhoto": return await adminDeletePhoto(env.DB, env, input, request);
      case "adminDeleteAllPhotos": return await adminDeleteAllPhotos(env.DB, env, input, request);
      case "adminRenameAlias": return await adminRenameAlias(env.DB, env, input, request);
      case "adminUnassignPhotoFromAlias": return await adminUnassignPhotoFromAlias(env.DB, env, input, request);
      case "adminAssignPhotoToAlias": return await adminAssignPhotoToAlias(env.DB, env, input, request);
      case "adminResults": return await adminResults(env.DB, env, input, request);
      case "adminCloseVote": {
        const auth = await requireAdmin(request, env, input);
        if (auth.error) return auth.error;
        await env.DB.prepare("UPDATE settings SET value = '0' WHERE key = 'is_open'").run();
        await env.DB.prepare("INSERT INTO audit (event_id, created_at, action, details_json) VALUES (?, ?, 'closeTestVote', '{}')")
          .bind(crypto.randomUUID(), new Date().toISOString()).run();
        return reply({ ok: true, isOpen: false });
      }
      default: return fail(400, "Opération inconnue.");
    }
  } catch (error) {
    console.error("D1 vote API error:", error?.message || error);
    return fail(503, "Le service de vote est momentanément indisponible.");
  }
}
