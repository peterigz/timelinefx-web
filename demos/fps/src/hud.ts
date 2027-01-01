import type { TimelineFXToneMappingMode } from "timelinefx-web/three";
import { getAreaEffectName, getWeaponSpec } from "./config.js";
import type { FpsEffectsStats } from "./effects.js";
import { AreaEffectType, WeaponType, type GameState } from "./types.js";

export interface FpsHudCallbacks {
	onRequestPlay: () => void;
	onResume: () => void;
	onSelectWeapon: (weapon: WeaponType) => void;
	onSelectAreaEffect: (area: AreaEffectType) => void;
	onToggleDrones: () => void;
	onToggleMute: () => void;
	onToggleBloom: () => void;
	onToggleSoftParticles: () => void;
	onToggleDepthCollision: () => void;
	onCycleToneMapping: () => void;
}

export interface FpsHudController {
	update(
		game: GameState,
		stats: FpsEffectsStats,
		fps: number,
		masterVolume: number,
		muted: boolean,
		bloomEnabled: boolean,
		softParticlesEnabled: boolean,
		depthCollisionEnabled: boolean,
		toneMappingMode: TimelineFXToneMappingMode
	): void;
	showFallback(message: string): void;
	setLoadingMessage(message: string | null): void;
}

const TONE_MAP_LABELS: Record<TimelineFXToneMappingMode, string> = {
	"aces": "N Tone: ACES",
	"uncharted2": "N Tone: Uncharted 2",
	"uncharted2-filmic": "N Tone: Filmic Bloom"
};

const WEAPON_LABELS = ["1 MG", "2 Plasma", "3 Rocket", "4 Laser"];
const AREA_OPTIONS: readonly { type: AreaEffectType; label: string }[] = [
	{ type: AreaEffectType.None, label: "5 None" },
	{ type: AreaEffectType.Snow, label: "6 Snow" },
	{ type: AreaEffectType.Embers, label: "7 Embers" },
	{ type: AreaEffectType.Ash, label: "8 Ash" }
];

