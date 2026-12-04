let soundBuffers = {};
let audioContext = null;

function initAudio()
{
	if (!audioContext)
	{
		const Ctx = window.AudioContext || window.webkitAudioContext;
		if (Ctx)
			audioContext = new Ctx();
	}
	if (audioContext && audioContext.state === "suspended")
		audioContext.resume();
}

function loadSoundResource(resource)
{
	fetch(resourceUrl(resource.src))
		.then((response) =>
		{
			if (!response.ok)
				throw new Error("Failed to load sound resource: " + resource.src + " (status: " + response.status + ")");
			return response.arrayBuffer();
		})
		.then((buffer) =>
		{
			if (!audioContext)
				initAudio();
			if (!audioContext)
				throw new Error("Web Audio is not supported");
			return audioContext.decodeAudioData(buffer);
		})
		.then((decoded) =>
		{
			soundBuffers[resource.name] = decoded;
			onResourceLoad();
		})
		.catch((e) =>
		{
			console.error(e);
		});
}

function playSound(name, volume = 1.0)
{
	const buffer = soundBuffers[name];
	if (!buffer || !audioContext)
		return;

	if (audioContext.state === "suspended")
		audioContext.resume();

	const source = audioContext.createBufferSource();
	const gain = audioContext.createGain();
	gain.gain.value = volume;
	source.buffer = buffer;
	source.connect(gain);
	gain.connect(audioContext.destination);
	source.start(0);
}
