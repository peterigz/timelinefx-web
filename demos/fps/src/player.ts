import { GROUND_PLANE_SIZE } from "./config.js";
import {
	BlockTileShape,
	MAP_DEPTH,
	MAP_HEIGHT,
	MAP_WIDTH,
	MapBlockType,
	addVec3,
	clamp,
	cloneVec3,
	crossVec3,
	dotVec3,
	lengthSqVec3,
	mapBlockAt,
	mapBlockHeight,
	mapBlockIsCurved,
	scaleVec3,
	tileLocalToWorldXZ,
	vec3,
	worldToGrid,
	worldToTileLocalXZ,
	type GameState,
	type PlayerInput,
	type PlayerState,
	type Vec3
} from "./types.js";

interface PlayerTrace {
	fraction: number;
	endPosition: Vec3;
	normal: Vec3;
	hit: boolean;
	startSolid: boolean;
}

interface BlockBevelPlane {
	normalX: number;
	normalZ: number;
	distance: number;
}

export interface HitScanResult {
	position: Vec3;
	normal: Vec3;
}

//Precomputed tangent bevel planes for Quake-style convex brush sweeps
const CORNER_BEVEL_PLANES: readonly BlockBevelPlane[] = [
	{ normalX: -0.9659258, normalZ: -0.2588190, distance: 0.3876276 },
	{ normalX: -0.8660254, normalZ: -0.5000000, distance: 0.3169873 },
	{ normalX: -0.7071068, normalZ: -0.7071068, distance: 0.2928932 },
	{ normalX: -0.5000000, normalZ: -0.8660254, distance: 0.3169873 },
	{ normalX: -0.2588190, normalZ: -0.9659258, distance: 0.3876276 }
];

const END_CAP_BEVEL_PLANES: readonly BlockBevelPlane[] = [
	{ normalX:  0.9238795, normalZ: -0.3826834, distance: 0.5 },
	{ normalX:  0.7071068, normalZ: -0.7071068, distance: 0.5 },
	{ normalX:  0.3826834, normalZ: -0.9238795, distance: 0.5 },
	{ normalX: -0.3826834, normalZ: -0.9238795, distance: 0.5 },
	{ normalX: -0.7071068, normalZ: -0.7071068, distance: 0.5 },
	{ normalX: -0.9238795, normalZ: -0.3826834, distance: 0.5 }
];

const ISOLATED_BEVEL_PLANES: readonly BlockBevelPlane[] = [
	{ normalX:  0.9238795, normalZ: -0.3826834, distance: 0.5 },
	{ normalX:  0.7071068, normalZ: -0.7071068, distance: 0.5 },
	{ normalX:  0.3826834, normalZ: -0.9238795, distance: 0.5 },
	{ normalX: -0.3826834, normalZ: -0.9238795, distance: 0.5 },
	{ normalX: -0.7071068, normalZ: -0.7071068, distance: 0.5 },
	{ normalX: -0.9238795, normalZ: -0.3826834, distance: 0.5 },
	{ normalX: -0.9238795, normalZ:  0.3826834, distance: 0.5 },
	{ normalX: -0.7071068, normalZ:  0.7071068, distance: 0.5 },
	{ normalX: -0.3826834, normalZ:  0.9238795, distance: 0.5 },
	{ normalX:  0.3826834, normalZ:  0.9238795, distance: 0.5 },
	{ normalX:  0.7071068, normalZ:  0.7071068, distance: 0.5 },
	{ normalX:  0.9238795, normalZ:  0.3826834, distance: 0.5 }
];

