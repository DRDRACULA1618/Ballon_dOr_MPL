export function normalizePersonName(value) {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("fr");
}

const voterAliases = new Map([
  ["gaoussou diabagate", "gaoussou"], ["gaoussou diabate", "gaoussou"],
  ["blaise loboue", "blaise"], ["hossane kader", "kader"], ["dodji", "dodji d."],
  ["jean-marcel tv", "tehui"], ["jean martial tehui", "tehui"], ["zaha zokou", "zaha"],
]);

export function voterIdentityKey(value) {
  const name = normalizePersonName(value);
  return voterAliases.get(name) || name;
}

export function isGenericBallotName(value) {
  return /^bulletin \d+$/.test(normalizePersonName(value));
}
