'use strict';

// Anti-abus des pseudos en partie publique (inconnus) : pas de lien, pas
// d'insulte forte, pas d'usurpation d'équipe, pas de spam de caractères.
// Les parties privées entre amis gardent leurs règles historiques.
const BLOCKED = [
  'connard', 'connasse', 'encule', 'salope', 'putain', 'nique', 'batard',
  'bite', 'couille', 'fuck', 'bitch', 'nigger', 'nigga', 'faggot', 'retard',
  'admin', 'moderateur', 'moderation', 'officiel', 'support', 'salondesjeux',
];

function normalizeForCheck(s) {
  return String(s).toLowerCase()
    .replace(/œ/g, 'oe').replace(/æ/g, 'ae')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a')
    .replace(/5/g, 's').replace(/7/g, 't').replace(/@/g, 'a').replace(/\$/g, 's');
}

// Renvoie le pseudo nettoyé, ou null s'il est refusé en public.
function cleanPublicName(raw, maxLen = 20) {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  if (name.length < 2 || !/[\p{L}\p{N}]/u.test(name)) return null;
  if (/https?:|www\.|@|\.(fr|com|net|org|io|gg|xyz|info|site|online)\b/i.test(name)) return null;
  if (/(.)\1{5,}/u.test(name)) return null; // aaaaaa…
  const check = normalizeForCheck(name).replace(/[^a-z0-9]/g, '');
  if (BLOCKED.some((w) => check.includes(w))) return null;
  return name;
}

// Pseudo déjà pris dans le salon public : on suffixe (Wass, Wass2, Wass3…)
// plutôt que de bloquer le matchmaking.
function uniquePublicName(name, takenNames, maxLen = 20) {
  const taken = new Set([...takenNames].map((n) => String(n).toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; i < 100; i++) {
    const suffix = String(i);
    const candidate = name.slice(0, maxLen - suffix.length) + suffix;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return name.slice(0, maxLen - 3) + Math.floor(Math.random() * 900 + 100);
}

module.exports = { cleanPublicName, uniquePublicName };
