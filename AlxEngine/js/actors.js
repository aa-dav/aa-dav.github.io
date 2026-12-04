class Actor
{
	constructor(definition, x, y, options = {})
	{
		const def = definition || {};
		this.definition = def;
		this.type = options.type || null;
		this.x = x;
		this.y = y;
		this.width = Number.isFinite(def.width) ? def.width : 8;
		this.height = Number.isFinite(def.height) ? def.height : 8;
		this.vx = Number.isFinite(options.vx) ? options.vx : 0;
		this.vy = Number.isFinite(options.vy) ? options.vy : 0;
		this.gravity = Number.isFinite(def.gravity) ? def.gravity : 0;
		this.maxFallSpeed = Number.isFinite(def.maxFallSpeed) ? def.maxFallSpeed : 1200;
		this.damage = Number.isFinite(def.damage) ? def.damage : 0;
		this.radius = Number.isFinite(def.radius) ? def.radius : 0;
		this.maxHealth = Number.isFinite(def.health) ? def.health : 1;
		this.health = this.maxHealth;
		this.owner = options.owner || null;
		this.collidable = def.collidable !== false;
		this.damageable = def.damageable !== false;
		this.sprite = options.sprite || null;
		this.active = true;
		this.age = 0;
	}

	overlaps(other)
	{
		return this.x < other.x + other.width
			&& this.x + this.width > other.x
			&& this.y < other.y + other.height
			&& this.y + this.height > other.y;
	}

	update(dt, map, system)
	{
		this.age += dt;
		if (this.sprite)
			this.sprite.update(dt);
	}

	moveWithCollisions(dt, map, system)
	{
		const dtSec = dt / 1000;
		const dx = this.vx * dtSec;
		const dy = this.vy * dtSec;
		const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
		const stepX = dx / steps;
		const stepY = dy / steps;
		const worldWidth = map.width * map.tileSize;
		const worldHeight = map.height * map.tileSize;

		for (let i = 0; i < steps && this.active; i++)
		{
			this.x += stepX;
			this.y += stepY;

			if (this.x + this.width < 0 || this.x > worldWidth ||
				this.y + this.height < 0 || this.y > worldHeight)
			{
				this.active = false;
				return;
			}

			if (map.isRectBlocked(this.x, this.y, this.width, this.height))
			{
				this.onWallHit(system);
				return;
			}

			const other = system.findCollision(this);
			if (other)
			{
				this.onActorHit(other, system);
				return;
			}
		}
	}

	onWallHit(system)
	{
		this.active = false;
	}

	onActorHit(other, system)
	{
		if (this.damage > 0)
			other.takeDamage(this.damage, this, system);
		this.active = false;
	}

	takeDamage(amount, source, system)
	{
		if (!this.active || !this.damageable)
			return;
		this.health -= amount;
		if (this.health <= 0)
			this.active = false;
	}

	render(cameraX, cameraY)
	{
		if (this.sprite)
			this.sprite.render(this.x - cameraX, this.y - cameraY, this.width, this.height);
	}
}

class Bullet extends Actor
{
	update(dt, map, system)
	{
		super.update(dt, map, system);
		this.moveWithCollisions(dt, map, system);
	}
}

class Grenade extends Actor
{
	update(dt, map, system)
	{
		super.update(dt, map, system);
		this.vy = Math.min(this.maxFallSpeed, this.vy + this.gravity * dt / 1000);
		this.moveWithCollisions(dt, map, system);
	}

	onWallHit(system)
	{
		this.explode(system);
	}

	onActorHit(other, system)
	{
		this.explode(system);
	}

	explode(system)
	{
		if (!this.active)
			return;
		this.active = false;
		const explosionType = this.definition.explosion || "explosion";
		system.spawnExplosion(
			this.x + this.width / 2,
			this.y + this.height / 2,
			explosionType,
			this.owner
		);
	}
}

class Explosion extends Actor
{
	constructor(definition, x, y, options = {})
	{
		super(definition, x, y, options);
		this.detonated = false;
	}

	onSpawn(system)
	{
		this.detonate(system);
	}

	update(dt, map, system)
	{
		if (!this.detonated)
			this.detonate(system);

		if (this.sprite)
		{
			this.sprite.update(dt);
			if (this.sprite.finished)
				this.active = false;
		}
		else
		{
			this.age += dt;
			if (this.age >= 500)
				this.active = false;
		}
	}

