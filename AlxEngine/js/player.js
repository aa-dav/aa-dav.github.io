class Player
{
	constructor(sprite, x, y, width, height, speed = 180)
	{
		this.sprite = sprite;
		this.x = x;
		this.y = y;
		this.width = width;
		this.height = height;
		this.speed = speed;

		this.vx = 0;
		this.vy = 0;
		this.gravity = 900;
		this.jumpStrength = 360;
		this.maxFallSpeed = 1200;
		this.onGround = false;
		this.onLadder = false;
		this.dead = false;
		this.facing = 1;

		this.stepTimer = 0;
		this.stepInterval = 0.28;
	}

	kill()
	{
		this.dead = true;
	}

	// Move horizontally in 1px steps so slopes are followed exactly.
	// On slopes the body is snapped to the surface before checking solid collisions,
	// which keeps uphill/downhill movement smooth and grounded.
	tryMoveX(map, dx)
	{
		const dir = Math.sign(dx);
		let remaining = Math.abs(dx);

		while (remaining > 0)
		{
			const step = Math.min(1, remaining);
			const nx = this.x + dir * step;
			let ny = this.y;
			let grounded = this.onGround;

			if (this.onGround && !this.onLadder)
			{
				const feetY = this.y + this.height;
				const floor = map.getFloorYAt(nx + this.width / 2, feetY, this.width);
				if (floor)
				{
					const delta = floor.y - feetY;
					if (map.isSlope(floor.tile) || Math.abs(delta) <= 2)
					{
						ny = floor.y - this.height;
						grounded = true;
					}
					else
					{
						grounded = false;
					}
				}
				else
				{
					grounded = false;
				}
			}

			if (map.isRectBlocked(nx, ny, this.width, this.height))
			{
				this.vx = 0;
				break;
			}

			this.x = nx;
			this.y = ny;
			this.onGround = grounded;
			remaining -= step;
		}
	}

	// Move vertically in 1px steps and land exactly on solid tiles or slopes.
	tryMoveY(map, dy)
	{
		const dir = Math.sign(dy);
		let remaining = Math.abs(dy);

		while (remaining > 0)
		{
			const step = Math.min(1, remaining);
			const ny = this.y + dir * step;

			if (dir < 0)
			{
				if (map.isRectBlocked(this.x, ny, this.width, this.height))
				{
					this.vy = 0;
					break;
				}
				this.y = ny;
			}
			else
			{
				const newFeetY = ny + this.height;
				const floor = map.getFloorYAt(this.x + this.width / 2, newFeetY, this.width, 2, 1);
				if (floor && newFeetY >= floor.y)
				{
					this.y = floor.y - this.height;
					this.vy = 0;
					this.onGround = true;
					break;
				}
				if (map.isRectBlocked(this.x, ny, this.width, this.height))
				{
					this.vy = 0;
					this.onGround = true;
					break;
				}
				this.y = ny;
			}

			remaining -= step;
		}
	}

	update(dt, keysState, map)
	{
		if (this.dead)
			return;

		const dtSec = dt / 1000;
		const worldWidth = map.width * map.tileSize;
		const worldHeight = map.height * map.tileSize;
		const wasGrounded = this.onGround;

		let onLadder = map.rectTouchesLadder(this.x, this.y, this.width, this.height);
		this.onLadder = onLadder;

		// Keep a grounded body attached to the floor, including sloped floor tiles.
		if (!onLadder && this.vy >= 0)
		{
			const feetY = this.y + this.height;
			const floor = map.getFloorYAt(this.x + this.width / 2, feetY, this.width, 2, 2);
			if (floor && (map.isSlope(floor.tile) || Math.abs(floor.y - feetY) <= 2))
			{
				this.y = floor.y - this.height;
				this.vy = 0;
				this.onGround = true;
			}
			else
			{
				this.onGround = false;
			}
		}
		else if (!onLadder)
		{
			this.onGround = false;
		}

		let moveX = 0;
		let moveY = 0;
		if (keysState.left) moveX -= 1;
		if (keysState.right) moveX += 1;
		if (onLadder)
		{
			if (keysState.up) moveY -= 1;
			if (keysState.down) moveY += 1;
		}

		if (keysState.jumpPressed)
		{
			keysState.jumpPressed = 0;
			if (this.onGround || onLadder)
			{
				this.vy = -this.jumpStrength;
				this.onGround = false;
				this.onLadder = false;
				onLadder = false;
				playSound("jump", 0.8);
			}
		}

		if (moveX !== 0)
			this.facing = moveX;

		const dx = moveX * this.speed * dtSec;
		if (dx !== 0)
			this.tryMoveX(map, dx);

		if (onLadder)
		{
			this.vy = 0;
			const dy = moveY * this.speed * dtSec;
			if (dy !== 0)
				this.tryMoveY(map, dy);
		}
		else
		{
			if (this.onGround)
			{
				this.vy = 0;
			}
			else
			{
				this.vy = Math.min(this.maxFallSpeed, this.vy + this.gravity * dtSec);
				const dy = this.vy * dtSec;
				if (dy !== 0)
					this.tryMoveY(map, dy);
			}
		}

		if (!wasGrounded && this.onGround)
			playSound("land", 0.9);

		const maxX = Math.max(0, worldWidth - this.width);
		const maxY = Math.max(0, worldHeight - this.height);
		this.x = Math.max(0, Math.min(this.x, maxX));
		this.y = Math.max(0, Math.min(this.y, maxY));

		if (map.rectHitsDeadly(this.x, this.y, this.width, this.height))
		{
			this.kill();
			return;
		}

		const moving = moveX !== 0 || (onLadder && moveY !== 0);
		if (moving)
		{
			if (this.sprite) this.sprite.play("walk");
			if (this.onGround && !onLadder)
			{
				this.stepTimer += dtSec;
				if (this.stepTimer >= this.stepInterval)
				{
					this.stepTimer -= this.stepInterval;
					playSound("step", 0.55);
				}
			}
		}
		else
		{
			this.stepTimer = 0;
			if (this.sprite) this.sprite.play("idle");
		}

		if (this.sprite)
			this.sprite.update(dt);
	}

	render(cameraX, cameraY)
	{
		if (this.sprite)
			this.sprite.render(this.x - cameraX, this.y - cameraY, this.width, this.height);
	}
}
