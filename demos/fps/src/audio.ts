import * as THREE from "three";
import {
	AUDIO_AMBIENCE_FADE_SECONDS,
	AUDIO_AMBIENCE_VOLUME,
	AUDIO_DEFAULT_MASTER_VOLUME,
	AUDIO_LASER_FADE_IN_SECONDS,
	AUDIO_LASER_FADE_OUT_SECONDS,
	AUDIO_LASER_LOOP_VOLUME,
	AUDIO_LOOP_DRONE_PATH,
	AUDIO_LOOP_LASER_PATH,
	AUDIO_LOOP_WIND_PATH,
	AUDIO_SOUND_SPECS,
	getAudioSoundSpec
} from "./config.js";
import { AreaEffectType, AudioSoundType, clamp, randomRange, type Vec3 } from "./types.js";
import type { FpsAudioBridge } from "./weapons.js";

interface VoiceSlot {
	audio: THREE.Audio<GainNode> | THREE.PositionalAudio;
	anchor: THREE.Object3D | null;
}

interface VoicePool {
	voices: VoiceSlot[];
	nextVoice: number;
	loaded: boolean;
}

interface LoopSound {
	audio: THREE.Audio<GainNode>;
	loaded: boolean;
	playing: boolean;
}

export class FpsAudioController implements FpsAudioBridge {
	readonly listener: THREE.AudioListener;
	private readonly audioRoot = new THREE.Group();
	private readonly loader = new THREE.AudioLoader();
	private readonly pools: VoicePool[] = [];
	private readonly droneAmbience: LoopSound;
	private readonly windAmbience: LoopSound;
	private readonly laserLoop: LoopSound;

	private masterVolume = AUDIO_DEFAULT_MASTER_VOLUME;
	private muted = false;
	private paused = false;
	private unlocked = false;

	private ambienceBlend: number;
	private ambienceTarget: number;
	private laserLoopBlend = 0;
	private laserActive = false;

	constructor(worldScene: THREE.Scene, camera: THREE.Camera, initialAreaEffect: AreaEffectType) {
		this.listener = new THREE.AudioListener();
		camera.add(this.listener);
		worldScene.add(this.audioRoot);

		this.ambienceTarget = initialAreaEffect === AreaEffectType.Snow ? 1 : 0;
		this.ambienceBlend = this.ambienceTarget;

		for (let i = 0; i < AudioSoundType.Count; i++) {
			this.pools.push({ voices: [], nextVoice: 0, loaded: false });
		}

		this.droneAmbience = { audio: new THREE.Audio(this.listener), loaded: false, playing: false };
		this.windAmbience = { audio: new THREE.Audio(this.listener), loaded: false, playing: false };
		this.laserLoop = { audio: new THREE.Audio(this.listener), loaded: false, playing: false };

		this.applyMasterVolume();
		this.loadAllClips();
	}

	private loadAllClips(): void {
		for (let i = 0; i < AUDIO_SOUND_SPECS.length; i++) {
			const spec = AUDIO_SOUND_SPECS[i];
			const pool = this.pools[i];

			this.loader.load(
				spec.path,
				(buffer) => {
					for (let v = 0; v < spec.voiceCount; v++) {
						if (spec.spatialised) {
							const anchor = new THREE.Object3D();
							const posAudio = new THREE.PositionalAudio(this.listener);
							posAudio.panner.panningModel = "equalpower";
							posAudio.setBuffer(buffer);
							posAudio.setDistanceModel("inverse");
							posAudio.setRefDistance(spec.minDistance);
							posAudio.setMaxDistance(spec.maxDistance);
							posAudio.setRolloffFactor(spec.rolloff);
							posAudio.setVolume(spec.gain);
							anchor.add(posAudio);
							this.audioRoot.add(anchor);
							pool.voices.push({ audio: posAudio, anchor });
						} else {
							const flatAudio = new THREE.Audio(this.listener);
							flatAudio.setBuffer(buffer);
							flatAudio.setVolume(spec.gain);
							pool.voices.push({ audio: flatAudio, anchor: null });
						}
					}
					pool.loaded = true;
				},
				undefined,
				(err) => {
					console.warn(`Failed to load audio clip ${spec.path}:`, err);
				}
			);
		}

		this.loadLoopClip(this.droneAmbience, AUDIO_LOOP_DRONE_PATH);
		this.loadLoopClip(this.windAmbience, AUDIO_LOOP_WIND_PATH);
		this.loadLoopClip(this.laserLoop, AUDIO_LOOP_LASER_PATH);
	}

	private loadLoopClip(loop: LoopSound, path: string): void {
		this.loader.load(
			path,
			(buffer) => {
				loop.audio.setBuffer(buffer);
				loop.audio.setLoop(true);
				loop.audio.setVolume(0);
				loop.loaded = true;
				if (this.unlocked && !this.paused) {
					this.applyAmbienceGains();
				}
			},
			undefined,
			(err) => {
				console.warn(`Failed to load looping clip ${path}:`, err);
			}
		);
	}

	private applyMasterVolume(): void {
		this.listener.setMasterVolume(this.muted ? 0 : this.masterVolume);
	}

	private setLoopGain(loop: LoopSound, gain: number): void {
		if (!loop.loaded) return;
		const threshold = 0.0005;
		if (gain > threshold && this.unlocked && !this.paused) {
			loop.audio.setVolume(gain);
			if (!loop.playing) {
				if (loop.audio.isPlaying) loop.audio.stop();
				loop.audio.play();
				loop.playing = true;
			}
		} else {
			loop.audio.setVolume(0);
			if (loop.playing) {
				if (loop.audio.isPlaying) loop.audio.stop();
				loop.playing = false;
			}
		}
	}

