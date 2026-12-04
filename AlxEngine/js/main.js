// Set to false to load resources exactly as listed, without a unique query suffix.
const APPEND_UNIQUE_TO_RESOURCE_URLS = true;
// Generated once before any resource is requested.
const RESOURCE_URL_UNIQUE = Date.now();

function resourceUrl(src)
{
	if (!APPEND_UNIQUE_TO_RESOURCE_URLS)
		return src;
	return src + (src.includes("?") ? "&" : "?") + RESOURCE_URL_UNIQUE;
}

let canvas;
let gl;
let loadedResources = 0;
let images = {};
let maps = {};
let spriteDefs = {};
let levelDefs = {};

let resources = [ 
	{ type: "img", name: "tileset01", src: "data/tileset-01.bmp" },
	{ type: "map", name: "map01", src: "data/map-01.tmx" },
	{ type: "map", name: "map01bg", src: "data/map-01-bg.tmx" },
	{ type: "img", name: "tileset02", src: "data/dwd-01.bmp" },
	{ type: "map", name: "map02", src: "data/dwd-01.tmx" },
	{ type: "map", name: "map02bg", src: "data/dwd-01-bg.tmx" },
	{ type: "img", name: "playerSprite", src: "data/sprite-player.bmp" },
	{ type: "sprite", name: "player", src: "data/player.sprite.json" },
	{ type: "img", name: "bulletSprite", src: "data/sprite-bullet.bmp" },
	{ type: "sprite", name: "bullet", src: "data/bullet.sprite.json" },
	{ type: "img", name: "grenadeSprite", src: "data/sprite-grenade.bmp" },
	{ type: "sprite", name: "grenade", src: "data/grenade.sprite.json" },
	{ type: "img", name: "explosionSprite", src: "data/sprite-explosion.bmp" },
	{ type: "sprite", name: "explosion", src: "data/explosion.sprite.json" },
	{ type: "level", name: "level01", src: "data/level-01.json" },
	{ type: "sound", name: "jump", src: "data/sound-jump.wav" },
	{ type: "sound", name: "land", src: "data/sound-land.wav" },
	{ type: "sound", name: "step", src: "data/sound-step.wav" }
	];

let texTileMap;
let screenQuad;
let time = 0;
let mainLayer;
let level;
let actorSystem;
let vpx = 0;
let vpy = 0;
let scaleFactor = 1;
let keysState = { up: 0, down: 0, right: 0, left: 0, fire: 0, jump: 0, jumpPressed: 0, shootPressed: 0, grenadePressed: 0 };
let player;
let lastTimeStamp = 0;

function virtualWidth()
{
	return canvas.width / scaleFactor;
}

function virtualHeight()
{
	return canvas.height / scaleFactor;
}

function onResourceLoad()
{
	loadedResources++;
	if ( loadedResources == resources.length )
		appInit();
};

function onMapReadyStateChange(event, resource)
{
	if (event.target.readyState != 4)
		return;

	if (event.target.status === 0 || (event.target.status >= 200 && event.target.status < 300))
	{
		onResourceLoad();
	}
	else
	{
		console.error("Failed to load map resource: " + resource.src + " (status: " + event.target.status + ")");
	}
};

function loadImageResource(resource)
{
	const item = new Image();
	images[resource.name] = item;
	item.onload = onResourceLoad;
	item.onerror = () => console.error("Failed to load image resource: " + resource.src);
	item.src = resourceUrl(resource.src);
}

function loadMapResource(resource)
{
	const item = new XMLHttpRequest();
	maps[resource.name] = item;
	item.overrideMimeType("text/xml");
	item.onreadystatechange = (event) => onMapReadyStateChange(event, resource);
	item.onerror = () => console.error("Failed to load map resource: " + resource.src);
	try
	{
		item.open("GET", resourceUrl(resource.src));
		item.send(null);
	}
	catch (e)
	{
		console.error("Failed to request map resource: " + resource.src, e);
	}
}