function tracePlayerAgainstBrush(
	start: Vec3,
	end: Vec3,
	boxMin: readonly [number, number, number],
	boxMax: readonly [number, number, number],
	cellCenterX: number,
	cellCenterZ: number,
	playerRadius: number,
	rotationSteps: number,
	bevels: readonly BlockBevelPlane[] | null,
	surfaceEpsilon: number,
	trace: PlayerTrace
): void {
	const startAxes = [start.x, start.y, start.z];
	const endAxes = [end.x, end.y, end.z];
	let enterFraction = -1;
	let leaveFraction = 1;
	let startsOutside = false;
	let endsOutside = false;
	let hitNormal = vec3(0, 0, 0);

	for (let axis = 0; axis < 3; axis++) {
		for (let side = 0; side < 2; side++) {
			const normalSign = side === 0 ? -1 : 1;
			const startDist = side === 0 ? boxMin[axis] - startAxes[axis] : startAxes[axis] - boxMax[axis];
			const endDist = side === 0 ? boxMin[axis] - endAxes[axis] : endAxes[axis] - boxMax[axis];

			if (startDist >= 0) startsOutside = true;
			if (endDist > 0) endsOutside = true;

			if (startDist >= 0 && (endDist >= surfaceEpsilon || endDist >= startDist)) {
				return;
			}
			if (startDist < 0 && endDist <= 0) {
				continue;
			}

			if (startDist > endDist) {
				let fraction = (startDist - surfaceEpsilon) / (startDist - endDist);
				if (fraction < 0) fraction = 0;
				if (fraction > enterFraction) {
					enterFraction = fraction;
					hitNormal = vec3(
						axis === 0 ? normalSign : 0,
						axis === 1 ? normalSign : 0,
						axis === 2 ? normalSign : 0
					);
				}
			} else {
				let fraction = (startDist + surfaceEpsilon) / (startDist - endDist);
				if (fraction > 1) fraction = 1;
				if (fraction < leaveFraction) {
					leaveFraction = fraction;
				}
			}
		}
	}

	if (bevels) {
		for (let i = 0; i < bevels.length; i++) {
			const bevel = bevels[i];
			const [worldNx, worldNz] = tileLocalToWorldXZ(bevel.normalX, bevel.normalZ, rotationSteps);
			const expandedDistance =
				bevel.distance +
				worldNx * cellCenterX +
				worldNz * cellCenterZ +
				playerRadius * (Math.abs(worldNx) + Math.abs(worldNz));
			const startDist = worldNx * start.x + worldNz * start.z - expandedDistance;
			const endDist = worldNx * end.x + worldNz * end.z - expandedDistance;

			if (startDist >= 0) startsOutside = true;
			if (endDist > 0) endsOutside = true;

			if (startDist >= 0 && (endDist >= surfaceEpsilon || endDist >= startDist)) {
				return;
			}
			if (startDist < 0 && endDist <= 0) {
				continue;
			}

			if (startDist > endDist) {
				let fraction = (startDist - surfaceEpsilon) / (startDist - endDist);
				if (fraction < 0) fraction = 0;
				if (fraction > enterFraction) {
					enterFraction = fraction;
					hitNormal = vec3(worldNx, 0, worldNz);
				}
			} else {
				let fraction = (startDist + surfaceEpsilon) / (startDist - endDist);
				if (fraction > 1) fraction = 1;
				if (fraction < leaveFraction) {
					leaveFraction = fraction;
				}
			}
		}
	}

	if (!startsOutside) {
		trace.startSolid = true;
		if (!endsOutside) {
			trace.fraction = 0;
			trace.hit = true;
		}
		return;
	}

	if (enterFraction < leaveFraction && enterFraction > -1 && enterFraction < trace.fraction) {
		if (enterFraction < 0) enterFraction = 0;
		trace.fraction = enterFraction;
		trace.normal = hitNormal;
		trace.hit = true;
	}
}

function tracePlayerBox(game: GameState, player: PlayerState, start: Vec3, end: Vec3): PlayerTrace {
	const surfaceEpsilon = 0.0005;
	const trace: PlayerTrace = {
		fraction: 1,
		endPosition: cloneVec3(end),
		normal: vec3(0, 0, 0),
		hit: false,
		startSolid: false
	};

	const groundStart = start.y - player.groundLevel;
	const groundEnd = end.y - player.groundLevel;
	if (groundStart >= 0 && groundEnd < groundStart && groundEnd < surfaceEpsilon) {
		let fraction = (groundStart - surfaceEpsilon) / (groundStart - groundEnd);
		if (fraction < 0) fraction = 0;
		if (fraction < trace.fraction) {
			trace.fraction = fraction;
			trace.normal = vec3(0, 1, 0);
			trace.hit = true;
		}
	} else if (groundStart < 0 && groundEnd <= groundStart) {
		trace.fraction = 0;
		trace.normal = vec3(0, 1, 0);
		trace.hit = true;
		trace.startSolid = true;
	}

	if (game.map.length > 0) {
		const sweepMinX = Math.min(start.x, end.x) - player.radius - surfaceEpsilon;
		const sweepMaxX = Math.max(start.x, end.x) + player.radius + surfaceEpsilon;
		const sweepMinY = Math.min(start.y, end.y) - surfaceEpsilon;
		const sweepMaxY = Math.max(start.y, end.y) + player.height + surfaceEpsilon;
		const sweepMinZ = Math.min(start.z, end.z) - player.radius - surfaceEpsilon;
		const sweepMaxZ = Math.max(start.z, end.z) + player.radius + surfaceEpsilon;

		const minGridX = Math.max(0, worldToGrid(sweepMinX, game.mapOrigin.x));
		const maxGridX = Math.min(MAP_WIDTH - 1, worldToGrid(sweepMaxX, game.mapOrigin.x));
		const minGridY = Math.max(0, worldToGrid(sweepMinY, game.mapOrigin.y));
		const maxGridY = Math.min(MAP_HEIGHT - 1, worldToGrid(sweepMaxY, game.mapOrigin.y));
		const minGridZ = Math.max(0, worldToGrid(sweepMinZ, game.mapOrigin.z));
		const maxGridZ = Math.min(MAP_DEPTH - 1, worldToGrid(sweepMaxZ, game.mapOrigin.z));

		for (let gridY = minGridY; gridY <= maxGridY; gridY++) {
			const cellMinY = game.mapOrigin.y + gridY;
			for (let gridZ = minGridZ; gridZ <= maxGridZ; gridZ++) {
				const cellMinZ = game.mapOrigin.z + gridZ;
				const cellMaxZ = cellMinZ + 1;
				for (let gridX = minGridX; gridX <= maxGridX; gridX++) {
					const block = mapBlockAt(game, gridX, gridY, gridZ);
					const blockHeight = mapBlockHeight(block.type);
					if (blockHeight <= 0) continue;
					const cellMinX = game.mapOrigin.x + gridX;
					const cellMaxX = cellMinX + 1;
					const boxMin: [number, number, number] = [
						cellMinX - player.radius,
						cellMinY - player.height,
						cellMinZ - player.radius
					];
					const boxMax: [number, number, number] = [
						cellMaxX + player.radius,
						cellMinY + blockHeight,
						cellMaxZ + player.radius
					];
					let bevels: readonly BlockBevelPlane[] | null = null;
					if (block.type === MapBlockType.Full) {
						switch (block.shape) {
							case BlockTileShape.Corner: bevels = CORNER_BEVEL_PLANES; break;
							case BlockTileShape.EndCap: bevels = END_CAP_BEVEL_PLANES; break;
							case BlockTileShape.Isolated: bevels = ISOLATED_BEVEL_PLANES; break;
							default: break;
						}
					}
					tracePlayerAgainstBrush(
						start,
						end,
						boxMin,
						boxMax,
						cellMinX + 0.5,
						cellMinZ + 0.5,
						player.radius,
						block.rotationSteps,
						bevels,
						surfaceEpsilon,
						trace
					);
				}
			}
		}
	}

	if (trace.fraction < 1) {
		trace.endPosition = vec3(
			start.x + (end.x - start.x) * trace.fraction,
			start.y + (end.y - start.y) * trace.fraction,
			start.z + (end.z - start.z) * trace.fraction
		);
	}
	return trace;
}

