let programSpriteRenderer;

const spriteVertexSource = `#version 300 es
	precision highp float;
	uniform vec2 u_bounds;
	uniform vec2 u_pos;
	uniform vec2 u_size;
	uniform vec4 u_frame; // x, y, width, height in pixels
	uniform vec2 u_texSize;
	in vec2 a_data;
	out vec2 v_tex;
	void main()
	{
		vec2 pos = u_pos + a_data * u_size;
		v_tex = (u_frame.xy + a_data * u_frame.zw) / u_texSize;
		gl_Position = vec4(
			mix(-1.0, 1.0, pos.x / u_bounds.x),
			mix(1.0, -1.0, pos.y / u_bounds.y),
			0.0, 1.0
		);
	}`;

const spriteFragmentSource = `#version 300 es
	precision highp float;
	uniform sampler2D u_texture;
	in vec2 v_tex;
	out vec4 color;
	void main()
	{
		color = texture(u_texture, v_tex);
		if (color == vec4(1.0, 0.0, 1.0, 1.0))
			discard;
	}`;

class Sprite
{
	constructor(texture, frameWidth, frameHeight)
	{
		this.texture = texture;
		this.frameWidth = frameWidth;
		this.frameHeight = frameHeight;
		this.animations = {};
		this.currentAnimation = null;
		this.currentFrame = 0;
		this.elapsed = 0;
		this.finished = false;
	}

	static fromDefinition(def)
	{
		const image = images[def.texture];
		if (!image)
		{
			console.error("Sprite texture resource not found: " + def.texture);
			return null;
		}

		const texture = new GlTexture();
		texture.initRGBA2D(gl.NEAREST, gl.CLAMP_TO_EDGE, image);

		const sprite = new Sprite(texture, def.frameWidth, def.frameHeight);
		const animations = def.animations || {};
		for (const [name, anim] of Object.entries(animations))
		{
			const frames = Array.isArray(anim.frames) ? anim.frames : [];
			const fps = typeof anim.fps === "number" ? anim.fps : 8;
			const loop = anim.loop !== false;
			sprite.addAnimation(name, frames, fps, loop);
		}

		const defaultAnimation = def.defaultAnimation || Object.keys(animations)[0];
		if (defaultAnimation)
			sprite.play(defaultAnimation);

		return sprite;
	}

	addAnimation(name, frames, fps = 8, loop = true)
	{
		this.animations[name] = { frames: frames.slice(), fps, loop };
		if (!this.currentAnimation)
			this.play(name);
	}

	play(name, reset = false)
	{
		if (!this.animations[name])
			return;
		if (this.currentAnimation === name && !reset)
			return;
		this.currentAnimation = name;
		this.currentFrame = 0;
		this.elapsed = 0;
		this.finished = false;
	}

	clone()
	{
		const sprite = new Sprite(this.texture, this.frameWidth, this.frameHeight);
		for (const [name, anim] of Object.entries(this.animations))
		{
			sprite.animations[name] = {
				frames: anim.frames.slice(),
				fps: anim.fps,
				loop: anim.loop
			};
		}
		sprite.currentAnimation = this.currentAnimation;
		sprite.currentFrame = this.currentFrame;
		sprite.elapsed = this.elapsed;
		sprite.finished = this.finished;
		return sprite;
	}

	update(dt)
	{
		const anim = this.animations[this.currentAnimation];
		if (!anim || anim.frames.length === 0 || this.finished)
			return;

		const frameDuration = 1000 / Math.max(anim.fps, 0.001);
		this.elapsed += dt;
		while (this.elapsed >= frameDuration)
		{
			this.elapsed -= frameDuration;
			if (this.currentFrame + 1 < anim.frames.length)
			{
				this.currentFrame++;
			}
			else if (anim.loop)
			{
				this.currentFrame = 0;
			}
			else
			{
				this.finished = true;
				this.elapsed = 0;
				break;
			}
		}
	}

	getFrameRect()
	{
		const anim = this.animations[this.currentAnimation];
		let frame = 0;
		if (anim && anim.frames.length > 0)
			frame = anim.frames[Math.min(this.currentFrame, anim.frames.length - 1)];

		const cols = Math.max(1, Math.floor(this.texture.width / this.frameWidth));
		const col = frame % cols;
		const row = Math.floor(frame / cols);
		return {
			x: col * this.frameWidth,
			y: row * this.frameHeight,
			w: this.frameWidth,
			h: this.frameHeight
		};
	}

	render(x, y, width = this.frameWidth, height = this.frameHeight)
	{
		if (!programSpriteRenderer)
			programSpriteRenderer = new GlProgram(spriteVertexSource, spriteFragmentSource);

		const frame = this.getFrameRect();
		const vw = virtualWidth();
		const vh = virtualHeight();

		programSpriteRenderer.use();
		this.texture.use(gl.TEXTURE_2D, 0, programSpriteRenderer.loc_u_texture);
		gl.uniform2f(programSpriteRenderer.loc_u_bounds, vw, vh);
		gl.uniform2f(programSpriteRenderer.loc_u_pos, x, y);
		gl.uniform2f(programSpriteRenderer.loc_u_size, width, height);
		gl.uniform4f(programSpriteRenderer.loc_u_frame, frame.x, frame.y, frame.w, frame.h);
		gl.uniform2f(programSpriteRenderer.loc_u_texSize, this.texture.width, this.texture.height);

		screenQuad.use(programSpriteRenderer.loc_a_data);
		screenQuad.draw(1);
	}
}