function loadSpriteDefResource(resource)
{
	fetch(resourceUrl(resource.src))
		.then((response) =>
		{
			if (!response.ok)
				throw new Error("Failed to load sprite resource: " + resource.src + " (status: " + response.status + ")");
			return response.json();
		})
		.then((def) =>
		{
			spriteDefs[resource.name] = def;
			onResourceLoad();
		})
		.catch((e) =>
		{
			console.error(e);
		});
}

function loadLevelDefResource(resource)
{
	fetch(resourceUrl(resource.src))
		.then((response) =>
		{
			if (!response.ok)
				throw new Error("Failed to load level resource: " + resource.src + " (status: " + response.status + ")");
			return response.json();
		})
		.then((def) =>
		{
			levelDefs[resource.name] = def;
			onResourceLoad();
		})
		.catch((e) =>
		{
			console.error(e);
		});
}

function appLoadResources(event)
{
	for (const resource of resources)
	{
		if ( resource.type == "img" )
		{
			loadImageResource(resource);
		}
		else if ( resource.type == "map" )
		{
			loadMapResource(resource);
		}
		else if ( resource.type == "sprite" )
		{
			loadSpriteDefResource(resource);
		}
		else if ( resource.type == "level" )
		{
			loadLevelDefResource(resource);
		}
		else if ( resource.type == "sound" )
		{
			loadSoundResource(resource);
		}
		else
		{
			console.error("Unknown resource type: " + resource.type + " (" + resource.name + ")");
		};
	};
};

function clamp(value, min, max)
{
	if (max < min)
		return min;
	return Math.max(min, Math.min(value, max));
}

function updateCamera()
{
	const virtWidth = virtualWidth();
	const virtHeight = virtualHeight();
	const worldWidth = mainLayer.width * mainLayer.tileSize;
	const worldHeight = mainLayer.height * mainLayer.tileSize;
	const maxCameraX = Math.max(0, worldWidth - virtWidth);
	const maxCameraY = Math.max(0, worldHeight - virtHeight);
	const marginX = virtWidth / 3;
	const marginY = virtHeight / 3;

	let playerScreenX = player.x - vpx;
	let playerScreenY = player.y - vpy;

	if (playerScreenX < marginX)
		vpx = player.x - marginX;
	else if (playerScreenX + player.width > virtWidth - marginX)
		vpx = player.x + player.width - (virtWidth - marginX);

	if (playerScreenY < marginY)
		vpy = player.y - marginY;
	else if (playerScreenY + player.height > virtHeight - marginY)
		vpy = player.y + player.height - (virtHeight - marginY);

	vpx = clamp(vpx, 0, maxCameraX);
	vpy = clamp(vpy, 0, maxCameraY);

	// If the world is smaller than viewport, keep camera at edge.
	// Re-clamp player into visible world/camera bounds for stability.
	player.x = clamp(player.x, vpx, vpx + Math.max(0, virtWidth - player.width));
	player.y = clamp(player.y, vpy, vpy + Math.max(0, virtHeight - player.height));
}

function tick( timeStamp )
{
	if ( gl == null )
		return;

	if (!lastTimeStamp)
		lastTimeStamp = timeStamp;
	let dt = timeStamp - lastTimeStamp;
	lastTimeStamp = timeStamp;
	dt = Math.min(dt, 50);

	time += 1;

	player.update(dt, keysState, mainLayer);

	if (!player.dead)
	{
		if (keysState.shootPressed)
		{
			keysState.shootPressed = 0;
			actorSystem.spawnBullet(player);
		}
		if (keysState.grenadePressed)
		{
			keysState.grenadePressed = 0;
			actorSystem.spawnGrenade(player);
		}
	}
	else
	{
		keysState.shootPressed = 0;
		keysState.grenadePressed = 0;
	}

	actorSystem.update(dt, mainLayer);
	updateCamera();

	level.render(texTileMap, vpx, vpy);
	player.render(Math.floor(vpx), Math.floor(vpy));
	actorSystem.render(Math.floor(vpx), Math.floor(vpy));

	window.requestAnimationFrame( tick );
};