function setBlockFaceHit(
	rayOrigin: Vec3,
	direction: Vec3,
	distance: number,
	axis: number,
	worldFace: number,
	normalSign: number
): HitScanResult {
	const position = addVec3(rayOrigin, scaleVec3(direction, distance));
	if (axis === 0) {
		position.x = worldFace;
		return { position, normal: vec3(normalSign, 0, 0) };
	}
	if (axis === 1) {
		position.y = worldFace;
		return { position, normal: vec3(0, normalSign, 0) };
	}
	position.z = worldFace;
	return { position, normal: vec3(0, 0, normalSign) };
}

function rayIntersectsLocalClippedCylinder(
	origin: readonly [number, number, number],
	direction: readonly [number, number, number],
	maxDistance: number,
	boxMin: readonly [number, number, number],
	boxMax: readonly [number, number, number],
	hasCylinder: boolean,
	cylinderX: number,
	cylinderZ: number,
	cylinderRadius: number
): { distance: number; localNormal: Vec3 } | null {
	const parallelEpsilon = 1e-7;
	let enterDistance = -1e30;
	let exitDistance = maxDistance;
	let hitSurface = -1;
	let hitNormalSign = 0;

	for (let axis = 0; axis < 3; axis++) {
		if (Math.abs(direction[axis]) <= parallelEpsilon) {
			if (origin[axis] < boxMin[axis] || origin[axis] > boxMax[axis]) return null;
		} else {
			const invDir = 1 / direction[axis];
			let nearDist = (boxMin[axis] - origin[axis]) * invDir;
			let farDist = (boxMax[axis] - origin[axis]) * invDir;
			let normalSign = -1;
			if (nearDist > farDist) {
				const tmp = nearDist;
				nearDist = farDist;
				farDist = tmp;
				normalSign = 1;
			}
			if (nearDist > enterDistance) {
				enterDistance = nearDist;
				hitSurface = axis;
				hitNormalSign = normalSign;
			}
			if (farDist < exitDistance) {
				exitDistance = farDist;
			}
			if (enterDistance > exitDistance) return null;
		}
	}

	if (hasCylinder) {
		const ox = origin[0] - cylinderX;
		const oz = origin[2] - cylinderZ;
		const a = direction[0] * direction[0] + direction[2] * direction[2];
		const b = ox * direction[0] + oz * direction[2];
		const c = ox * ox + oz * oz - cylinderRadius * cylinderRadius;
		if (a <= 1e-12) {
			if (c > 0) return null;
		} else {
			const disc = b * b - a * c;
			if (disc < 0) return null;
			const root = Math.sqrt(disc);
			const invA = 1 / a;
			const nearDist = (-b - root) * invA;
			const farDist = (-b + root) * invA;
			if (nearDist > enterDistance) {
				enterDistance = nearDist;
				hitSurface = 3;
			}
			if (farDist < exitDistance) {
				exitDistance = farDist;
			}
			if (enterDistance > exitDistance) return null;
		}
	}

	if (exitDistance < 0 || enterDistance > maxDistance) return null;
	if (enterDistance < 0 || hitSurface < 0) {
		return { distance: 0, localNormal: vec3(-direction[0], -direction[1], -direction[2]) };
	}

	if (hitSurface === 3) {
		const invR = 1 / cylinderRadius;
		const hx = origin[0] + direction[0] * enterDistance - cylinderX;
		const hz = origin[2] + direction[2] * enterDistance - cylinderZ;
		return { distance: enterDistance, localNormal: vec3(hx * invR, 0, hz * invR) };
	}

	return {
		distance: enterDistance,
		localNormal: vec3(
			hitSurface === 0 ? hitNormalSign : 0,
			hitSurface === 1 ? hitNormalSign : 0,
			hitSurface === 2 ? hitNormalSign : 0
		)
	};
}

