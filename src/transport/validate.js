'use strict';

// Validation stricte des entrées client. Tout ce qui arrive du réseau est suspect.
const { GameError } = require('../errors');

const invalid = (message = 'Requête invalide.') => new GameError('INVALID_INPUT', message);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function name(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw invalid('Pseudo invalide.');
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
}

function code(v) {
  const s = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (!/^[A-Z]{4}$/.test(s)) throw new GameError('ROOM_NOT_FOUND', 'Code de partie invalide.');
  return s;
}

const token = (v) => (typeof v === 'string' && /^[a-f0-9]{32}$/.test(v) ? v : null);

function playerId(v) {
  if (typeof v !== 'string' || !/^[a-f0-9]{12}$/.test(v)) throw invalid();
  return v;
}

const PALETTE_SIZE = 12;
const WIDTHS = 4;

// Réglages du salon : on ne garde que des valeurs connues.
function settings(v) {
  if (!isPlainObject(v)) throw invalid();
  const out = {};
  if (v.rounds !== undefined) {
    if (![2, 3, 4, 5].includes(v.rounds)) throw invalid('Nombre de manches invalide.');
    out.rounds = v.rounds;
  }
  if (v.drawSec !== undefined) {
    if (![60, 80, 100, 120].includes(v.drawSec)) throw invalid('Durée invalide.');
    out.drawSec = v.drawSec;
  }
  if (v.customOnly !== undefined) {
    if (typeof v.customOnly !== 'boolean') throw invalid();
    out.customOnly = v.customOnly;
  }
  if (v.words !== undefined) {
    if (typeof v.words !== 'string' || v.words.length > 8000) throw invalid('Liste de mots trop longue.');
    const seen = new Set();
    out.words = v.words.split(/[,;\n]+/)
      // eslint-disable-next-line no-control-regex
      .map((w) => w.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim())
      .filter((w) => w.length >= 2 && w.length <= 30 && /\p{L}/u.test(w) && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()))
      .slice(0, 300);
  }
  return out;
}

function index(v) {
  if (!Number.isInteger(v) || v < 0 || v > 2) throw invalid('Choix invalide.');
  return v;
}

function text(v) {
  if (typeof v !== 'string') throw invalid('Message invalide.');
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!t) throw invalid('Message vide.');
  return t;
}

// Opération de dessin : coordonnées entières sur une grille 1000 × 750.
function drawOp(v) {
  if (!isPlainObject(v)) throw invalid();
  if (v.t === 'undo' || v.t === 'clear') return { t: v.t };
  if (v.t !== 'seg') throw invalid();
  const { s, c, w, p } = v;
  if (!Number.isInteger(s) || s < 0 || s > 1e9) throw invalid();
  if (!Number.isInteger(c) || c < 0 || c >= PALETTE_SIZE) throw invalid();
  if (!Number.isInteger(w) || w < 0 || w >= WIDTHS) throw invalid();
  if (!Array.isArray(p) || p.length < 2 || p.length > 600 || p.length % 2) throw invalid();
  for (let i = 0; i < p.length; i++) {
    const max = i % 2 ? 750 : 1000;
    if (!Number.isInteger(p[i]) || p[i] < 0 || p[i] > max) throw invalid();
  }
  return { t: 'seg', s, c, w, p };
}

module.exports = { name, code, token, playerId, settings, index, text, drawOp };
