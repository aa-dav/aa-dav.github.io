let programTileRenderer;

let tileRendererVertexSource = `#version 300 es
	precision highp float;
	precision highp int;
	precision highp usampler2D;
	uniform vec2 u_bounds;
	uniform vec2 u_start_pos;
	uniform vec2 u_step_x;
	uniform vec2 u_step_y;
	uniform int u_width_in_tiles;
	uniform ivec2 u_tex_size_in_tiles;
	uniform ivec2 u_top_tile;
	in vec2 a_data;
	out vec2 v_tex;
	uniform usampler2D u_textureMap;
	int posMod(int x, int y)
	{
		int ret = x % y;
		if (ret < 0)
			ret += y;
		return ret;
	}
	void main()
	{
		ivec2 tile_base = ivec2( gl_InstanceID % u_width_in_tiles, gl_InstanceID / u_width_in_tiles );
		vec2 coords = u_start_pos + (float( tile_base.x ) + a_data.x) * u_step_x + (float( tile_base.y ) + a_data.y) * u_step_y;
		ivec2 tex_size = textureSize( u_textureMap, 0 );
		ivec2 tex_fetch = ivec2( posMod((tile_base.x + u_top_tile.x), tex_size.x), posMod((tile_base.y + u_top_tile.y), tex_size.y) );
		int tile_num = int( texelFetch( u_textureMap, tex_fetch, 0 ).r ) - 1;
		vec2 tex_base = vec2( float( tile_num % u_tex_size_in_tiles.x ), float( tile_num / u_tex_size_in_tiles.x ) );
		v_tex = (tex_base + a_data) / vec2( u_tex_size_in_tiles );
		gl_Position = vec4( mix( -1.0, +1.0, (coords.x) / u_bounds.x ),
					mix( +1.0, -1.0, (coords.y) / u_bounds.y ), 0.0, 1.0 );
	}`;

let tileRendererFragmentSource = `#version 300 es
	precision highp float;
	uniform sampler2D u_texture;
	in vec2 v_tex;
	out vec4 color;
	void main()
	{
		color = texture( u_texture, v_tex );
		if ( color == vec4(1.0, 0.0, 1.0, 1.0) )
			discard;
	}`;

class MapLayer
{
	width;
	height;
	mapArray;
	texMap;
	tileSize;
	wallsArray;
	wallTypes;
	hasWallsLayer;
	hasActorsLayer;

	constructor(mapResource, wallTypes)
	{
		this.wallTypes = this.normalizeWallTypes(wallTypes);

		if ( !programTileRenderer )
			programTileRenderer = new GlProgram(tileRendererVertexSource, tileRendererFragmentSource);

		const mapXML = mapResource && mapResource.responseXML ? mapResource.responseXML : mapResource;
		if (!mapXML)
			throw new Error("MapLayer: invalid map resource");

		const mapLayer = mapXML.querySelector("layer[name='map']");
		if (!mapLayer)
			throw new Error("MapLayer: required layer 'map' not found");

		const mapDataNode = mapXML.querySelector("layer[name='map'] > data");
		if (!mapDataNode)
			throw new Error("MapLayer: map data not found");

		this.width = parseInt(mapLayer.getAttribute("width"));
		this.height = parseInt(mapLayer.getAttribute("height"));
		const mapTileSet = mapXML.querySelector("tileset");
		this.tileSize = parseInt(mapTileSet.getAttribute("tilewidth"));

		this.mapArray = this.parseLayerData(mapDataNode.textContent);
		this.texMap = new GlTexture();
		this.texMap.initCustom2D(gl.NEAREST, gl.CLAMP_TO_EDGE, gl.R16UI, this.width, this.height, gl.RED_INTEGER, gl.UNSIGNED_SHORT, this.mapArray);

		this.wallsArray = null;
		this.hasWallsLayer = false;
		// The level's object layer is always named "actors".
		const actorsLayer = mapXML.querySelector("objectgroup[name='actors']");
		this.hasActorsLayer = !!actorsLayer;
		const wallsLayer = mapXML.querySelector("layer[name='walls']");
		if (wallsLayer)
		{
			this.hasWallsLayer = true;
			const wallsDataNode = mapXML.querySelector("layer[name='walls'] > data");
			const wallsWidth = parseInt(wallsLayer.getAttribute("width"));
			const wallsHeight = parseInt(wallsLayer.getAttribute("height"));
			if (wallsWidth !== this.width || wallsHeight !== this.height)
				console.error("MapLayer: walls layer size does not match map layer size");
			if (wallsDataNode)
				this.wallsArray = this.parseLayerData(wallsDataNode.textContent);
		}

		this.playerSpawn = null;
		const playerObj = actorsLayer
			? actorsLayer.querySelector("object[type='player']")
			: null;
		if (playerObj)
		{
			const x = parseFloat(playerObj.getAttribute("x"));
			const y = parseFloat(playerObj.getAttribute("y"));
			const w = parseFloat(playerObj.getAttribute("width"));
			const h = parseFloat(playerObj.getAttribute("height"));
			const hasWidth = Number.isFinite(w) && w > 0;
			const hasHeight = Number.isFinite(h) && h > 0;
			// Tile-based entries in Tiled use bottom-left x/y; convert to top-left for the engine.
			const isTileObject = playerObj.hasAttribute("gid");
			this.playerSpawn = {
				x: Number.isFinite(x) ? x : 0,
				y: isTileObject && hasHeight ? y - h : (Number.isFinite(y) ? y : 0),
				width: hasWidth ? w : null,
				height: hasHeight ? h : null
			};
		}
	}