export function rayIntersectsMapBlock(
	game: GameState,
	gridX: number,
	gridY: number,
	gridZ: number,
	rayOrigin: Vec3,
	direction: Vec3,
	maxDistance: number
): HitScanResult | null {
	const block = mapBlockAt(game, gridX, gridY, gridZ);
	if (block.type !== MapBlockType.Full && block.type !== MapBlockType.Half) return null;

	const relX = rayOrigin.x - (game.mapOrigin.x + gridX + 0.5);
	const relY = rayOrigin.y - (game.mapOrigin.y + gridY + 0.5);
	const relZ = rayOrigin.z - (game.mapOrigin.z + gridZ + 0.5);

	const rotSteps = block.type === MapBlockType.Full ? block.rotationSteps : 0;
	const [lox, loz] = worldToTileLocalXZ(relX, relZ, rotSteps);
	const [ldx, ldz] = worldToTileLocalXZ(direction.x, direction.z, rotSteps);

	const localOrigin: [number, number, number] = [lox, relY, loz];
	const localDir: [number, number, number] = [ldx, direction.y, ldz];
	const fullMin: [number, number, number] = [-0.5, -0.5, -0.5];
	const fullMax: [number, number, number] = [0.5, 0.5, 0.5];

	let best: { distance: number; localNormal: Vec3 } | null = null;

	if (block.type === MapBlockType.Half) {
		best = rayIntersectsLocalClippedCylinder(localOrigin, localDir, maxDistance, fullMin, [0.5, 0, 0.5], false, 0, 0, 0);
	} else {
		switch (block.shape) {
			case BlockTileShape.Isolated:
				best = rayIntersectsLocalClippedCylinder(localOrigin, localDir, maxDistance, fullMin, fullMax, true, 0, 0, 0.5);
				break;
			case BlockTileShape.Corner:
				best = rayIntersectsLocalClippedCylinder(localOrigin, localDir, maxDistance, fullMin, fullMax, true, 0.5, 0.5, 1.0);
				break;
			case BlockTileShape.EndCap: {
				const boxHit = rayIntersectsLocalClippedCylinder(localOrigin, localDir, maxDistance, [-0.5, -0.5, 0], fullMax, false, 0, 0, 0);
				best = boxHit;
				const cylMax = best ? best.distance : maxDistance;
				const cylHit = rayIntersectsLocalClippedCylinder(localOrigin, localDir, cylMax, fullMin, fullMax, true, 0, 0, 0.5);
				if (cylHit && (!best || cylHit.distance <= best.distance)) {
					best = cylHit;
				}
				break;
			}
			default:
				best = rayIntersectsLocalClippedCylinder(localOrigin, localDir, maxDistance, fullMin, fullMax, false, 0, 0, 0);
				break;
		}
	}

	if (!best) return null;
	const [worldNx, worldNz] = tileLocalToWorldXZ(best.localNormal.x, best.localNormal.z, rotSteps);
	return {
		position: addVec3(rayOrigin, scaleVec3(direction, best.distance)),
		normal: vec3(worldNx, best.localNormal.y, worldNz)
	};
}

