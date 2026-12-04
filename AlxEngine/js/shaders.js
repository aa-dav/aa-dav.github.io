class GlProgram
{
	vertexShader;
	fragmentShader;
	program;
	
	constructor(vertexSource, fragmentSource)
	{
		this.vertexShader = null;
		this.fragmentShader = null;
		this.program = null;

		try
		{
			this.vertexShader = this.createShader(gl.VERTEX_SHADER, vertexSource);
			this.fragmentShader = this.createShader(gl.FRAGMENT_SHADER, fragmentSource);

			this.program = gl.createProgram();
			if (!this.program)
				throw new Error("Failed to create WebGL program.");

			gl.attachShader(this.program, this.vertexShader);
			gl.attachShader(this.program, this.fragmentShader);
			gl.linkProgram(this.program);

			if (!gl.getProgramParameter(this.program, gl.LINK_STATUS))
			{
				const info = gl.getProgramInfoLog(this.program) || "Unknown error";
				throw new Error("Shader program link failed: " + info);
			}

			let attrCount = gl.getProgramParameter(this.program, gl.ACTIVE_ATTRIBUTES);
			for ( let i = 0; i < attrCount; i++ )
			{
				let attrib = gl.getActiveAttrib(this.program, i);
				let attribLocation = gl.getAttribLocation(this.program, attrib.name); 
				this[ "loc_" + attrib.name ] = attribLocation;
			}

			let unifCount = gl.getProgramParameter(this.program, gl.ACTIVE_UNIFORMS);
			for ( let i = 0; i < unifCount; i++ )
			{
				let uniform = gl.getActiveUniform(this.program, i);
				let uniformLocation = gl.getUniformLocation(this.program, uniform.name); 
				this[ "loc_" + uniform.name ] = uniformLocation;
			}
		}
		catch (e)
		{
			if (this.program)
				gl.deleteProgram(this.program);
			if (this.vertexShader)
				gl.deleteShader(this.vertexShader);
			if (this.fragmentShader)
				gl.deleteShader(this.fragmentShader);
			this.program = null;
			this.vertexShader = null;
			this.fragmentShader = null;
			console.error("GlProgram initialization failed:", e);
			throw e;
		}
	}

	createShader(type, source)
	{
		const shader = gl.createShader(type);
		if (!shader)
			throw new Error("Failed to create shader (type: " + type + ").");

		gl.shaderSource(shader, source);
		gl.compileShader(shader);

		if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
		{
			const info = gl.getShaderInfoLog(shader) || "Unknown error";
			const typeName = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
			gl.deleteShader(shader);
			throw new Error(typeName.charAt(0).toUpperCase() + typeName.slice(1) + " shader compilation failed: " + info);
		}

		return shader;
	}

	use()
	{
		gl.useProgram(this.program);
	};
};