	private applyAmbienceGains(): void {
		const angle = clamp(this.ambienceBlend, 0, 1) * (Math.PI * 0.5);
		const droneGain = Math.cos(angle) * AUDIO_AMBIENCE_VOLUME;
		const windGain = Math.sin(angle) * AUDIO_AMBIENCE_VOLUME;
		this.setLoopGain(this.droneAmbience, droneGain);
		this.setLoopGain(this.windAmbience, windGain);
	}

	unlock(): void {
		this.unlocked = true;
		const ctx = this.listener.context;
		if (!this.paused && ctx.state === "suspended") {
			void ctx.resume().then(() => {
				this.applyAmbienceGains();
			});
		} else if (!this.paused) {
			this.applyAmbienceGains();
		}
	}

	update(deltaSeconds: number): void {
		if (this.paused || !this.unlocked) return;

		if (this.ambienceBlend !== this.ambienceTarget) {
			const maxStep = AUDIO_AMBIENCE_FADE_SECONDS > 0 ? deltaSeconds / AUDIO_AMBIENCE_FADE_SECONDS : 1;
			if (this.ambienceBlend < this.ambienceTarget) {
				this.ambienceBlend = Math.min(this.ambienceTarget, this.ambienceBlend + maxStep);
			} else {
				this.ambienceBlend = Math.max(this.ambienceTarget, this.ambienceBlend - maxStep);
			}
			this.applyAmbienceGains();
		}

		const targetLaserBlend = this.laserActive ? 1 : 0;
		if (this.laserLoopBlend !== targetLaserBlend) {
			const fadeDuration = this.laserActive ? AUDIO_LASER_FADE_IN_SECONDS : AUDIO_LASER_FADE_OUT_SECONDS;
			const maxStep = fadeDuration > 0 ? deltaSeconds / fadeDuration : 1;
			if (this.laserLoopBlend < targetLaserBlend) {
				this.laserLoopBlend = Math.min(targetLaserBlend, this.laserLoopBlend + maxStep);
			} else {
				this.laserLoopBlend = Math.max(targetLaserBlend, this.laserLoopBlend - maxStep);
			}
			this.setLoopGain(this.laserLoop, this.laserLoopBlend * AUDIO_LASER_LOOP_VOLUME);
		}
	}

	setPaused(paused: boolean): void {
		if (this.paused === paused) return;
		this.paused = paused;
		const ctx = this.listener.context;
		if (paused) {
			if (ctx.state === "running") {
				void ctx.suspend();
			}
		} else if (this.unlocked) {
			if (ctx.state === "suspended") {
				void ctx.resume().then(() => {
					this.applyAmbienceGains();
				});
			}
		}
	}

	setAmbience(areaEffect: AreaEffectType): void {
		this.ambienceTarget = areaEffect === AreaEffectType.Snow ? 1 : 0;
	}

	setLaserActive(active: boolean): void {
		if (active && !this.laserActive) {
			this.playSound(AudioSoundType.LaserInitial);
			if (this.laserLoop.loaded && !this.laserLoop.playing) {
				this.laserLoop.audio.offset = 0;
			}
		}
		this.laserActive = active;
	}

	private triggerVoice(sound: AudioSoundType, position: Vec3 | null): void {
		if (!this.unlocked || this.paused) return;
		if (sound < 0 || sound >= AudioSoundType.Count) return;
		const pool = this.pools[sound];
		if (!pool || !pool.loaded || pool.voices.length === 0) return;

		const spec = getAudioSoundSpec(sound);
		let chosenIndex = -1;
		for (let offset = 0; offset < pool.voices.length; offset++) {
			const candidate = (pool.nextVoice + offset) % pool.voices.length;
			if (!pool.voices[candidate].audio.isPlaying) {
				chosenIndex = candidate;
				break;
			}
		}
		if (chosenIndex < 0) {
			chosenIndex = pool.nextVoice;
		}
		pool.nextVoice = (chosenIndex + 1) % pool.voices.length;

		const slot = pool.voices[chosenIndex];
		if (slot.audio.isPlaying) {
			slot.audio.stop();
		}
		const pitch = spec.pitchVariation > 0
			? randomRange(1 - spec.pitchVariation, 1 + spec.pitchVariation)
			: 1;
		slot.audio.setPlaybackRate(pitch);
		slot.audio.setVolume(spec.gain);
		if (slot.anchor && position) {
			slot.anchor.position.set(position.x, position.y, position.z);
			slot.anchor.updateMatrixWorld(true);
		}
		slot.audio.play();
	}

	playSound(sound: AudioSoundType): void {
		this.triggerVoice(sound, null);
	}

	playSoundAtPosition(sound: AudioSoundType, position: Vec3): void {
		this.triggerVoice(sound, position);
	}

	getMasterVolume(): number {
		return this.masterVolume;
	}

	setMasterVolume(volume: number): void {
		this.masterVolume = clamp(volume, 0, 1);
		if (this.masterVolume > 0 && this.muted) {
			this.muted = false;
		}
		this.applyMasterVolume();
	}

	isMuted(): boolean {
		return this.muted;
	}

	toggleMute(): void {
		this.muted = !this.muted;
		this.applyMasterVolume();
	}

	dispose(): void {
		const stopAudio = (audio: THREE.Audio<GainNode> | THREE.PositionalAudio) => {
			if (audio.isPlaying) audio.stop();
			audio.disconnect();
		};
		stopAudio(this.droneAmbience.audio);
		stopAudio(this.windAmbience.audio);
		stopAudio(this.laserLoop.audio);
		for (const pool of this.pools) {
			for (const slot of pool.voices) {
				stopAudio(slot.audio);
			}
		}
		this.audioRoot.removeFromParent();
	}
}