export function hitScanBlocks(
	game: GameState,
	rayOrigin: Vec3,
	direction: Vec3,
	maxDistance: number
): HitScanResult | null {
	const parallelEpsilon = 1e-7;
	const infiniteDistance = 1e30;
	const gridLimits = [MAP_WIDTH, MAP_HEIGHT, MAP_DEPTH];
	const mapOriginAxes = [game.mapOrigin.x, game.mapOrigin.y, game.mapOrigin.z];
	const originAxes = [
		rayOrigin.x - game.mapOrigin.x,
		rayOrigin.y - game.mapOrigin.y,
		rayOrigin.z - game.mapOrigin.z
	];
	const dirAxes = [direction.x, direction.y, direction.z];
	const invDir = [0, 0, 0];

	let enterDistance = 0;
	let exitDistance = maxDistance;
	let entryAxis = -1;
	let entryNormalSign = 0;

	for (let axis = 0; axis < 3; axis++) {
		if (Math.abs(dirAxes[axis]) <= parallelEpsilon) {
			if (originAxes[axis] < 0 || originAxes[axis] >= gridLimits[axis]) return null;
		} else {
			invDir[axis] = 1 / dirAxes[axis];
			let nearDist = (0 - originAxes[axis]) * invDir[axis];
			let farDist = (gridLimits[axis] - originAxes[axis]) * invDir[axis];
			if (nearDist > farDist) {
				const tmp = nearDist;
				nearDist = farDist;
				farDist = tmp;
			}
			if (nearDist > enterDistance) {
				enterDistance = nearDist;
				entryAxis = axis;
				entryNormalSign = dirAxes[axis] > 0 ? -1 : 1;
			}
			if (farDist < exitDistance) {
				exitDistance = farDist;
			}
			if (enterDistance >= exitDistance) return null;
		}
	}

	const cell = [0, 0, 0];
	const step = [0, 0, 0];
	const nextBoundaryOffset = [0, 0, 0];
	const nextBoundaryDist = [0, 0, 0];

	for (let axis = 0; axis < 3; axis++) {
		const startCoord = originAxes[axis] + dirAxes[axis] * enterDistance;
		cell[axis] = Math.floor(startCoord);
		if (dirAxes[axis] < -parallelEpsilon && startCoord === cell[axis]) {
			cell[axis]--;
			if (entryAxis < 0) {
				entryAxis = axis;
				entryNormalSign = 1;
			}
		} else if (dirAxes[axis] > parallelEpsilon && startCoord === cell[axis] && entryAxis < 0) {
			entryAxis = axis;
			entryNormalSign = -1;
		}
		if (cell[axis] < 0) cell[axis] = 0;
		if (cell[axis] >= gridLimits[axis]) cell[axis] = gridLimits[axis] - 1;

		if (dirAxes[axis] > parallelEpsilon) {
			step[axis] = 1;
			nextBoundaryOffset[axis] = 1;
			nextBoundaryDist[axis] = (cell[axis] + 1 - originAxes[axis]) * invDir[axis];
		} else if (dirAxes[axis] < -parallelEpsilon) {
			step[axis] = -1;
			nextBoundaryOffset[axis] = 0;
			nextBoundaryDist[axis] = (cell[axis] - originAxes[axis]) * invDir[axis];
		} else {
			step[axis] = 0;
			nextBoundaryOffset[axis] = 0;
			nextBoundaryDist[axis] = infiniteDistance;
		}
	}

	const startBlock = mapBlockAt(game, cell[0], cell[1], cell[2]);
	if (startBlock.type === MapBlockType.Full && !mapBlockIsCurved(startBlock)) {
		if (entryAxis >= 0) {
			const faceLocal = dirAxes[entryAxis] > 0 ? cell[entryAxis] : cell[entryAxis] + 1;
			let exactDist = (faceLocal - originAxes[entryAxis]) * invDir[entryAxis];
			if (exactDist < 0) exactDist = 0;
			if (exactDist > maxDistance) return null;
			return setBlockFaceHit(rayOrigin, direction, exactDist, entryAxis, mapOriginAxes[entryAxis] + faceLocal, entryNormalSign);
		}
		return { position: cloneVec3(rayOrigin), normal: scaleVec3(direction, -1) };
	} else if (startBlock.type === MapBlockType.Half || mapBlockIsCurved(startBlock)) {
		const hit = rayIntersectsMapBlock(game, cell[0], cell[1], cell[2], rayOrigin, direction, maxDistance);
		if (hit) return hit;
	}

	for (;;) {
		let stepAxis: number;
		if (nextBoundaryDist[0] <= nextBoundaryDist[1] && nextBoundaryDist[0] <= nextBoundaryDist[2]) {
			stepAxis = 0;
		} else if (nextBoundaryDist[1] <= nextBoundaryDist[2]) {
			stepAxis = 1;
		} else {
			stepAxis = 2;
		}

		const stepDist = nextBoundaryDist[stepAxis];
		if (stepDist > maxDistance) return null;

		cell[stepAxis] += step[stepAxis];
		if (cell[stepAxis] < 0 || cell[stepAxis] >= gridLimits[stepAxis]) return null;

		const block = mapBlockAt(game, cell[0], cell[1], cell[2]);
		if (block.type === MapBlockType.Full && !mapBlockIsCurved(block)) {
			const faceLocal = step[stepAxis] > 0 ? cell[stepAxis] : cell[stepAxis] + 1;
			return setBlockFaceHit(rayOrigin, direction, stepDist, stepAxis, mapOriginAxes[stepAxis] + faceLocal, -step[stepAxis]);
		} else if (block.type === MapBlockType.Half || mapBlockIsCurved(block)) {
			const hit = rayIntersectsMapBlock(game, cell[0], cell[1], cell[2], rayOrigin, direction, maxDistance);
			if (hit) return hit;
		}

		nextBoundaryDist[stepAxis] = (cell[stepAxis] + nextBoundaryOffset[stepAxis] - originAxes[stepAxis]) * invDir[stepAxis];
	}
}

export function hitScan(game: GameState, rayOrigin: Vec3, rayDirection: Vec3): HitScanResult | null {
	const dirLenSq = lengthSqVec3(rayDirection);
	if (dirLenSq < 1e-12) return null;
	const direction = scaleVec3(rayDirection, 1 / Math.sqrt(dirLenSq));

	const parallelEpsilon = 1e-7;
	const groundHalfExtent = GROUND_PLANE_SIZE * 0.5;
	let bestDistance = 1e30;
	let bestHit: HitScanResult | null = null;

	if (direction.y < -parallelEpsilon) {
		const floorDistance = (game.player.groundLevel - rayOrigin.y) / direction.y;
		if (floorDistance >= 0) {
			const floorX = rayOrigin.x + direction.x * floorDistance;
			const floorZ = rayOrigin.z + direction.z * floorDistance;
			if (
				floorX >= -groundHalfExtent &&
				floorX <= groundHalfExtent &&
				floorZ >= -groundHalfExtent &&
				floorZ <= groundHalfExtent
			) {
				bestDistance = floorDistance;
				bestHit = {
					position: vec3(floorX, game.player.groundLevel, floorZ),
					normal: vec3(0, 1, 0)
				};
			}
		}
	}

	if (game.map.length > 0) {
		const blockHit = hitScanBlocks(game, rayOrigin, direction, bestDistance);
		if (blockHit) bestHit = blockHit;
	}

	return bestHit;
}