	normalizeWallTypes(wallTypes)
	{
		const result = {};
		for (const [type, value] of Object.entries(wallTypes || {}))
		{
			const tiles = Array.isArray(value) ? value : [value];
			result[type] = new Set(tiles.map((tile) => Number(tile)));
		}
		return result;
	}

	hasWallType(type, tile)
	{
		return this.wallTypes[type] ? this.wallTypes[type].has(tile) : false;
	}

	parseLayerData(text)
	{
		const parts = text.replaceAll("\n", "").replaceAll("\r", "").replaceAll(" ", "").split(",");
		const arr = new Uint16Array(parts.length);
		for (let i = 0; i < parts.length; i++)
			arr[i] = parseInt(parts[i]) || 0;
		return arr;
	}

	getTile(array, tx, ty)
	{
		if (!array) return 0;
		if (tx < 0 || ty < 0 || tx >= this.width || ty >= this.height)
			return 0;
		return array[ty * this.width + tx] || 0;
	}

	getWall(tx, ty)
	{
		return this.getTile(this.wallsArray, tx, ty);
	}

	isSolid(tile)
	{
		return this.hasWallType("solid", tile);
	}

	isSlopeUp(tile)
	{
		return this.hasWallType("slopeUp", tile);
	}

	isSlopeDown(tile)
	{
		return this.hasWallType("slopeDown", tile);
	}

	isSlope(tile)
	{
		return this.isSlopeUp(tile) || this.isSlopeDown(tile);
	}

	isDiagCeilDown(tile)
	{
		return this.hasWallType("diagCeilDown", tile);
	}

	isDiagCeilUp(tile)
	{
		return this.hasWallType("diagCeilUp", tile);
	}

	isCeiling(tile)
	{
		return this.isDiagCeilDown(tile) || this.isDiagCeilUp(tile);
	}

	isDeadly(tile)
	{
		return this.hasWallType("deadly", tile);
	}

	isLadder(tile)
	{
		return this.hasWallType("ladder", tile);
	}

	// Body collision: full solid blocks and diagonal ceilings.
	// Slopes are not body blockers; they are handled as walkable floor surfaces.
	isPointBlocked(tile, localX, localY)
	{
		const s = this.tileSize;
		const x = Math.max(0, Math.min(s - 0.001, localX));
		const y = Math.max(0, Math.min(s - 0.001, localY));

		if (this.isSolid(tile)) return true;
		if (this.isDeadly(tile)) return true;
		if (this.isDiagCeilDown(tile))
			return y <= x; // solid above a boundary that goes down
		if (this.isDiagCeilUp(tile))
			return (x + y) <= s; // solid above a boundary that goes up
		return false;
	}

	rectHitsDeadly(x, y, w, h)
	{
		if (!this.wallsArray) return false;
		const s = this.tileSize;
		const left = Math.floor(x / s);
		const right = Math.floor((x + w) / s);
		const top = Math.floor(y / s);
		const bottom = Math.floor((y + h) / s);
		for (let ty = top; ty <= bottom; ty++)
		{
			for (let tx = left; tx <= right; tx++)
			{
				const tile = this.getWall(tx, ty);
				if (this.isDeadly(tile) && this.rectIntersectsTile(x, y, w, h, tx, ty, tile))
					return true;
			}
		}
		return false;
	}

	rectTouchesLadder(x, y, w, h)
	{
		if (!this.wallsArray) return false;
		const s = this.tileSize;
		const left = Math.floor(x / s);
		const right = Math.floor((x + w) / s);
		const top = Math.floor(y / s);
		const bottom = Math.floor((y + h) / s);
		for (let ty = top; ty <= bottom; ty++)
			for (let tx = left; tx <= right; tx++)
				if (this.isLadder(this.getWall(tx, ty)))
					return true;
		return false;
	}

	rectIntersectsTile(x, y, w, h, tx, ty, tile)
	{
		const s = this.tileSize;
		const tileX = tx * s;
		const tileY = ty * s;
		const overlapLeft = Math.max(x, tileX);
		const overlapRight = Math.min(x + w, tileX + s);
		const overlapTop = Math.max(y, tileY);
		const overlapBottom = Math.min(y + h, tileY + s);
		if (overlapRight <= overlapLeft || overlapBottom <= overlapTop)
			return false;

		// Sample a few points inside the overlap for diagonal accuracy.
		const xs = [overlapLeft + 0.01, (overlapLeft + overlapRight) / 2, overlapRight - 0.01];
		const ys = [overlapTop + 0.01, (overlapTop + overlapBottom) / 2, overlapBottom - 0.01];
		for (const px of xs)
			for (const py of ys)
				if (this.isPointBlocked(tile, px - tileX, py - tileY))
					return true;
		return false;
	}