function keyDown(evt)
{
	initAudio();

	// Continous keys
	if( evt.key == 'ArrowLeft' )
	{
		keysState.left = 1;
	}
	else if( evt.key == 'ArrowRight' )
	{
		keysState.right = 1;
	}
	else if( evt.key == 'ArrowUp' )
	{
		keysState.up = 1;
	}
	else if( evt.key == 'ArrowDown' )
	{
		keysState.down = 1;
	}
	else if( evt.key == ' ' || evt.code == 'Space' )
	{
		if (!evt.repeat)
			keysState.jumpPressed = 1;
	}
	else if( evt.code == 'KeyX' || evt.key == 'x' || evt.key == 'X' )
	{
		if (!evt.repeat)
			keysState.shootPressed = 1;
	}
	else if( evt.code == 'KeyC' || evt.key == 'c' || evt.key == 'C' )
	{
		if (!evt.repeat)
			keysState.grenadePressed = 1;
	}
	// Activation keys
	else if( evt.key == '1' )
	{
		scaleFactor = 1;
	}
	else if( evt.key == '2' )
	{
		scaleFactor = 2;
	}
	else if( evt.key == '3' )
	{
		scaleFactor = 3;
	}
	else if( evt.key == '4' )
	{
		scaleFactor = 4;
	}
}

function keyUp(evt)
{
	if( evt.key == 'ArrowLeft' )
	{
		keysState.left = 0;
	}
	else if( evt.key == 'ArrowRight' )
	{
		keysState.right = 0;
	}
	else if( evt.key == 'ArrowUp' )
	{
		keysState.up = 0;
	}
	else if( evt.key == 'ArrowDown' )
	{
		keysState.down = 0;
	}
}

function appInit()
{
	let body = document.getElementById("idBody"); 
	canvas = document.getElementById("canvas"); 
	canvas.width = body.clientWidth - 4;
	canvas.height = body.clientHeight - 4;
	
	gl = canvas.getContext("webgl2"); 
	if ( !gl ) 
	{ 
		alert("Your browser does not support WebGL 2!"); 
		return;
	} 

	texTileMap = new GlTexture();
	texTileMap.initRGBA2D(gl.NEAREST, gl.CLAMP_TO_EDGE, images.tileset01);

	screenQuad = new ScreenQuad();

	const levelDef = levelDefs.level01;
	if (!levelDef)
	{
		console.error("Level resource 'level01' not found");
		return;
	}
	level = new Level(levelDef, maps);
	mainLayer = level.foreground;
	actorSystem = new ActorSystem(level.actorDefs, spriteDefs);

	const playerDef = spriteDefs.player;
	const playerSprite = Sprite.fromDefinition(playerDef);
	const spawn = level.playerSpawn;
	const spawnX = spawn && Number.isFinite(spawn.x) ? spawn.x : 64;
	const spawnY = spawn && Number.isFinite(spawn.y) ? spawn.y : 0;
	const spawnW = spawn && Number.isFinite(spawn.width) ? spawn.width : playerDef.frameWidth;
	const spawnH = spawn && Number.isFinite(spawn.height) ? spawn.height : playerDef.frameHeight;
	player = new Player(playerSprite, spawnX, spawnY, spawnW, spawnH, 180);

	vpx = 0;
	vpy = Math.floor((mainLayer.height * mainLayer.tileSize - virtualHeight()) / 2);
	updateCamera();

	gl.disable(gl.CULL_FACE);
	gl.disable(gl.DEPTH_TEST);

	document.addEventListener('keydown', keyDown);
	document.addEventListener('keyup', keyUp);
  
	window.requestAnimationFrame( tick );
};