function sampleJumpPadForce(game: GameState): { liftAcceleration: number; verticalDamping: number } {
	const player = game.player;
	let liftAcceleration = 0;
	let verticalDamping = 0;

	for (const pad of game.jumpPads) {
		if (pad.radius <= 0 || pad.height <= 0 || pad.liftAcceleration <= 0) continue;
		const dx = player.newPosition.x - pad.position.x;
		const dz = player.newPosition.z - pad.position.z;
		if (dx * dx + dz * dz > pad.radius * pad.radius) continue;

		let height = player.newPosition.y - pad.position.y;
		if (height < -0.25 || height >= pad.height) continue;
		if (height < 0) height = 0;

		let falloff = 1;
		let dampingWeight = 0;
		const falloffStart = pad.height * clamp(pad.falloffStart, 0, 0.95);
		if (height > falloffStart) {
			const progress = (height - falloffStart) / (pad.height - falloffStart);
			falloff = 1 - progress * progress * (3 - 2 * progress);
			dampingWeight = 4 * progress * (1 - progress);
		}

		const lift = pad.liftAcceleration * falloff;
		if (lift > liftAcceleration) {
			liftAcceleration = lift;
			verticalDamping = pad.verticalDamping * dampingWeight;
		}
	}

	return { liftAcceleration, verticalDamping };
}

function clipVelocity(velocity: Vec3, normal: Vec3, overbounce: number): Vec3 {
	let backoff = dotVec3(velocity, normal);
	if (backoff < 0) {
		backoff *= overbounce;
	} else {
		backoff /= overbounce;
	}
	return vec3(
		velocity.x - normal.x * backoff,
		velocity.y - normal.y * backoff,
		velocity.z - normal.z * backoff
	);
}

function updatePlayerGroundState(game: GameState, player: PlayerState): void {
	const groundProbeDistance = 0.0025;
	const minWalkNormalY = 0.7;
	const unstickVelocityY = 0.1;

	const probeEnd = vec3(player.newPosition.x, player.newPosition.y - groundProbeDistance, player.newPosition.z);
	const trace = tracePlayerBox(game, player, player.newPosition, probeEnd);

	if (player.velocity.y > unstickVelocityY && dotVec3(player.velocity, trace.normal) > unstickVelocityY) {
		player.onGround = false;
		player.groundNormal = vec3(0, 0, 0);
		return;
	}

	if (trace.fraction === 1 || trace.normal.y < minWalkNormalY) {
		player.onGround = false;
		player.groundNormal = vec3(0, 0, 0);
		return;
	}

	player.onGround = true;
	player.groundNormal = trace.normal;
}

function slideMovePlayer(
	game: GameState,
	player: PlayerState,
	deltaTime: number,
	applyGravity: boolean,
	liftAcceleration: number,
	verticalDamping: number
): boolean {
	const maxBumps = 4;
	const maxClipPlanes = 5;
	const overclip = 1.001;
	const duplicateNudge = 0.01;

	let endVelocity = cloneVec3(player.velocity);
	if (applyGravity) {
		const netAccelY = liftAcceleration - player.gravity;
		endVelocity.y = (endVelocity.y + netAccelY * deltaTime) / (1 + verticalDamping * deltaTime);
		player.velocity.y = (player.velocity.y + endVelocity.y) * 0.5;
		if (player.onGround) {
			player.velocity = clipVelocity(player.velocity, player.groundNormal, overclip);
		}
	}

	const planes: Vec3[] = [];
	if (player.onGround) {
		planes.push(cloneVec3(player.groundNormal));
	}
	const velLenSq = lengthSqVec3(player.velocity);
	if (velLenSq > 1e-8) {
		planes.push(scaleVec3(player.velocity, 1 / Math.sqrt(velLenSq)));
	}

	let timeLeft = deltaTime;
	let bumpCount = 0;
	for (; bumpCount < maxBumps; bumpCount++) {
		const target = addVec3(player.newPosition, scaleVec3(player.velocity, timeLeft));
		const trace = tracePlayerBox(game, player, player.newPosition, target);

		if (trace.startSolid && trace.fraction === 0) {
			player.velocity.y = 0;
			return true;
		}
		if (trace.fraction > 0) {
			player.newPosition = trace.endPosition;
		}
		if (trace.fraction === 1) {
			break;
		}

		timeLeft -= timeLeft * trace.fraction;

		if (planes.length >= maxClipPlanes) {
			player.velocity = vec3(0, 0, 0);
			return true;
		}

		let duplicate = false;
		for (let i = 0; i < planes.length; i++) {
			if (dotVec3(trace.normal, planes[i]) > 0.99) {
				player.velocity = addVec3(player.velocity, scaleVec3(trace.normal, duplicateNudge));
				duplicate = true;
				break;
			}
		}
		if (duplicate) continue;

		planes.push(trace.normal);

		for (let i = 0; i < planes.length; i++) {
			if (dotVec3(player.velocity, planes[i]) >= 0) continue;

			let clipVel = clipVelocity(player.velocity, planes[i], overclip);
			let endClipVel = clipVelocity(endVelocity, planes[i], overclip);

			for (let j = 0; j < planes.length; j++) {
				if (j === i) continue;
				if (dotVec3(clipVel, planes[j]) >= 0) continue;

				clipVel = clipVelocity(clipVel, planes[j], overclip);
				endClipVel = clipVelocity(endClipVel, planes[j], overclip);

				if (dotVec3(clipVel, planes[i]) >= 0) continue;

				let crease = crossVec3(planes[i], planes[j]);
				const creaseLenSq = lengthSqVec3(crease);
				if (creaseLenSq > 1e-8) {
					crease = scaleVec3(crease, 1 / Math.sqrt(creaseLenSq));
					clipVel = scaleVec3(crease, dotVec3(crease, player.velocity));
					endClipVel = scaleVec3(crease, dotVec3(crease, endVelocity));
				} else {
					clipVel = vec3(0, 0, 0);
					endClipVel = vec3(0, 0, 0);
				}

				for (let k = 0; k < planes.length; k++) {
					if (k === i || k === j) continue;
					if (dotVec3(clipVel, planes[k]) >= 0) continue;
					player.velocity = vec3(0, 0, 0);
					return true;
				}
			}

			player.velocity = clipVel;
			endVelocity = endClipVel;
			break;
		}
	}

	if (applyGravity) {
		player.velocity = endVelocity;
	}
	return bumpCount !== 0;
}

