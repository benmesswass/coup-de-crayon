'use strict';

// Transport Socket.io du jeu Chats du café, namespace dédié /chats-du-cafe.
// Boucle de simulation 10 Hz par partie en cours, vue personnelle poussée à chaque tick.
const { ChatsError } = require('./engine');

function registerChatsApi({ io, service, logger }) {
  const nsp = io.of('/chats-du-cafe');
  const timers = new Map();

  function broadcast(room) {
    for (const p of room.players.values()) {
      if (!p.bot && p.connected && p.socketId) {
        nsp.to(p.socketId).emit('state', service.viewFor(room, p.id));
      }
    }
  }

  function ensureLoop(room) {
    if (timers.has(room.code)) return;
    const timer = setInterval(() => {
      const current = service._rooms.get(room.code);
      if (!current || current.phase !== 'playing') {
        clearInterval(timer); timers.delete(room.code);
        if (current) broadcast(current);
        return;
      }
      try {
        service.tickRoom(current, 0.1);
        broadcast(current);
      } catch (err) {
        logger?.error?.('chats.tick_failed', { err });
      }
    }, 100);
    timer.unref?.();
    timers.set(room.code, timer);
  }

  nsp.on('connection', (socket) => {
    const session = () => {
      const { code, playerId } = socket.data;
      if (!code || !playerId) throw new ChatsError('NOT_IN_ROOM', "Tu n'es dans aucune partie.");
      return [code, playerId];
    };
    const bind = (code, playerId) => {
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
          if (err instanceof ChatsError) reply({ ok: false, error: { code: err.code, message: err.message } });
          else {
            logger?.error?.('chats.handler_failed', { event, err });
            reply({ ok: false, error: { code: 'INTERNAL', message: 'Erreur du serveur, réessaie.' } });
          }
        }
      });
    };

    on('room:create', (p) => {
      const { room, player } = service.createRoom(p.name, socket.id);
      bind(room.code, player.id);
      broadcast(room);
      return { code: room.code, playerId: player.id, token: player.token };
    });
    on('room:join', (p) => {
      const { room, player, rejoined } = service.joinRoom(p.code, p.name, p.token, socket.id);
      bind(room.code, player.id);
      broadcast(room);
      if (room.phase === 'playing') ensureLoop(room);
      return { code: room.code, playerId: player.id, token: player.token, rejoined };
    });
    on('room:leave', () => {
      const [code, id] = session();
      service.leave(code, id);
      socket.leave(code); socket.data = {};
      const room = service._rooms.get(code);
      if (room) broadcast(room);
    });
    on('lobby:bots', (p) => {
      const room = service.setBots(...session(), p.bots);
      broadcast(room);
    });
    on('game:start', () => {
      const room = service.startGame(...session());
      broadcast(room);
      ensureLoop(room);
    });
    on('game:reset', () => {
      const room = service.resetToLobby(...session());
      broadcast(room);
    });
    on('input', (p) => { service.setInput(...session(), Number(p.x) || 0, Number(p.y) || 0); });
    on('action', (p) => {
      const [code, id] = session();
      const room = service.doAction(code, id, String(p.action || ''));
      broadcast(room);
      return { feedback: room.players.get(id)?.feedback || null };
    });
    on('shoot', (p) => {
      const room = service.shoot(...session(), String(p.catId || ''));
      broadcast(room);
      return { shot: room.lastShot };
    });
    on('accuse', (p) => {
      const room = service.accuse(...session(), String(p.catId || ''));
      broadcast(room);
    });

    socket.on('disconnect', () => {
      const { code, playerId } = socket.data;
      if (code && playerId) {
        service.disconnect(code, playerId, socket.id);
        const room = service._rooms.get(code);
        if (room) broadcast(room);
      }
    });
  });

  return { broadcast };
}

module.exports = { registerChatsApi };