	detonate(system)
	{
		if (this.detonated)
			return;
		this.detonated = true;

		const radius = this.radius > 0 ? this.radius : Math.max(this.width, this.height) / 2;
		const cx = this.x + this.width / 2;
		const cy = this.y + this.height / 2;
		for (const other of system.actors)
		{
			if (other === this || !other.active || !other.damageable)
				continue;
			const ox = other.x + other.width / 2;
			const oy = other.y + other.height / 2;
			const dx = ox - cx;
			const dy = oy - cy;
			if (dx * dx + dy * dy <= radius * radius)
				other.takeDamage(this.damage, this, system);
		}
	}
}

class ActorSystem
{
	constructor(definitions, spriteDefinitions)
	{
		this.definitions = definitions || {};
		this.spriteTemplates = {};
		for (const [type, def] of Object.entries(this.definitions))
		{
			if (!def || !def.sprite)
				continue;
			const spriteDef = spriteDefinitions ? spriteDefinitions[def.sprite] : null;
			if (!spriteDef)
				continue;
			const sprite = Sprite.fromDefinition(spriteDef);
			if (sprite)
				this.spriteTemplates[type] = sprite;
		}
		this.actors = [];
	}

	count(type, owner)
	{
		return this.actors.filter((actor) =>
			actor.active && actor.type === type && actor.owner === owner
		).length;
	}

	canSpawn(type, owner)
	{
		const def = this.definitions[type];
		if (!def)
			return false;
		if (def.maxActive == null)
			return true;
		return this.count(type, owner) < def.maxActive;
	}

	createSprite(type)
	{
		const template = this.spriteTemplates[type];
		if (!template)
			return null;
		const sprite = template.clone();
		if (sprite.currentAnimation)
			sprite.play(sprite.currentAnimation, true);
		return sprite;
	}

	spawnBullet(player)
	{
		const def = this.definitions.bullet;
		if (!def || !this.canSpawn("bullet", "player"))
			return null;

		const dir = player.facing < 0 ? -1 : 1;
		const speed = Number.isFinite(def.speed) ? def.speed : 600;
		const x = dir > 0 ? player.x + player.width - 2 : player.x - def.width + 2;
		const y = player.y + player.height * 0.4 - def.height / 2;
		return this.spawn("bullet", x, y, { vx: dir * speed, vy: 0, owner: "player" });
	}

	spawnGrenade(player)
	{
		const def = this.definitions.grenade;
		if (!def || !this.canSpawn("grenade", "player"))
			return null;

		const dir = player.facing < 0 ? -1 : 1;
		const speed = Number.isFinite(def.speed) ? def.speed : 320;
		const upSpeed = Number.isFinite(def.upSpeed) ? def.upSpeed : 380;
		const x = player.x + player.width / 2 - def.width / 2 + dir * 6;
		const y = player.y + player.height * 0.2 - def.height;
		return this.spawn("grenade", x, y, { vx: dir * speed, vy: -upSpeed, owner: "player" });
	}

	spawnExplosion(x, y, type = "explosion", owner = null)
	{
		const def = this.definitions[type];
		if (!def)
			return null;
		return this.spawn(type, x - def.width / 2, y - def.height / 2, { owner });
	}

	spawn(type, x, y, options = {})
	{
		const def = this.definitions[type];
		if (!def)
		{
			console.error("Actor definition not found: " + type);
			return null;
		}

		const actorOptions = {
			...options,
			type,
			sprite: this.createSprite(type)
		};

		let actor;
		if (type === "bullet")
			actor = new Bullet(def, x, y, actorOptions);
		else if (type === "grenade")
			actor = new Grenade(def, x, y, actorOptions);
		else if (type === "explosion")
			actor = new Explosion(def, x, y, actorOptions);
		else
			actor = new Actor(def, x, y, actorOptions);

		this.actors.push(actor);
		if (actor.onSpawn)
			actor.onSpawn(this);
		return actor;
	}

	findCollision(actor)
	{
		for (const other of this.actors)
		{
			if (other === actor || !other.active || !other.collidable)
				continue;
			if (actor.overlaps(other))
				return other;
		}
		return null;
	}

	update(dt, map)
	{
		const actors = this.actors.slice();
		for (const actor of actors)
		{
			if (actor.active)
				actor.update(dt, map, this);
		}
		this.actors = this.actors.filter((actor) => actor.active);
	}

	render(cameraX, cameraY)
	{
		for (const actor of this.actors)
		{
			if (actor.active)
				actor.render(cameraX, cameraY);
		}
	}
}