function stepSlideMovePlayer(
	game: GameState,
	player: PlayerState,
	deltaTime: number,
	applyGravity: boolean,
	liftAcceleration: number,
	verticalDamping: number
): boolean {
	const minWalkNormalY = 0.7;
	const overclip = 1.001;
	const startPosition = cloneVec3(player.newPosition);
	const startVelocity = cloneVec3(player.velocity);

	if (!slideMovePlayer(game, player, deltaTime, applyGravity, liftAcceleration, verticalDamping)) {
		return false;
	}
	if (player.stepHeight <= 0) {
		return true;
	}

	const downPosition = cloneVec3(player.newPosition);
	const downVelocity = cloneVec3(player.velocity);

	const stepUpTarget = vec3(startPosition.x, startPosition.y + player.stepHeight, startPosition.z);
	const upTrace = tracePlayerBox(game, player, startPosition, stepUpTarget);
	const raisedHeight = upTrace.endPosition.y - startPosition.y;
	if (upTrace.startSolid || raisedHeight <= 1e-4) {
		return true;
	}

	player.newPosition = cloneVec3(upTrace.endPosition);
	player.velocity = cloneVec3(startVelocity);
	slideMovePlayer(game, player, deltaTime, applyGravity, liftAcceleration, verticalDamping);

	const stepDownTarget = vec3(player.newPosition.x, player.newPosition.y - (raisedHeight + 0.0025), player.newPosition.z);
	const downTrace = tracePlayerBox(game, player, player.newPosition, stepDownTarget);
	if (!downTrace.hit || downTrace.startSolid || downTrace.normal.y < minWalkNormalY) {
		player.newPosition = downPosition;
		player.velocity = downVelocity;
		return true;
	}

	const downDx = downPosition.x - startPosition.x;
	const downDz = downPosition.z - startPosition.z;
	const downDistSq = downDx * downDx + downDz * downDz;
	const stepDx = downTrace.endPosition.x - startPosition.x;
	const stepDz = downTrace.endPosition.z - startPosition.z;
	const stepDistSq = stepDx * stepDx + stepDz * stepDz;
	const actualRise = downTrace.endPosition.y - startPosition.y;

	if (stepDistSq <= downDistSq + 1e-6 || actualRise <= 0 || actualRise > player.stepHeight + 0.002) {
		player.newPosition = downPosition;
		player.velocity = downVelocity;
		return true;
	}

	player.newPosition = downTrace.endPosition;
	if (player.velocity.y < 0) {
		player.velocity = clipVelocity(player.velocity, downTrace.normal, overclip);
	}
	return true;
}

function applyPlayerFriction(player: PlayerState, deltaTime: number): void {
	const minSpeedSq = 0.0001;
	const speedSq = player.velocity.x * player.velocity.x + player.velocity.z * player.velocity.z;
	if (speedSq < minSpeedSq) {
		player.velocity.x = 0;
		player.velocity.z = 0;
		return;
	}
	const speed = Math.sqrt(speedSq);
	const control = speed < player.stopSpeed ? player.stopSpeed : speed;
	const drop = control * player.friction * deltaTime;
	const newSpeed = Math.max(0, speed - drop);
	const scale = newSpeed / speed;
	player.velocity.x *= scale;
	player.velocity.z *= scale;
}

function acceleratePlayer(player: PlayerState, wishDir: Vec3, wishSpeed: number, acceleration: number, deltaTime: number): void {
	const currentSpeed = player.velocity.x * wishDir.x + player.velocity.z * wishDir.z;
	const addSpeed = wishSpeed - currentSpeed;
	if (addSpeed <= 0) return;
	let accelSpeed = acceleration * deltaTime * wishSpeed;
	if (accelSpeed > addSpeed) accelSpeed = addSpeed;
	player.velocity.x += accelSpeed * wishDir.x;
	player.velocity.z += accelSpeed * wishDir.z;
}

function checkPlayerJump(player: PlayerState, jumpPressed: boolean): boolean {
	const wantsJump = player.jumpQueued || (jumpPressed && !player.jumpHeld);
	if (!wantsJump) return false;
	player.velocity.y = player.jumpSpeed;
	player.onGround = false;
	player.groundNormal = vec3(0, 0, 0);
	player.jumpHeld = true;
	return true;
}

