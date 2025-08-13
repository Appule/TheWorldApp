const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = createServer(app);
const io = new Server(server);

const TICK_RATE = 100;
const ENEMY_SPAWN_INTERVAL = 10000;
const players = new Map();
const enemies = [];
const items = [];
const playerFiles = path.join(__dirname, 'playerData');

if (!fs.existsSync(playerFiles)) {
  fs.mkdirSync(playerFiles);
}

app.use(express.static(path.join(__dirname, 'theWorld')));
app.use('/sounds', express.static(path.join(__dirname, 'sounds')));

function rollStats() {
  const stats = {};
  const statNames = ['STR', 'PER', 'END', 'CHA', 'INT', 'AGI', 'LCK', 'SPR', 'FTH', 'SIZ'];
  
  statNames.forEach(stat => {
    stats[stat] = Math.floor(Math.random() * 16) + 3;
  });
  
  return stats;
}

function createNewPlayer(name, sprite = null) {
  return {
    name: name,
    level: 1,
    stats: rollStats(),
    position: { x: 0, y: 0 },
    inventory: [],
    sprite: sprite,
    hp: 100,
    maxHp: 100,
    experience: 0,
    lastSeen: Date.now()
  };
}

function loadPlayerData(playerId) {
  const filePath = path.join(playerFiles, `${playerId}.json`);
  if (fs.existsSync(filePath)) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  return null;
}