	isRectBlocked(x, y, w, h)
	{
		if (!this.wallsArray) return false;
		const s = this.tileSize;
		const left = Math.floor(x / s);
		const right = Math.floor((x + w) / s);
		const top = Math.floor(y / s);
		const bottom = Math.floor((y + h) / s);

		for (let ty = top; ty <= bottom; ty++)
		{
			for (let tx = left; tx <= right; tx++)
			{
				const tile = this.getWall(tx, ty);
				if (tile === 0 || this.isLadder(tile) || this.isDeadly(tile))
					continue;
				if (this.isSlope(tile))
					continue; // slopes are handled through getFloorYAt()
				if (this.rectIntersectsTile(x, y, w, h, tx, ty, tile))
					return true;
			}
		}
		return false;
	}

	// Top surface of a floor tile at a given world X coordinate.
	getSurfaceY(tile, tx, ty, x)
	{
		const s = this.tileSize;
		if (this.isSolid(tile))
			return ty * s;
		const localX = x - tx * s;
		if (this.isSlopeUp(tile))
			return ty * s + (s - localX);
		if (this.isSlopeDown(tile))
			return ty * s + localX;
		return null;
	}

	// Walkable floor surface under a body footprint near fromY.
	// width > 0 samples the footprint edges and tile boundaries. Slopes take
	// priority and the highest slope wins, so a wide body cannot sink into
	// the rising side of a slope. Flat/solid floors use the closest surface.
	getFloorYAt(x, fromY, width = 0, maxUp = this.tileSize + 1, maxDown = this.tileSize + 1)
	{
		if (!this.wallsArray)
			return null;

		const s = this.tileSize;
		const sampleXs = [];
		if (width > 0)
		{
			const left = x - width / 2;
			const right = x + width / 2;
			sampleXs.push(left, left + 0.01, x, right - 0.01, right);
			// The highest point of a 45-degree slope is at a footprint edge or
			// at a tile boundary, so include both sides of every boundary.
			for (let bx = Math.ceil(left / s) * s; bx < right; bx += s)
			{
				sampleXs.push(Math.max(left, bx - 0.01), Math.min(right, bx + 0.01));
			}
		}
		else
		{
			sampleXs.push(x);
		}
		const top = Math.floor((fromY - maxUp) / s);
		const bottom = Math.floor((fromY + maxDown) / s);
		let bestFlat = null;
		let bestSlope = null;

		for (const sampleX of sampleXs)
		{
			const tx = Math.floor(sampleX / s);
			for (let ty = top; ty <= bottom; ty++)
			{
				const tile = this.getWall(tx, ty);
				if (!tile)
					continue;
				const surfaceY = this.getSurfaceY(tile, tx, ty, sampleX);
				if (surfaceY === null)
					continue;
				if (surfaceY < fromY - maxUp - 0.001 || surfaceY > fromY + maxDown + 0.001)
					continue;

				const candidate = { y: surfaceY, tile, tx, ty };
				if (this.isSlope(tile))
				{
					if (!bestSlope || candidate.y < bestSlope.y)
						bestSlope = candidate;
				}
				else if (!bestFlat || Math.abs(candidate.y - fromY) < Math.abs(bestFlat.y - fromY))
				{
					bestFlat = candidate;
				}
			}
		}
		return bestSlope || bestFlat;
	}

	render(tileMap, x, y)
	{
		let virtWidth = virtualWidth();
		let virtHeight = virtualHeight();

		let viewPortWidthInTiles = Math.floor(((virtWidth + this.tileSize - 1) / this.tileSize));
		let viewPortHeightInTiles = Math.floor(((virtHeight + this.tileSize - 1) / this.tileSize));

		programTileRenderer.use();
		tileMap.use(gl.TEXTURE_2D, 0, programTileRenderer.loc_u_texture);
		this.texMap.use(gl.TEXTURE_2D, 1, programTileRenderer.loc_u_textureMap);
		
		gl.uniform2f(programTileRenderer.loc_u_bounds,			virtWidth, virtHeight);
		gl.uniform2f(programTileRenderer.loc_u_start_pos,		-(x % this.tileSize),	-(y % this.tileSize));
		gl.uniform2f(programTileRenderer.loc_u_step_x,			this.tileSize,	0);
		gl.uniform2f(programTileRenderer.loc_u_step_y,			0,		this.tileSize);
		gl.uniform1i(programTileRenderer.loc_u_width_in_tiles,		viewPortWidthInTiles + 1);
		gl.uniform2i(programTileRenderer.loc_u_tex_size_in_tiles,	tileMap.width / this.tileSize, tileMap.height / this.tileSize);
		gl.uniform2i(programTileRenderer.loc_u_top_tile,		x / this.tileSize, y / this.tileSize);

		screenQuad.use(programTileRenderer.loc_a_data);
		screenQuad.draw( (viewPortWidthInTiles + 1) * (viewPortHeightInTiles + 1) );
	}
}