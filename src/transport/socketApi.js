'use strict';

// Couche transport : traduit les événements Socket.io en appels au module salles.
// Contrat : chaque événement répond par ack { ok: true, ... } ou { ok: false, error: { code, message } }.
// L'état de la partie est poussé via l'événement "state" (vue personnelle, toujours complète).
// Le dessin passe à part : "draw" relaie chaque opération aux autres, "canvas" donne le dessin entier à l'arrivée.
const { GameError } = require('../errors');
const v = require('./validate');
const { cleanPublicName } = require('../publicName');

function registerSocketApi({ io, service, logger, metrics }) {
  io.on('connection', (socket) => {
    metrics.inc('socket_connections');

    const session = () => {
      const { code, playerId } = socket.data;
      if (!code || !playerId) throw new GameError('NOT_IN_ROOM', "Tu n'es dans aucune partie.");
      return [code, playerId];
    };

    const bind = (code, playerId) => {
      const prev = socket.data;
      if (prev.code && (prev.code !== code || prev.playerId !== playerId)) {
        service.disconnect(prev.code, prev.playerId, socket.id);
      }
      if (prev.code && prev.code !== code) socket.leave(prev.code);
      socket.data = { code, playerId };
      socket.join(code);
    };

    const on = (event, handler) => {
      socket.on(event, (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
          const result = handler(payload && typeof payload === 'object' ? payload : {}) || {};
          reply({ ok: true, ...result });
        } catch (err) {
          if (err instanceof GameError) {
            logger.debug('request.rejected', { event, code: err.code, room: socket.data.code, playerId: socket.data.playerId });
            reply({ ok: false, error: { code: err.code, message: err.message } });
          } else {
            metrics.inc('handler_errors');
            logger.error('request.failed', { event, room: socket.data.code, playerId: socket.data.playerId, err });
            reply({ ok: false, error: { code: 'INTERNAL', message: 'Erreur du serveur, réessaie.' } });
          }
        }
      });
    };

    on('room:create', (p) => {
      const name = v.name(p.name);
      if (!name) throw new GameError('NAME_REQUIRED', 'Choisis un pseudo.');
      const { room, player } = service.createRoom(name, socket.id);
      bind(room.code, player.id);
      return { code: room.code, playerId: player.id, token: player.token };
    });

    // Matchmaking public : rejoint le salon public ouvert le plus rempli
    // (ou celui choisi dans la liste), sinon en crée un. Anti-abus : un seul
    // salon à la fois par socket + limite de tentatives.
    const publicAttempts = [];
    on('room:join-public', (p) => {
      const nowMs = Date.now();
      while (publicAttempts.length && publicAttempts[0] < nowMs - 60000) publicAttempts.shift();
      if (publicAttempts.length >= 8) throw new GameError('RATE_LIMITED', 'Trop de tentatives, attends une minute.');
      publicAttempts.push(nowMs);
      if (!cleanPublicName(p.name, 20)) throw new GameError('NAME_REJECTED', 'Pseudo refusé en partie publique : pas de lien ni d\'insulte, 2 à 20 caractères.');
      const prev = socket.data;
      if (prev.code && prev.playerId) { service.leave(prev.code, prev.playerId); socket.leave(prev.code); socket.data = {}; }
      const wanted = p.code ? v.code(p.code) : null;
      const { room, player, created } = service.joinPublic(p.name, socket.id, wanted);
      socket.data = { code: room.code, playerId: player.id };
      socket.join(room.code);
      socket.emit('canvas', service.canvasFor(room.code));
      return { code: room.code, playerId: player.id, token: player.token, public: true, created };
    });

    on('room:join', (p) => {
      const code = v.code(p.code);
      const { room, player, rejoined } = service.joinRoom(code, v.name(p.name), v.token(p.token), socket.id);
      bind(room.code, player.id);
      socket.emit('canvas', service.canvasFor(room.code));
      return { code: room.code, playerId: player.id, token: player.token, rejoined };
    });

    on('room:leave', () => {
      const [code, id] = session();
      service.leave(code, id);
      socket.leave(code);
      socket.data = {};
    });

    on('lobby:kick', (p) => service.kick(...session(), v.playerId(p.playerId)));
    on('lobby:settings', (p) => service.setSettings(...session(), v.settings(p.settings)));
    on('game:start', () => service.startGame(...session()));
    on('game:choose', (p) => service.choose(...session(), v.index(p.index)));
    on('game:guess', (p) => service.guess(...session(), v.text(p.text)));
    on('draw', (p) => {
      const [code, id] = session();
      const op = service.draw(code, id, v.drawOp(p));
      socket.to(code).emit('draw', op); // les autres le voient en direct ; l'état complet n'est pas renvoyé
      metrics.inc('draw_ops');
    });
    on('game:reset', () => service.resetToLobby(...session()));
    on('scores:reset', () => service.resetScores(...session()));

    socket.on('disconnect', () => {
      const { code, playerId } = socket.data;
      if (code && playerId) service.disconnect(code, playerId, socket.id);
    });
  });

  // Appelé par le module salles à chaque changement : chaque joueur reçoit SA vue.
  function broadcast(room) {
    for (const p of room.players.values()) {
      if (p.connected && p.socketId) io.to(p.socketId).emit('state', service.viewFor(room, p.id));
    }
  }

  function kick(socketId) {
    const socket = io.sockets.sockets.get(socketId);
    if (!socket) return;
    if (socket.data.code) socket.leave(socket.data.code);
    socket.data = {};
    socket.emit('kicked');
  }

  return { broadcast, kick, onlineCount: () => io.sockets.sockets.size };
}

module.exports = { registerSocketApi };
