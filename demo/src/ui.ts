import type { TimelineFXThreeComposer } from "timelinefx-web/three";
import type { ShowcaseScene } from "./scene.js";

export function mountShowcaseUI(
	showcase: ShowcaseScene,
	composer: TimelineFXThreeComposer | null,
	modeLabel: string
): { updateStats: (fps: number) => void } {
	const modeBadge = document.getElementById("mode-badge");
	if (modeBadge) {
		modeBadge.textContent = modeLabel;
	}

	const panelToggle = document.getElementById("panel-toggle") as HTMLButtonElement | null;
	const panelBody = document.getElementById("panel-body") as HTMLDivElement | null;
	if (panelToggle && panelBody) {
		panelToggle.addEventListener("click", () => {
			const collapsed = panelBody.classList.toggle("collapsed");
			panelToggle.textContent = collapsed ? "Show" : "Hide";
		});
	}

	const addToggle = (label: string, initial: boolean, onChange: (checked: boolean) => void): HTMLInputElement => {
		const row = document.createElement("label");
		row.className = "toggle-row";
		const span = document.createElement("span");
		span.textContent = label;
		const input = document.createElement("input");
		input.type = "checkbox";
		input.checked = initial;
		input.addEventListener("change", () => onChange(input.checked));
		row.append(span, input);
		panelBody?.append(row);
		return input;
	};

	const addSlider = (label: string, min: number, max: number, step: number, initial: number, format: (v: number) => string, onChange: (value: number) => void): HTMLInputElement => {
		const wrap = document.createElement("div");
		wrap.className = "slider-row";
		const header = document.createElement("div");
		header.className = "slider-label";
		const title = document.createElement("span");
		title.textContent = label;
		const readout = document.createElement("span");
		readout.textContent = format(initial);
		header.append(title, readout);
		const input = document.createElement("input");
		input.type = "range";
		input.min = String(min);
		input.max = String(max);
		input.step = String(step);
		input.value = String(initial);
		input.addEventListener("input", () => {
			const val = parseFloat(input.value);
			readout.textContent = format(val);
			onChange(val);
		});
		wrap.append(header, input);
		panelBody?.append(wrap);
		return input;
	};

	const addDivider = (): void => {
		const div = document.createElement("div");
		div.className = "divider";
		panelBody?.append(div);
	};

	addToggle("100k GPU Fountain", showcase.state.gpuFountainEnabled, (v) => showcase.setGPUFountainEnabled(v));
	addToggle("Ribbon & Blade Trails", showcase.state.trailsEnabled, (v) => showcase.setTrailsEnabled(v));
	addToggle("Baked .tfxsd Bursts", showcase.state.bakedBurstsEnabled, (v) => { showcase.state.bakedBurstsEnabled = v; });
	addToggle("Global Vortex Force", showcase.state.vortexEnabled, (v) => showcase.setVortexEnabled(v));
	const orbitCheckbox = addToggle("Auto-Orbit Camera", showcase.state.orbitCamera, (v) => { showcase.state.orbitCamera = v; });

	let bloomCheckbox: HTMLInputElement | null = null;
	if (composer) {
		bloomCheckbox = addToggle("HDR Bloom & Tonemap", showcase.state.bloomEnabled, (v) => {
			showcase.state.bloomEnabled = v;
			composer.setBloom({ enabled: v });
		});
	}

	addDivider();

	addSlider("Directional Light Angle", 0, 360, 1, showcase.state.lightAngleDegrees, (v) => `${Math.round(v)}°`, (v) => {
		showcase.updateLightAngle(v);
	});
	if (composer) {
		addSlider("Bloom Strength", 0, 1.2, 0.02, showcase.state.bloomStrength, (v) => v.toFixed(2), (v) => {
			showcase.state.bloomStrength = v;
			composer.setBloom({ strength: v });
		});
	}

	addDivider();

	const buttonGrid = document.createElement("div");
	buttonGrid.className = "button-grid";
	const addButton = (text: string, onClick: () => void, full = false): void => {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = full ? "btn full" : "btn";
		btn.textContent = text;
		btn.addEventListener("click", onClick);
		buttonGrid.append(btn);
	};
	addButton("Fire Burst", () => showcase.triggerRandomBurst());
	addButton("Shockwave", () => showcase.triggerCenterShockwave());
	addButton("Reload 2nd Library (Fireflies)", () => { void showcase.reloadSecondLibrary(); }, true);
	panelBody?.append(buttonGrid);

	addDivider();

	const links = document.createElement("div");
	links.className = "links";
	links.innerHTML = `<a href="./fps/">FPS Arena Demo &rarr;</a><a href="https://github.com/peterigz/timelinefxlib" target="_blank" rel="noopener">TimelineFXLib</a><a href="https://www.rigzsoft.co.uk/timelinefx" target="_blank" rel="noopener">Editor</a>`;
	panelBody?.append(links);

	//Keyboard shortcuts
	window.addEventListener("keydown", (event) => {
		if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
		if (event.code === "Space") {
			event.preventDefault();
			showcase.triggerRandomBurst();
		} else if (event.code === "KeyL") {
			void showcase.reloadSecondLibrary();
		} else if (event.code === "KeyB" && composer && bloomCheckbox) {
			showcase.state.bloomEnabled = !showcase.state.bloomEnabled;
			bloomCheckbox.checked = showcase.state.bloomEnabled;
			composer.setBloom({ enabled: showcase.state.bloomEnabled });
		} else if (event.code === "KeyO") {
			showcase.state.orbitCamera = !showcase.state.orbitCamera;
			orbitCheckbox.checked = showcase.state.orbitCamera;
		}
	});

	const statsLine = document.getElementById("stats-line");
	return {
		updateStats(fps: number): void {
			if (!statsLine) return;
			const diag = showcase.tfx.stage.getDiagnostics();
			const dropped = diag.gpu.droppedSpawns > 0n ? ` · dropped ${diag.gpu.droppedSpawns}` : "";
			statsLine.textContent = `${fps} fps · CPU ${diag.cpuParticles.toLocaleString()} · GPU ${diag.gpu.estimatedLive.toLocaleString()} (slots ${diag.gpu.slotsInUse.toLocaleString()})${dropped}`;
		}
	};
}
