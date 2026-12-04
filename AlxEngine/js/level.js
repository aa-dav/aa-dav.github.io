class Level
{
	constructor(definition, maps)
	{
		if (!definition)
			throw new Error("Level: invalid definition");

		this.wallTypes = definition.walls || {};
		this.actorDefs = definition.actors || {};
		if (typeof this.actorDefs !== "object" || Array.isArray(this.actorDefs))
			throw new Error("Level: 'actors' must be an object keyed by actor type");

		this.foreground = new MapLayer(this.getMap(maps, definition.map, "foreground"), this.wallTypes);
		if (!this.foreground.hasWallsLayer)
			throw new Error("Level: foreground map must have a 'walls' layer");
		if (!this.foreground.hasActorsLayer)
			throw new Error("Level: foreground map must have an 'actors' layer");

		const layerGroups = definition.layers || {};
		if (typeof layerGroups !== "object" || Array.isArray(layerGroups))
			throw new Error("Level: 'layers' must be an object with 'front' and/or 'back' arrays");

		// "front" layers are drawn before the main map; "back" layers after it.
		// Array order is the drawing order, and either group may be empty or absent.
		this.frontLayers = this.parseLayers(layerGroups.front, "front", maps);
		this.backLayers = this.parseLayers(layerGroups.back, "back", maps);
	}

	parseLayers(layerDefs, groupName, maps)
	{
		if (layerDefs == null)
			return [];
		if (!Array.isArray(layerDefs))
			throw new Error("Level: '" + groupName + "' layers must be an array");

		return layerDefs.map((layerDef) =>
		{
			if (!layerDef || !layerDef.map)
				throw new Error("Level: a layer in '" + groupName + "' has no 'map' name");

			const factor = this.parseFactor(layerDef.factor, layerDef.map);
			const mapLayer = new MapLayer(this.getMap(maps, layerDef.map, groupName + " layer"), this.wallTypes);
			return { mapLayer, factor };
		});
	}

	getMap(maps, name, role)
	{
		const map = maps[name];
		if (!map)
			throw new Error("Level: " + role + " map resource not found: " + name);
		return map;
	}

	parseFactor(factor, mapName)
	{
		if (typeof factor === "number" && Number.isFinite(factor))
			return { x: factor, y: factor };

		if (factor && typeof factor === "object")
		{
			const x = Number(factor.x);
			const y = Number(factor.y);
			if (Number.isFinite(x) && Number.isFinite(y))
				return { x, y };
		}

		throw new Error("Level: invalid parallax factor for layer: " + mapName);
	}

	get playerSpawn()
	{
		return this.foreground.playerSpawn;
	}

	renderLayers(layers, tileMap, cameraX, cameraY)
	{
		for (const layer of layers)
		{
			layer.mapLayer.render(
				tileMap,
				Math.floor(cameraX * layer.factor.x),
				Math.floor(cameraY * layer.factor.y)
			);
		}
	}

	render(tileMap, cameraX, cameraY)
	{
		this.renderLayers(this.frontLayers, tileMap, cameraX, cameraY);
		this.foreground.render(tileMap, Math.floor(cameraX), Math.floor(cameraY));
		this.renderLayers(this.backLayers, tileMap, cameraX, cameraY);
	}
}