function savePlayerData(playerId, playerData) {
  const filePath = path.join(playerFiles, `${playerId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(playerData, null, 2));
}

function createEnemy() {
  const mapWidth = 1200;
  const mapHeight = 800;
  
  return {
    id: `enemy_${Date.now()}_${Math.random()}`,
    x: Math.random() * mapWidth,
    y: Math.random() * mapHeight,
    hp: 50,
    maxHp: 50,
    speed: 1,
    size: 20,
    damage: 10,
    experienceValue: 15,
    lastAttack: 0
  };
}

function respawnPlayer(player) {
  const mapWidth = 1200;
  const mapHeight = 800;
  
  player.position.x = Math.random() * mapWidth;
  player.position.y = Math.random() * mapHeight;
  player.hp = player.maxHp;
}

function createItemDrop(x, y) {
  const items = ['health_potion', 'experience_orb', 'weapon_fragment'];
  return {
    id: `item_${Date.now()}_${Math.random()}`,
    type: items[Math.floor(Math.random() * items.length)],
    x: x + (Math.random() - 0.5) * 40,
    y: y + (Math.random() - 0.5) * 40,
    value: Math.floor(Math.random() * 20) + 10
  };
}

function updateEnemies() {
  if (players.size === 0) return;
  
  const now = Date.now();
  const enemiesToRemove = [];
  const itemDrops = [];
  
  enemies.forEach((enemy, enemyIndex) => {
    let closestPlayer = null;
    let closestDistance = Infinity;
    let closestPlayerId = null;
    
    players.forEach((player, playerId) => {
      const distance = Math.sqrt(
        Math.pow(player.position.x - enemy.x, 2) + 
        Math.pow(player.position.y - enemy.y, 2)
      );
      if (distance < closestDistance) {
        closestDistance = distance;
        closestPlayer = player;
        closestPlayerId = playerId;
      }
    });
    
    if (closestPlayer) {
      const dx = closestPlayer.position.x - enemy.x;
      const dy = closestPlayer.position.y - enemy.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      
      // Move toward player
      if (distance > 25) {
        enemy.x += (dx / distance) * enemy.speed;
        enemy.y += (dy / distance) * enemy.speed;
      } else {
        // Attack player if close enough and cooldown is over
        if (now - enemy.lastAttack > 1000) {
          closestPlayer.hp -= enemy.damage;
          enemy.lastAttack = now;
          
          io.emit('playerDamaged', {
            playerId: closestPlayerId,
            damage: enemy.damage,
            hp: closestPlayer.hp
          });
          
          // Check if player died
          if (closestPlayer.hp <= 0) {
            respawnPlayer(closestPlayer);
            io.emit('playerRespawned', {
              playerId: closestPlayerId,
              position: closestPlayer.position,
              hp: closestPlayer.hp
            });
          }
        }
      }
    }
    
    // Remove dead enemies
    if (enemy.hp <= 0) {
      enemiesToRemove.push(enemyIndex);
      
      // Create item drop chance (50%)
      if (Math.random() < 0.5) {
        const item = createItemDrop(enemy.x, enemy.y);
        itemDrops.push(item);
      }
    }
  });
  
  // Remove dead enemies and emit events
  for (let i = enemiesToRemove.length - 1; i >= 0; i--) {
    const enemyIndex = enemiesToRemove[i];
    const deadEnemy = enemies[enemyIndex];
    enemies.splice(enemyIndex, 1);
    
    io.emit('enemyDied', {
      enemyId: deadEnemy.id,
      experience: deadEnemy.experienceValue
    });
  }
  
  // Add item drops to global items array
  itemDrops.forEach(item => {
    items.push(item);
    io.emit('itemDropped', item);
  });
}

io.on('connection', (socket) => {
  console.log('Player connected:', socket.id);

  socket.on('requestPlayerData', () => {
    const existingPlayer = loadPlayerData(socket.id);
    if (existingPlayer) {
      players.set(socket.id, existingPlayer);
      socket.emit('playerData', existingPlayer);
      socket.emit('gameState', 'existing');
    } else {
      socket.emit('gameState', 'new');
    }
  });

  socket.on('createCharacter', (data) => {
    if (data.name && data.name.length <= 40) {
      const newPlayer = createNewPlayer(data.name, data.sprite);
      players.set(socket.id, newPlayer);
      savePlayerData(socket.id, newPlayer);
      socket.emit('playerData', newPlayer);
      socket.emit('gameState', 'ready');
      
      socket.broadcast.emit('playerJoined', {
        id: socket.id,
        name: newPlayer.name,
        position: newPlayer.position,
        sprite: newPlayer.sprite
      });
    }
  });

  socket.on('playerPosition', (position) => {
    const player = players.get(socket.id);
    if (player) {
      player.position = position;
      player.lastSeen = Date.now();
      
      socket.broadcast.emit('playerMoved', {
        id: socket.id,
        position: position
      });
    }
  });

  socket.on('playerAction', (action) => {
    const player = players.get(socket.id);
    if (player) {
      io.emit('playerAction', {
        playerId: socket.id,
        action: action
      });
    }
  });

  socket.on('playerAttack', (attackData) => {
    const attacker = players.get(socket.id);
    if (!attacker) return;
    
    const attackRange = 50;
    const attackDamage = 25;
    
    enemies.forEach(enemy => {
      const distance = Math.sqrt(
        Math.pow(attacker.position.x - enemy.x, 2) + 
        Math.pow(attacker.position.y - enemy.y, 2)
      );
      
      if (distance <= attackRange) {
        enemy.hp -= attackDamage;
        
        if (enemy.hp <= 0) {
          attacker.experience += enemy.experienceValue;
          
          io.emit('enemyKilled', {
            enemyId: enemy.id,
            killerId: socket.id,
            experience: enemy.experienceValue
          });
        }
        
        io.emit('enemyDamaged', {
          enemyId: enemy.id,
          damage: attackDamage,
          hp: enemy.hp
        });
      }
    });
  });

  socket.on('projectileHit', (data) => {
    const shooter = players.get(socket.id);
    if(!shooter) return;
    
    const enemy = enemies.find(e => e.id === data.enemyId);
    if (!enemy) return;

    enemy.hp -= data.damage;

    if (enemy.hp <= 0) {
      shooter.experience += enemy.experienceValue;

      io.emit('enemyKilled', {
        enemyId: enemy.id,
        killerId: socket.id,
        experience: enemy.experienceValue
      });
    }
    
    io.emit('enemyDamaged', {
      enemyId: enemy.id,
      damage: data.damage,
      hp: enemy.hp
    });
  });

  socket.on('itemPickup', (itemId) => {
    const player = players.get(socket.id);
    if (!player) return;
    
    const itemIndex = items.findIndex(item => item.id === itemId);
    if (itemIndex === -1) return;
    
    const item = items[itemIndex];
    const distance = Math.sqrt(
      Math.pow(player.position.x - item.x, 2) + 
      Math.pow(player.position.y - item.y, 2)
    );
    
    if (distance <= 30) {
      // Apply item effect
      switch (item.type) {
        case 'health_potion':
          player.hp = Math.min(player.maxHp, player.hp + item.value);
          break;
        case 'experience_orb':
          player.experience += item.value;
          break;
        case 'weapon_fragment':
          // For now just give experience
          player.experience += item.value;
          break;
      }
      
      items.splice(itemIndex, 1);
      
      io.emit('itemPickedUp', {
        itemId: itemId,
        playerId: socket.id,
        playerHp: player.hp,
        playerExperience: player.experience
      });
    }
  });

  socket.on('requestOnlinePlayers', () => {
    const onlinePlayers = Array.from(players.entries()).map(([id, player]) => ({
      id: id,
      name: player.name,
      position: player.position,
      level: player.level,
      sprite: player.sprite
    }));
    socket.emit('onlinePlayers', onlinePlayers);
    socket.emit('enemiesUpdate', enemies);
    socket.emit('itemsUpdate', items);
  });

  socket.on('disconnect', () => {
    console.log('Player disconnected:', socket.id);
    const player = players.get(socket.id);
    if (player) {
      savePlayerData(socket.id, player);
      players.delete(socket.id);
      socket.broadcast.emit('playerLeft', socket.id);
    }
  });
});

// Enemy spawning and updates
setInterval(() => {
  if (players.size > 0) {
    const newEnemy = createEnemy();
    enemies.push(newEnemy);
    io.emit('enemySpawned', newEnemy);
  }
}, ENEMY_SPAWN_INTERVAL);

setInterval(() => {
  updateEnemies();
  if (enemies.length > 0) {
    io.emit('enemiesUpdate', enemies);
  }
}, TICK_RATE);

setInterval(() => {
  players.forEach((player, playerId) => {
    savePlayerData(playerId, player);
  });
}, 30000);

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});