export function mountFpsHud(callbacks: FpsHudCallbacks): FpsHudController {
	const crosshair = document.getElementById("crosshair") as HTMLImageElement | null;
	const overlay = document.getElementById("center-overlay") as HTMLDivElement | null;
	const overlayTitle = document.getElementById("overlay-title") as HTMLHeadingElement | null;
	const overlaySubtitle = document.getElementById("overlay-subtitle") as HTMLParagraphElement | null;
	const overlayButton = document.getElementById("overlay-action") as HTMLButtonElement | null;
	const fallback = document.getElementById("fallback") as HTMLDivElement | null;
	const fallbackText = document.getElementById("fallback-text") as HTMLParagraphElement | null;

	const weaponReadout = document.getElementById("hud-weapon");
	const areaReadout = document.getElementById("hud-area");
	const dronesReadout = document.getElementById("hud-drones");
	const audioReadout = document.getElementById("hud-audio");
	const statsReadout = document.getElementById("hud-stats");
	const quickWeaponRow = document.getElementById("quick-weapons");
	const quickAreaRow = document.getElementById("quick-areas");
	const quickDronesBtn = document.getElementById("quick-drones") as HTMLButtonElement | null;
	const quickMuteBtn = document.getElementById("quick-mute") as HTMLButtonElement | null;
	const quickBloomBtn = document.getElementById("quick-bloom") as HTMLButtonElement | null;
	const quickSoftBtn = document.getElementById("quick-soft") as HTMLButtonElement | null;
	const quickCollisionBtn = document.getElementById("quick-collision") as HTMLButtonElement | null;
	const quickTonemapBtn = document.getElementById("quick-tonemap") as HTMLButtonElement | null;

	const weaponButtons: HTMLButtonElement[] = [];
	if (quickWeaponRow) {
		for (let i = 0; i < WeaponType.Count; i++) {
			const weaponType = i as WeaponType;
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "chip";
			btn.textContent = WEAPON_LABELS[i];
			btn.addEventListener("click", (e) => {
				e.stopPropagation();
				callbacks.onSelectWeapon(weaponType);
			});
			quickWeaponRow.append(btn);
			weaponButtons.push(btn);
		}
	}

	const areaButtons: HTMLButtonElement[] = [];
	if (quickAreaRow) {
		for (const opt of AREA_OPTIONS) {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "chip";
			btn.textContent = opt.label;
			btn.addEventListener("click", (e) => {
				e.stopPropagation();
				callbacks.onSelectAreaEffect(opt.type);
			});
			quickAreaRow.append(btn);
			areaButtons.push(btn);
		}
	}

	quickDronesBtn?.addEventListener("click", (e) => {
		e.stopPropagation();
		callbacks.onToggleDrones();
	});
	quickMuteBtn?.addEventListener("click", (e) => {
		e.stopPropagation();
		callbacks.onToggleMute();
	});
	quickBloomBtn?.addEventListener("click", (e) => {
		e.stopPropagation();
		callbacks.onToggleBloom();
	});
	quickSoftBtn?.addEventListener("click", (e) => {
		e.stopPropagation();
		callbacks.onToggleSoftParticles();
	});
	quickCollisionBtn?.addEventListener("click", (e) => {
		e.stopPropagation();
		callbacks.onToggleDepthCollision();
	});
	quickTonemapBtn?.addEventListener("click", (e) => {
		e.stopPropagation();
		callbacks.onCycleToneMapping();
	});

	let isPausedOverlay = false;
	let isLoading = true;

	overlayButton?.addEventListener("click", (e) => {
		e.stopPropagation();
		if (isLoading) return;
		if (isPausedOverlay) {
			callbacks.onResume();
		} else {
			callbacks.onRequestPlay();
		}
	});

	return {
		update(
			game,
			stats,
			fps,
			masterVolume,
			muted,
			bloomEnabled,
			softParticlesEnabled,
			depthCollisionEnabled,
			toneMappingMode
		) {
			const spec = getWeaponSpec(game.player.currentWeaponType);
			if (weaponReadout) {
				weaponReadout.textContent = spec.name;
			}
			if (areaReadout) {
				areaReadout.textContent = getAreaEffectName(game.areaEffect);
			}
			if (dronesReadout) {
				dronesReadout.textContent = game.dronesEnabled
					? `${game.drones.length} active · ${game.dronesDestroyed} kills`
					: `Off · ${game.dronesDestroyed} kills`;
			}
			if (audioReadout) {
				const volPct = Math.round(masterVolume * 100);
				audioReadout.textContent = muted ? `Muted (${volPct}%)` : `${volPct}%`;
			}
			if (statsReadout) {
				statsReadout.textContent =
					`${fps} fps · CPU ${stats.cpuParticles.toLocaleString()} · GPU ${stats.gpuParticles.toLocaleString()} · Ribbons ${stats.ribbons.toLocaleString()}`;
			}

			for (let i = 0; i < weaponButtons.length; i++) {
				weaponButtons[i].classList.toggle("active", i === game.player.currentWeaponType);
			}
			for (let i = 0; i < areaButtons.length; i++) {
				areaButtons[i].classList.toggle("active", AREA_OPTIONS[i].type === game.areaEffect);
			}
			if (quickDronesBtn) {
				quickDronesBtn.classList.toggle("active", game.dronesEnabled);
				quickDronesBtn.textContent = game.dronesEnabled ? "T Drones: On" : "T Drones: Off";
			}
			if (quickMuteBtn) {
				quickMuteBtn.classList.toggle("active", !muted);
				quickMuteBtn.textContent = muted ? "M Audio: Muted" : `M Audio: ${Math.round(masterVolume * 100)}%`;
			}
			if (quickBloomBtn) {
				quickBloomBtn.classList.toggle("active", bloomEnabled);
				quickBloomBtn.textContent = bloomEnabled ? "B Bloom: On" : "B Bloom: Off";
			}
			if (quickSoftBtn) {
				quickSoftBtn.classList.toggle("active", softParticlesEnabled);
				quickSoftBtn.textContent = softParticlesEnabled ? "V Soft: On" : "V Soft: Off";
			}
			if (quickCollisionBtn) {
				quickCollisionBtn.classList.toggle("active", depthCollisionEnabled);
				quickCollisionBtn.textContent = depthCollisionEnabled ? "C Collide: On" : "C Collide: Off";
			}
			if (quickTonemapBtn) {
				quickTonemapBtn.textContent = TONE_MAP_LABELS[toneMappingMode];
			}

			if (crosshair) {
				crosshair.style.opacity = !isLoading && game.mouseCaptured && !game.paused ? "0.92" : "0.28";
			}

			if (overlay && !isLoading) {
				if (game.paused) {
					isPausedOverlay = true;
					overlay.style.display = "flex";
					if (overlayTitle) overlayTitle.textContent = "Paused";
					if (overlaySubtitle) overlaySubtitle.textContent = "Simulation, TimelineFX particles, and audio are frozen.";
					if (overlayButton) {
						overlayButton.textContent = "Resume (P)";
						overlayButton.style.display = "inline-flex";
					}
				} else if (!game.mouseCaptured) {
					isPausedOverlay = false;
					overlay.style.display = "flex";
					if (overlayTitle) overlayTitle.textContent = "TimelineFX FPS Showcase";
					if (overlaySubtitle) overlaySubtitle.textContent = "Click to capture mouse and enter the arena. Press Esc anytime to unlock.";
					if (overlayButton) {
						overlayButton.textContent = "Click to Play";
						overlayButton.style.display = "inline-flex";
					}
				} else {
					overlay.style.display = "none";
				}
			}
		},

		setLoadingMessage(message) {
			isLoading = message !== null;
			if (!overlay) return;
			if (message !== null) {
				overlay.style.display = "flex";
				if (overlayTitle) overlayTitle.textContent = "Loading Arena...";
				if (overlaySubtitle) overlaySubtitle.textContent = message;
				if (overlayButton) overlayButton.style.display = "none";
			}
		},

		showFallback(message) {
			isLoading = false;
			if (overlay) overlay.style.display = "none";
			if (fallbackText) fallbackText.textContent = message;
			if (fallback) fallback.style.display = "flex";
		}
	};
}