function applyPlayerAirControl(
	player: PlayerState,
	wishDir: Vec3,
	wishSpeed: number,
	forwardMove: number,
	rightMove: number,
	deltaTime: number
): void {
	if (forwardMove === 0 || rightMove !== 0 || wishSpeed === 0) return;
	const speedSq = player.velocity.x * player.velocity.x + player.velocity.z * player.velocity.z;
	if (speedSq < 1e-8) return;
	const speed = Math.sqrt(speedSq);
	const invSpeed = 1 / speed;
	const vx = player.velocity.x * invSpeed;
	const vz = player.velocity.z * invSpeed;
	const dot = vx * wishDir.x + vz * wishDir.z;
	if (dot <= 0) return;

	const turnWeight = 0.32 * player.airControl * dot * dot * deltaTime;
	const nx = vx * speed + wishDir.x * turnWeight;
	const nz = vz * speed + wishDir.z * turnWeight;
	const newLenSq = nx * nx + nz * nz;
	if (newLenSq > 1e-8) {
		const scale = speed / Math.sqrt(newLenSq);
		player.velocity.x = nx * scale;
		player.velocity.z = nz * scale;
	}
}

function airMovePlayer(
	game: GameState,
	player: PlayerState,
	wishDir: Vec3,
	wishSpeed: number,
	forwardMove: number,
	rightMove: number,
	liftAcceleration: number,
	verticalDamping: number,
	deltaTime: number
): void {
	let acceleration = player.airAccelerate;
	let airWishSpeed = wishSpeed;
	const horizDot = player.velocity.x * wishDir.x + player.velocity.z * wishDir.z;

	if (horizDot < 0) {
		acceleration = player.airStopAccelerate;
	}
	if (forwardMove === 0 && rightMove !== 0) {
		if (airWishSpeed > player.airStrafeSpeed) {
			airWishSpeed = player.airStrafeSpeed;
		}
		acceleration = player.airStrafeAccelerate;
	}

	acceleratePlayer(player, wishDir, airWishSpeed, acceleration, deltaTime);
	if (player.airControl > 0) {
		applyPlayerAirControl(player, wishDir, wishSpeed, forwardMove, rightMove, deltaTime);
	}
	stepSlideMovePlayer(game, player, deltaTime, true, liftAcceleration, verticalDamping);
}

function walkMovePlayer(
	game: GameState,
	player: PlayerState,
	wishDir: Vec3,
	wishSpeed: number,
	forwardMove: number,
	rightMove: number,
	jumpPressed: boolean,
	liftAcceleration: number,
	verticalDamping: number,
	deltaTime: number
): void {
	if (checkPlayerJump(player, jumpPressed)) {
		airMovePlayer(game, player, wishDir, wishSpeed, forwardMove, rightMove, liftAcceleration, verticalDamping, deltaTime);
		return;
	}

	const inKnockback = player.knockbackTimeMs > 0;
	if (!inKnockback) {
		applyPlayerFriction(player, deltaTime);
	}
	acceleratePlayer(player, wishDir, wishSpeed, inKnockback ? player.airAccelerate : player.groundAccelerate, deltaTime);

	player.velocity.y = 0;
	if (player.velocity.x === 0 && player.velocity.z === 0) return;

	slideMovePlayer(game, player, deltaTime, false, 0, 0);
}

export function updatePlayer(game: GameState, input: PlayerInput, deltaTime: number): void {
	const player = game.player;
	player.oldPosition = cloneVec3(player.newPosition);

	let wishDir = vec3(0, 0, 0);
	let wishSpeed = 0;
	const { forwardMove, rightMove, jumpPressed } = input;

	if (forwardMove !== 0 || rightMove !== 0) {
		const forward = vec3(Math.cos(game.camera.yaw), 0, Math.sin(game.camera.yaw));
		const right = vec3(-Math.sin(game.camera.yaw), 0, Math.cos(game.camera.yaw));
		wishDir = addVec3(scaleVec3(forward, forwardMove), scaleVec3(right, rightMove));
		const lenSq = wishDir.x * wishDir.x + wishDir.z * wishDir.z;
		if (lenSq > 0) {
			const invLen = 1 / Math.sqrt(lenSq);
			wishDir.x *= invLen;
			wishDir.z *= invLen;
			wishSpeed = player.moveSpeed;
		}
	}

	if (!jumpPressed) {
		player.jumpHeld = false;
	}

	updatePlayerGroundState(game, player);

	const { liftAcceleration, verticalDamping } = sampleJumpPadForce(game);
	if (player.onGround && liftAcceleration > player.gravity) {
		checkPlayerJump(player, jumpPressed);
		player.onGround = false;
		player.groundNormal = vec3(0, 0, 0);
	}

	if (player.onGround) {
		walkMovePlayer(game, player, wishDir, wishSpeed, forwardMove, rightMove, jumpPressed, liftAcceleration, verticalDamping, deltaTime);
	} else {
		airMovePlayer(game, player, wishDir, wishSpeed, forwardMove, rightMove, liftAcceleration, verticalDamping, deltaTime);
	}

	player.jumpQueued = false;
	if (player.knockbackTimeMs > 0) {
		player.knockbackTimeMs = Math.max(0, player.knockbackTimeMs - deltaTime * 1000);
	}

	if (player.newPosition.y < player.groundLevel) {
		player.newPosition.y = player.groundLevel;
		if (player.velocity.y < 0) player.velocity.y = 0;
	}
}
