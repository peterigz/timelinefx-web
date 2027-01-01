import * as THREE from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { attribute, instanceColor, max, vertexColor } from "three/tsl";
import { BlockTileShape, type Vec3, clamp, vec3 } from "./types.js";

const PI = Math.PI;
const TWO_PI = Math.PI * 2;

interface RgbColor {
	r: number;
	g: number;
	b: number;
}

interface PbrParams {
	metallic: number;
	roughness: number;
	ao: number;
	emissive: number;
}

function rgb(r: number, g: number, b: number): RgbColor {
	return { r, g, b };
}

function pbr(metallic: number, roughness: number, ao: number, emissive = 0): PbrParams {
	return { metallic, roughness, ao, emissive };
}

function srgbByteToLinear(byteValue: number): number {
	const normalized = clamp(byteValue / 255, 0, 1);
	return Math.pow(normalized, 2.2);
}

function clamp01(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothStep(edge0: number, edge1: number, value: number): number {
	const t = clamp01((value - edge0) / (edge1 - edge0));
	return t * t * (3 - 2 * t);
}

function lerpRgb(first: RgbColor, second: RgbColor, weight: number): RgbColor {
	const t = clamp01(weight);
	return {
		r: first.r + (second.r - first.r) * t,
		g: first.g + (second.g - first.g) * t,
		b: first.b + (second.b - first.b) * t
	};
}

function normalize3(v: [number, number, number]): [number, number, number] {
	const lenSq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
	if (lenSq > 1e-12) {
		const inv = 1 / Math.sqrt(lenSq);
		v[0] *= inv;
		v[1] *= inv;
		v[2] *= inv;
	}
	return v;
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
	return [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0]
	];
}

function buildOrthonormalBasis(axis: readonly [number, number, number]): {
	right: [number, number, number];
	up: [number, number, number];
} {
	const reference: [number, number, number] = Math.abs(axis[1]) > 0.92 ? [1, 0, 0] : [0, 1, 0];
	const right = normalize3(cross3(reference, axis));
	const up = normalize3(cross3(axis, right));
	return { right, up };
}

class ProceduralMeshBuilder {
	readonly positions: number[] = [];
	readonly normals: number[] = [];
	readonly uvs: number[] = [];
	readonly colors: number[] = [];
	readonly pbrParams: number[] = [];
	readonly indices: number[] = [];
	private readonly flipV: boolean;

	constructor(flipV = false) {
		this.flipV = flipV;
	}

	get vertexCount(): number {
		return this.positions.length / 3;
	}

	pushVertex(
		position: readonly [number, number, number],
		normal: readonly [number, number, number],
		uv: readonly [number, number],
		color: RgbColor,
		material: PbrParams
	): number {
		const index = this.vertexCount;
		this.positions.push(position[0], position[1], position[2]);
		this.normals.push(normal[0], normal[1], normal[2]);
		this.uvs.push(uv[0], this.flipV ? 1 - uv[1] : uv[1]);
		this.colors.push(srgbByteToLinear(color.r), srgbByteToLinear(color.g), srgbByteToLinear(color.b));
		this.pbrParams.push(material.metallic, material.roughness, material.ao, material.emissive);
		return index;
	}

	pushTriangle(i0: number, i1: number, i2: number): void {
		this.indices.push(i0, i1, i2);
	}

	rotateYaw(radians: number): void {
		const cos = Math.cos(radians);
		const sin = Math.sin(radians);
		for (let i = 0; i < this.positions.length; i += 3) {
			const px = this.positions[i];
			const pz = this.positions[i + 2];
			this.positions[i] = px * cos + pz * sin;
			this.positions[i + 2] = -px * sin + pz * cos;

			const nx = this.normals[i];
			const nz = this.normals[i + 2];
			this.normals[i] = nx * cos + nz * sin;
			this.normals[i + 2] = -nx * sin + nz * cos;
		}
	}

	toBufferGeometry(includeVertexPbr = true): THREE.BufferGeometry {
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
		geometry.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
		geometry.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
		if (includeVertexPbr) {
			geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
			geometry.setAttribute("aPbrParams", new THREE.Float32BufferAttribute(this.pbrParams, 4));
		}
		geometry.setIndex(this.indices);
		geometry.computeBoundingSphere();
		return geometry;
	}
}

const WHITE_RGB = rgb(255, 255, 255);
const DEFAULT_PBR = pbr(0, 1, 1, 0);
const ZERO_UV: readonly [number, number] = [0, 0];

function pushWeaponQuad(
	mesh: ProceduralMeshBuilder,
	c0: readonly [number, number, number],
	c1: readonly [number, number, number],
	c2: readonly [number, number, number],
	c3: readonly [number, number, number],
	normal: readonly [number, number, number],
	color: RgbColor,
	material: PbrParams
): void {
	const base = mesh.vertexCount;
	mesh.pushVertex(c0, normal, ZERO_UV, color, material);
	mesh.pushVertex(c1, normal, ZERO_UV, color, material);
	mesh.pushVertex(c2, normal, ZERO_UV, color, material);
	mesh.pushVertex(c3, normal, ZERO_UV, color, material);
	mesh.pushTriangle(base + 2, base + 1, base + 0);
	mesh.pushTriangle(base + 0, base + 3, base + 2);
}

function pushWeaponBox(
	mesh: ProceduralMeshBuilder,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	color: RgbColor,
	material: PbrParams
): void {
	pushWeaponQuad(mesh, [minX, minY, minZ], [maxX, minY, minZ], [maxX, maxY, minZ], [minX, maxY, minZ], [0, 0, -1], color, material);
	pushWeaponQuad(mesh, [minX, minY, maxZ], [minX, maxY, maxZ], [maxX, maxY, maxZ], [maxX, minY, maxZ], [0, 0, 1], color, material);
	pushWeaponQuad(mesh, [minX, minY, minZ], [minX, maxY, minZ], [minX, maxY, maxZ], [minX, minY, maxZ], [-1, 0, 0], color, material);
	pushWeaponQuad(mesh, [maxX, minY, minZ], [maxX, minY, maxZ], [maxX, maxY, maxZ], [maxX, maxY, minZ], [1, 0, 0], color, material);
	pushWeaponQuad(mesh, [minX, minY, minZ], [minX, minY, maxZ], [maxX, minY, maxZ], [maxX, minY, minZ], [0, -1, 0], color, material);
	pushWeaponQuad(mesh, [minX, maxY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ], [minX, maxY, maxZ], [0, 1, 0], color, material);
}

function pushWeaponTube(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerY: number,
	zBack: number,
	zFront: number,
	radiusBack: number,
	radiusFront: number,
	sides: number,
	color: RgbColor,
	material: PbrParams,
	inward: boolean
): void {
	const length = zBack - zFront;
	const deltaRadius = radiusFront - radiusBack;
	const slopeLength = Math.hypot(length, deltaRadius);
	let radialScale = slopeLength > 1e-6 ? length / slopeLength : 1;
	let normalZ = slopeLength > 1e-6 ? deltaRadius / slopeLength : 0;
	if (inward) {
		radialScale = -radialScale;
		normalZ = -normalZ;
	}
	const angleStep = TWO_PI / sides;
	const sideBase = mesh.vertexCount;
	for (let i = 0; i < sides; i++) {
		const angle = i * angleStep;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		const normal: [number, number, number] = [cos * radialScale, sin * radialScale, normalZ];
		mesh.pushVertex([centerX + radiusBack * cos, centerY + radiusBack * sin, zBack], normal, ZERO_UV, color, material);
		mesh.pushVertex([centerX + radiusFront * cos, centerY + radiusFront * sin, zFront], normal, ZERO_UV, color, material);
	}
	for (let i = 0; i < sides; i++) {
		const next = (i + 1) % sides;
		const back0 = sideBase + i * 2;
		const front0 = back0 + 1;
		const back1 = sideBase + next * 2;
		const front1 = back1 + 1;
		if (inward) {
			mesh.pushTriangle(back0, back1, front0);
			mesh.pushTriangle(back1, front1, front0);
		} else {
			mesh.pushTriangle(back0, front0, back1);
			mesh.pushTriangle(back1, front0, front1);
		}
	}
}

function pushWeaponDisk(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerY: number,
	zPosition: number,
	radius: number,
	sides: number,
	color: RgbColor,
	material: PbrParams,
	facingFront: boolean
): void {
	if (radius <= 1e-5) return;
	const normal: [number, number, number] = [0, 0, facingFront ? -1 : 1];
	const angleStep = TWO_PI / sides;
	const centerIndex = mesh.vertexCount;
	mesh.pushVertex([centerX, centerY, zPosition], normal, ZERO_UV, color, material);
	for (let i = 0; i < sides; i++) {
		const angle = i * angleStep;
		mesh.pushVertex([centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle), zPosition], normal, ZERO_UV, color, material);
	}
	for (let i = 0; i < sides; i++) {
		const rim0 = centerIndex + 1 + i;
		const rim1 = centerIndex + 1 + ((i + 1) % sides);
		if (facingFront) {
			mesh.pushTriangle(centerIndex, rim1, rim0);
		} else {
			mesh.pushTriangle(centerIndex, rim0, rim1);
		}
	}
}

function pushWeaponCylinder(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerY: number,
	zBack: number,
	zFront: number,
	radiusBack: number,
	radiusFront: number,
	sides: number,
	color: RgbColor,
	material: PbrParams,
	capBack: boolean,
	capFront: boolean
): void {
	pushWeaponTube(mesh, centerX, centerY, zBack, zFront, radiusBack, radiusFront, sides, color, material, false);
	if (capBack) pushWeaponDisk(mesh, centerX, centerY, zBack, radiusBack, sides, color, material, false);
	if (capFront) pushWeaponDisk(mesh, centerX, centerY, zFront, radiusFront, sides, color, material, true);
}

function pushWeaponMuzzleRing(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerY: number,
	zBack: number,
	zFront: number,
	innerRadius: number,
	outerRadius: number,
	sides: number,
	outerColor: RgbColor,
	outerParams: PbrParams,
	boreColor: RgbColor,
	boreParams: PbrParams
): void {
	pushWeaponTube(mesh, centerX, centerY, zBack, zFront, outerRadius, outerRadius, sides, outerColor, outerParams, false);
	pushWeaponTube(mesh, centerX, centerY, zBack, zFront, innerRadius, innerRadius, sides, boreColor, boreParams, true);

	const angleStep = TWO_PI / sides;
	const frontNormal: [number, number, number] = [0, 0, -1];
	const faceBase = mesh.vertexCount;
	for (let i = 0; i < sides; i++) {
		const angle = i * angleStep;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		mesh.pushVertex([centerX + outerRadius * cos, centerY + outerRadius * sin, zFront], frontNormal, ZERO_UV, outerColor, outerParams);
		mesh.pushVertex([centerX + innerRadius * cos, centerY + innerRadius * sin, zFront], frontNormal, ZERO_UV, outerColor, outerParams);
	}
	for (let i = 0; i < sides; i++) {
		const next = (i + 1) % sides;
		const outer0 = faceBase + i * 2;
		const inner0 = outer0 + 1;
		const outer1 = faceBase + next * 2;
		const inner1 = outer1 + 1;
		mesh.pushTriangle(outer0, inner0, outer1);
		mesh.pushTriangle(inner0, inner1, outer1);
	}

	pushWeaponDisk(mesh, centerX, centerY, zBack, innerRadius, sides, boreColor, boreParams, true);
}

function pushTexturedBox(
	mesh: ProceduralMeshBuilder,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	uvScale: number
): void {
	//Front (-Z)
	{
		const uLeft = (0.5 - maxX) * uvScale;
		const uRight = (0.5 - minX) * uvScale;
		const vTop = (0.5 - maxY) * uvScale;
		const vBottom = (0.5 - minY) * uvScale;
		const base = mesh.vertexCount;
		mesh.pushVertex([minX, minY, minZ], [0, 0, -1], [uRight, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, minY, minZ], [0, 0, -1], [uLeft, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, maxY, minZ], [0, 0, -1], [uLeft, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([minX, maxY, minZ], [0, 0, -1], [uRight, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushTriangle(base + 2, base + 1, base + 0);
		mesh.pushTriangle(base + 0, base + 3, base + 2);
	}

	//Back (+Z)
	{
		const uLeft = (minX + 0.5) * uvScale;
		const uRight = (maxX + 0.5) * uvScale;
		const vTop = (0.5 - maxY) * uvScale;
		const vBottom = (0.5 - minY) * uvScale;
		const base = mesh.vertexCount;
		mesh.pushVertex([minX, minY, maxZ], [0, 0, 1], [uLeft, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([minX, maxY, maxZ], [0, 0, 1], [uLeft, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, maxY, maxZ], [0, 0, 1], [uRight, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, minY, maxZ], [0, 0, 1], [uRight, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushTriangle(base + 2, base + 1, base + 0);
		mesh.pushTriangle(base + 0, base + 3, base + 2);
	}

	//Left (-X)
	{
		const uLeft = (minZ + 0.5) * uvScale;
		const uRight = (maxZ + 0.5) * uvScale;
		const vTop = (0.5 - maxY) * uvScale;
		const vBottom = (0.5 - minY) * uvScale;
		const base = mesh.vertexCount;
		mesh.pushVertex([minX, minY, minZ], [-1, 0, 0], [uLeft, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([minX, maxY, minZ], [-1, 0, 0], [uLeft, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([minX, maxY, maxZ], [-1, 0, 0], [uRight, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([minX, minY, maxZ], [-1, 0, 0], [uRight, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushTriangle(base + 2, base + 1, base + 0);
		mesh.pushTriangle(base + 0, base + 3, base + 2);
	}

	//Right (+X)
	{
		const uLeft = (0.5 - maxZ) * uvScale;
		const uRight = (0.5 - minZ) * uvScale;
		const vTop = (0.5 - maxY) * uvScale;
		const vBottom = (0.5 - minY) * uvScale;
		const base = mesh.vertexCount;
		mesh.pushVertex([maxX, minY, minZ], [1, 0, 0], [uRight, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, minY, maxZ], [1, 0, 0], [uLeft, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, maxY, maxZ], [1, 0, 0], [uLeft, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, maxY, minZ], [1, 0, 0], [uRight, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushTriangle(base + 2, base + 1, base + 0);
		mesh.pushTriangle(base + 0, base + 3, base + 2);
	}

	//Bottom (-Y)
	{
		const uLeft = (minX + 0.5) * uvScale;
		const uRight = (maxX + 0.5) * uvScale;
		const vTop = (0.5 - maxZ) * uvScale;
		const vBottom = (0.5 - minZ) * uvScale;
		const base = mesh.vertexCount;
		mesh.pushVertex([minX, minY, minZ], [0, -1, 0], [uLeft, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([minX, minY, maxZ], [0, -1, 0], [uLeft, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, minY, maxZ], [0, -1, 0], [uRight, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, minY, minZ], [0, -1, 0], [uRight, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushTriangle(base + 2, base + 1, base + 0);
		mesh.pushTriangle(base + 0, base + 3, base + 2);
	}

	//Top (+Y)
	{
		const uLeft = (minX + 0.5) * uvScale;
		const uRight = (maxX + 0.5) * uvScale;
		const vTop = (minZ + 0.5) * uvScale;
		const vBottom = (maxZ + 0.5) * uvScale;
		const base = mesh.vertexCount;
		mesh.pushVertex([minX, maxY, minZ], [0, 1, 0], [uLeft, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, maxY, minZ], [0, 1, 0], [uRight, vTop], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([maxX, maxY, maxZ], [0, 1, 0], [uRight, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([minX, maxY, maxZ], [0, 1, 0], [uLeft, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushTriangle(base + 2, base + 1, base + 0);
		mesh.pushTriangle(base + 0, base + 3, base + 2);
	}
}

function pushTexturedArcWall(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerZ: number,
	radius: number,
	yBottom: number,
	yTop: number,
	angleStart: number,
	angleEnd: number,
	segments: number,
	uStart: number,
	uEnd: number
): void {
	const vTop = 0.5 - yTop;
	const vBottom = 0.5 - yBottom;
	const base = mesh.vertexCount;
	for (let step = 0; step <= segments; step++) {
		const fraction = step / segments;
		const angle = angleStart + (angleEnd - angleStart) * fraction;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		const x = centerX + radius * cos;
		const z = centerZ - radius * sin;
		const normal: [number, number, number] = [cos, 0, -sin];
		const u = uStart + (uEnd - uStart) * fraction;
		mesh.pushVertex([x, yBottom, z], normal, [u, vBottom], WHITE_RGB, DEFAULT_PBR);
		mesh.pushVertex([x, yTop, z], normal, [u, vTop], WHITE_RGB, DEFAULT_PBR);
	}
	for (let i = 0; i < segments; i++) {
		const bottom0 = base + i * 2;
		const top0 = bottom0 + 1;
		const bottom1 = bottom0 + 2;
		const top1 = bottom0 + 3;
		mesh.pushTriangle(bottom0, bottom1, top1);
		mesh.pushTriangle(bottom0, top1, top0);
	}
}

function pushTexturedVerticalWall(
	mesh: ProceduralMeshBuilder,
	startX: number,
	startZ: number,
	endX: number,
	endZ: number,
	yBottom: number,
	yTop: number,
	uStart: number,
	uEnd: number
): void {
	const dx = endX - startX;
	const dz = endZ - startZ;
	const length = Math.hypot(dx, dz);
	if (length <= 1e-6) return;
	const tx = dx / length;
	const tz = dz / length;
	const normal: [number, number, number] = [-tz, 0, tx];
	const vTop = 0.5 - yTop;
	const vBottom = 0.5 - yBottom;
	const base = mesh.vertexCount;
	mesh.pushVertex([startX, yBottom, startZ], normal, [uStart, vBottom], WHITE_RGB, DEFAULT_PBR);
	mesh.pushVertex([startX, yTop, startZ], normal, [uStart, vTop], WHITE_RGB, DEFAULT_PBR);
	mesh.pushVertex([endX, yBottom, endZ], normal, [uEnd, vBottom], WHITE_RGB, DEFAULT_PBR);
	mesh.pushVertex([endX, yTop, endZ], normal, [uEnd, vTop], WHITE_RGB, DEFAULT_PBR);
	mesh.pushTriangle(base + 0, base + 2, base + 3);
	mesh.pushTriangle(base + 0, base + 3, base + 1);
}

function pushTexturedCapFan(
	mesh: ProceduralMeshBuilder,
	pivotX: number,
	pivotZ: number,
	perimeterX: readonly number[],
	perimeterZ: readonly number[],
	yPosition: number,
	facingUp: boolean,
	closedLoop: boolean
): void {
	const pointCount = perimeterX.length;
	if (pointCount < 2) return;
	const normal: [number, number, number] = [0, facingUp ? 1 : -1, 0];
	const pivotIndex = mesh.vertexCount;
	mesh.pushVertex([pivotX, yPosition, pivotZ], normal, [pivotX + 0.5, facingUp ? pivotZ + 0.5 : 0.5 - pivotZ], WHITE_RGB, DEFAULT_PBR);
	for (let i = 0; i < pointCount; i++) {
		const px = perimeterX[i];
		const pz = perimeterZ[i];
		mesh.pushVertex([px, yPosition, pz], normal, [px + 0.5, facingUp ? pz + 0.5 : 0.5 - pz], WHITE_RGB, DEFAULT_PBR);
	}
	const triangleCount = closedLoop ? pointCount : pointCount - 1;
	for (let i = 0; i < triangleCount; i++) {
		const rim0 = pivotIndex + 1 + i;
		const rim1 = pivotIndex + 1 + ((i + 1) % pointCount);
		if (facingUp) {
			mesh.pushTriangle(pivotIndex, rim0, rim1);
		} else {
			mesh.pushTriangle(pivotIndex, rim1, rim0);
		}
	}
}

function pushProceduralDiskY(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerZ: number,
	yPosition: number,
	radius: number,
	sides: number,
	color: RgbColor,
	material: PbrParams,
	facingUp: boolean
): void {
	if (radius <= 1e-5) return;
	const normal: [number, number, number] = [0, facingUp ? 1 : -1, 0];
	const angleStep = TWO_PI / sides;
	const centerIndex = mesh.vertexCount;
	mesh.pushVertex([centerX, yPosition, centerZ], normal, ZERO_UV, color, material);
	for (let i = 0; i < sides; i++) {
		const angle = i * angleStep;
		mesh.pushVertex([centerX + radius * Math.cos(angle), yPosition, centerZ + radius * Math.sin(angle)], normal, ZERO_UV, color, material);
	}
	for (let i = 0; i < sides; i++) {
		const rim0 = centerIndex + 1 + i;
		const rim1 = centerIndex + 1 + ((i + 1) % sides);
		if (facingUp) {
			mesh.pushTriangle(centerIndex, rim1, rim0);
		} else {
			mesh.pushTriangle(centerIndex, rim0, rim1);
		}
	}
}

function pushProceduralCylinderY(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerZ: number,
	yBottom: number,
	yTop: number,
	radiusBottom: number,
	radiusTop: number,
	sides: number,
	color: RgbColor,
	material: PbrParams,
	capBottom: boolean,
	capTop: boolean
): void {
	const height = yTop - yBottom;
	const deltaRadius = radiusTop - radiusBottom;
	const slopeLength = Math.hypot(height, deltaRadius);
	const radialScale = slopeLength > 1e-6 ? height / slopeLength : 1;
	const normalY = slopeLength > 1e-6 ? -deltaRadius / slopeLength : 0;
	const angleStep = TWO_PI / sides;
	const sideBase = mesh.vertexCount;
	for (let i = 0; i < sides; i++) {
		const angle = i * angleStep;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		const normal: [number, number, number] = [cos * radialScale, normalY, sin * radialScale];
		mesh.pushVertex([centerX + radiusBottom * cos, yBottom, centerZ + radiusBottom * sin], normal, ZERO_UV, color, material);
		mesh.pushVertex([centerX + radiusTop * cos, yTop, centerZ + radiusTop * sin], normal, ZERO_UV, color, material);
	}
	for (let i = 0; i < sides; i++) {
		const next = (i + 1) % sides;
		const bottom0 = sideBase + i * 2;
		const top0 = bottom0 + 1;
		const bottom1 = sideBase + next * 2;
		const top1 = bottom1 + 1;
		mesh.pushTriangle(bottom0, top0, bottom1);
		mesh.pushTriangle(bottom1, top0, top1);
	}
	if (capBottom) pushProceduralDiskY(mesh, centerX, centerZ, yBottom, radiusBottom, sides, color, material, false);
	if (capTop) pushProceduralDiskY(mesh, centerX, centerZ, yTop, radiusTop, sides, color, material, true);
}

function pushProceduralRingY(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerZ: number,
	yPosition: number,
	innerRadius: number,
	outerRadius: number,
	sides: number,
	color: RgbColor,
	material: PbrParams
): void {
	const angleStep = TWO_PI / sides;
	const upNormal: [number, number, number] = [0, 1, 0];
	const ringBase = mesh.vertexCount;
	for (let i = 0; i < sides; i++) {
		const angle = i * angleStep;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		mesh.pushVertex([centerX + outerRadius * cos, yPosition, centerZ + outerRadius * sin], upNormal, ZERO_UV, color, material);
		mesh.pushVertex([centerX + innerRadius * cos, yPosition, centerZ + innerRadius * sin], upNormal, ZERO_UV, color, material);
	}
	for (let i = 0; i < sides; i++) {
		const next = (i + 1) % sides;
		const outer0 = ringBase + i * 2;
		const inner0 = outer0 + 1;
		const outer1 = ringBase + next * 2;
		const inner1 = outer1 + 1;
		mesh.pushTriangle(outer0, inner0, outer1);
		mesh.pushTriangle(inner0, inner1, outer1);
	}
}

function pushProceduralSphere(
	mesh: ProceduralMeshBuilder,
	centerX: number,
	centerY: number,
	centerZ: number,
	radius: number,
	slices: number,
	stacks: number,
	color: RgbColor,
	material: PbrParams
): void {
	if (radius <= 1e-5 || slices < 3 || stacks < 2) return;
	const sliceStep = TWO_PI / slices;
	const stackStep = PI / stacks;
	const base = mesh.vertexCount;
	for (let stack = 0; stack <= stacks; stack++) {
		const phi = -PI * 0.5 + stack * stackStep;
		const cosPhi = Math.cos(phi);
		const sinPhi = Math.sin(phi);
		for (let slice = 0; slice < slices; slice++) {
			const theta = slice * sliceStep;
			const nx = cosPhi * Math.cos(theta);
			const ny = sinPhi;
			const nz = cosPhi * Math.sin(theta);
			mesh.pushVertex(
				[centerX + radius * nx, centerY + radius * ny, centerZ + radius * nz],
				[nx, ny, nz],
				ZERO_UV,
				color,
				material
			);
		}
	}
	for (let stack = 0; stack < stacks; stack++) {
		const row0 = base + stack * slices;
		const row1 = row0 + slices;
		for (let slice = 0; slice < slices; slice++) {
			const nextSlice = (slice + 1) % slices;
			const bottom0 = row0 + slice;
			const bottom1 = row0 + nextSlice;
			const top0 = row1 + slice;
			const top1 = row1 + nextSlice;
			if (stack > 0) mesh.pushTriangle(bottom0, top0, bottom1);
			if (stack < stacks - 1) mesh.pushTriangle(bottom1, top0, top1);
		}
	}
}

export interface ProceduralWeaponBuildResult {
	geometry: THREE.BufferGeometry;
	muzzleOffset: Vec3;
}

function finalizeWeaponMesh(builder: ProceduralMeshBuilder, rawMuzzle: Vec3, yawRadians: number): ProceduralWeaponBuildResult {
	const cos = Math.cos(yawRadians);
	const sin = Math.sin(yawRadians);
	builder.rotateYaw(yawRadians);
	return {
		geometry: builder.toBufferGeometry(true),
		muzzleOffset: vec3(rawMuzzle.x * cos + rawMuzzle.z * sin, rawMuzzle.y, -rawMuzzle.x * sin + rawMuzzle.z * cos)
	};
}

export function buildProceduralMachineGun(yawRadians: number): ProceduralWeaponBuildResult {
	const mesh = new ProceduralMeshBuilder();
	const barrelSides = 24;
	const tubeSides = 16;
	const barrelY = 0.015;
	const muzzleZ = -0.465;

	const receiverColor = rgb(52, 56, 64);
	const receiverPbr = pbr(0.45, 0.48, 1.0);
	const barrelColor = rgb(158, 166, 178);
	const barrelPbr = pbr(0.94, 0.24, 1.0);
	const chromeColor = rgb(212, 218, 228);
	const chromePbr = pbr(0.98, 0.14, 1.0);
	const brassColor = rgb(205, 158, 92);
	const brassPbr = pbr(0.92, 0.26, 1.0);
	const boreColor = rgb(18, 20, 24);
	const borePbr = pbr(0.20, 0.85, 0.35);

	pushWeaponBox(mesh, -0.032, -0.052, -0.080, 0.032, 0.032, 0.160, receiverColor, receiverPbr);
	pushWeaponCylinder(mesh, 0, barrelY, 0.170, -0.100, 0.034, 0.031, barrelSides, receiverColor, receiverPbr, true, true);
	pushWeaponBox(mesh, -0.022, -0.120, 0.020, 0.022, -0.048, 0.110, boreColor, borePbr);

	pushWeaponCylinder(mesh, 0, barrelY, -0.095, -0.125, 0.0335, 0.0335, barrelSides, brassColor, brassPbr, true, true);
	pushWeaponCylinder(mesh, 0, barrelY, -0.120, -0.415, 0.022, 0.0195, barrelSides, barrelColor, barrelPbr, false, false);

	for (const ringZ of [-0.180, -0.240, -0.300]) {
		pushWeaponCylinder(mesh, 0, barrelY, ringZ, ringZ - 0.018, 0.0255, 0.0255, barrelSides, chromeColor, chromePbr, true, true);
	}

	pushWeaponCylinder(mesh, 0, barrelY, -0.410, -0.425, 0.020, 0.025, barrelSides, chromeColor, chromePbr, true, false);
	pushWeaponMuzzleRing(mesh, 0, barrelY, -0.425, muzzleZ, 0.0145, 0.025, barrelSides, barrelColor, barrelPbr, boreColor, borePbr);

	pushWeaponCylinder(mesh, 0, -0.024, -0.040, -0.340, 0.013, 0.013, tubeSides, barrelColor, barrelPbr, true, false);
	pushWeaponCylinder(mesh, 0, -0.024, -0.340, -0.365, 0.014, 0.010, tubeSides, brassColor, brassPbr, true, true);
	pushWeaponBox(mesh, -0.016, -0.036, -0.168, 0.016, 0.018, -0.150, receiverColor, receiverPbr);
	pushWeaponBox(mesh, -0.016, -0.036, -0.298, 0.016, 0.018, -0.280, receiverColor, receiverPbr);

	pushWeaponBox(mesh, -0.011, 0.044, -0.110, 0.011, 0.054, 0.140, chromeColor, chromePbr);
	pushWeaponBox(mesh, -0.014, 0.054, 0.110, -0.007, 0.068, 0.135, chromeColor, chromePbr);
	pushWeaponBox(mesh, 0.007, 0.054, 0.110, 0.014, 0.068, 0.135, chromeColor, chromePbr);
	pushWeaponBox(mesh, -0.003, 0.038, -0.452, 0.003, 0.056, -0.435, brassColor, brassPbr);

	return finalizeWeaponMesh(mesh, vec3(0, barrelY, muzzleZ), yawRadians);
}

export function buildProceduralPlasmaGun(yawRadians: number): ProceduralWeaponBuildResult {
	const mesh = new ProceduralMeshBuilder();
	const barrelSides = 24;
	const tubeSides = 16;
	const barrelY = 0.014;
	const muzzleZ = -0.460;

	const chassisColor = rgb(44, 50, 62);
	const chassisPbr = pbr(0.55, 0.44, 1.0);
	const shroudColor = rgb(176, 188, 202);
	const shroudPbr = pbr(0.90, 0.24, 1.0);
	const chromeColor = rgb(218, 226, 238);
	const chromePbr = pbr(0.98, 0.14, 1.0);
	const plasmaColor = rgb(72, 224, 255);
	const plasmaPbr = pbr(0.15, 0.12, 1.0, 0.85);
	const boreColor = rgb(16, 22, 28);
	const borePbr = pbr(0.20, 0.85, 0.35);

	pushWeaponBox(mesh, -0.040, -0.056, -0.100, 0.040, 0.036, 0.155, chassisColor, chassisPbr);
	pushWeaponBox(mesh, -0.048, -0.034, -0.115, -0.038, 0.024, 0.125, shroudColor, shroudPbr);
	pushWeaponBox(mesh, 0.038, -0.034, -0.115, 0.048, 0.024, 0.125, shroudColor, shroudPbr);
	pushWeaponCylinder(mesh, 0, barrelY, 0.175, -0.110, 0.044, 0.044, barrelSides, chassisColor, chassisPbr, true, true);
	pushWeaponCylinder(mesh, 0, barrelY, 0.145, 0.105, 0.0465, 0.0465, barrelSides, plasmaColor, plasmaPbr, true, true);
	pushWeaponCylinder(mesh, 0, barrelY, 0.180, 0.155, 0.041, 0.045, barrelSides, chromeColor, chromePbr, true, true);
	pushWeaponBox(mesh, -0.024, -0.122, 0.015, 0.024, -0.050, 0.105, boreColor, borePbr);

	pushWeaponCylinder(mesh, 0, barrelY, -0.095, -0.135, 0.046, 0.041, barrelSides, shroudColor, shroudPbr, true, true);
	pushWeaponCylinder(mesh, 0, barrelY, -0.130, -0.405, 0.029, 0.027, barrelSides, plasmaColor, plasmaPbr, false, false);

	for (const coilZ of [-0.155, -0.215, -0.275, -0.335]) {
		pushWeaponCylinder(mesh, 0, barrelY, coilZ, coilZ - 0.036, 0.038, 0.038, barrelSides, chassisColor, chassisPbr, true, true);
		pushWeaponCylinder(mesh, 0, barrelY, coilZ - 0.008, coilZ - 0.028, 0.0415, 0.0415, barrelSides, chromeColor, chromePbr, true, true);
	}

	pushWeaponCylinder(mesh, 0, barrelY, -0.395, -0.415, 0.035, 0.043, barrelSides, shroudColor, shroudPbr, true, false);
	pushWeaponMuzzleRing(mesh, 0, barrelY, -0.415, muzzleZ, 0.029, 0.043, barrelSides, chromeColor, chromePbr, boreColor, borePbr);
	pushWeaponDisk(mesh, 0, barrelY, -0.417, 0.024, barrelSides, plasmaColor, plasmaPbr, true);

	pushWeaponBox(mesh, -0.046, barrelY - 0.008, -0.445, -0.036, barrelY + 0.008, -0.105, chassisColor, chassisPbr);
	pushWeaponBox(mesh, 0.036, barrelY - 0.008, -0.445, 0.046, barrelY + 0.008, -0.105, chassisColor, chassisPbr);
	pushWeaponCylinder(mesh, 0, -0.040, -0.060, -0.320, 0.019, 0.019, tubeSides, chassisColor, chassisPbr, true, false);
	pushWeaponCylinder(mesh, 0, -0.040, -0.320, -0.355, 0.019, 0.014, tubeSides, plasmaColor, plasmaPbr, true, true);
	pushWeaponBox(mesh, -0.022, -0.056, -0.195, 0.022, -0.014, -0.165, shroudColor, shroudPbr);
	pushWeaponBox(mesh, -0.022, -0.056, -0.315, 0.022, -0.014, -0.285, shroudColor, shroudPbr);

	pushWeaponBox(mesh, -0.018, 0.052, -0.410, 0.018, 0.064, 0.085, shroudColor, shroudPbr);
	pushWeaponBox(mesh, -0.007, 0.064, -0.370, 0.007, 0.068, 0.065, plasmaColor, plasmaPbr);
	pushWeaponBox(mesh, -0.020, 0.064, 0.045, -0.012, 0.080, 0.082, chromeColor, chromePbr);
	pushWeaponBox(mesh, 0.012, 0.064, 0.045, 0.020, 0.080, 0.082, chromeColor, chromePbr);
	pushWeaponBox(mesh, -0.004, 0.056, -0.452, 0.004, 0.074, -0.422, plasmaColor, plasmaPbr);

	return finalizeWeaponMesh(mesh, vec3(0, barrelY, muzzleZ), yawRadians);
}

export function buildProceduralRocketLauncher(yawRadians: number): ProceduralWeaponBuildResult {
	const mesh = new ProceduralMeshBuilder();
	const barrelSides = 24;
	const tubeSides = 16;
	const barrelY = 0.018;
	const muzzleZ = -0.490;
	const scopeX = -0.064;
	const scopeY = barrelY + 0.024;

	const tubeColor = rgb(78, 92, 64);
	const tubePbr = pbr(0.28, 0.58, 1.0);
	const steelColor = rgb(56, 62, 70);
	const steelPbr = pbr(0.84, 0.34, 1.0);
	const hazardColor = rgb(224, 168, 42);
	const hazardPbr = pbr(0.18, 0.38, 1.0);
	const chromeColor = rgb(184, 194, 206);
	const chromePbr = pbr(0.94, 0.20, 1.0);
	const boreColor = rgb(22, 24, 28);
	const borePbr = pbr(0.15, 0.82, 0.35);

	pushWeaponCylinder(mesh, 0, barrelY, 0.185, -0.425, 0.046, 0.046, barrelSides, tubeColor, tubePbr, false, false);
	pushWeaponCylinder(mesh, 0, barrelY, 0.235, 0.185, 0.056, 0.046, barrelSides, steelColor, steelPbr, true, false);
	pushWeaponDisk(mesh, 0, barrelY, 0.237, 0.042, barrelSides, boreColor, borePbr, false);

	for (const bandZ of [0.125, -0.045, -0.235]) {
		pushWeaponCylinder(mesh, 0, barrelY, bandZ, bandZ - 0.026, 0.050, 0.050, barrelSides, steelColor, steelPbr, true, true);
	}
	pushWeaponCylinder(mesh, 0, barrelY, -0.320, -0.348, 0.048, 0.048, barrelSides, hazardColor, hazardPbr, true, true);
	pushWeaponCylinder(mesh, 0, barrelY, -0.362, -0.382, 0.048, 0.048, barrelSides, hazardColor, hazardPbr, true, true);

	pushWeaponCylinder(mesh, 0, barrelY, -0.415, -0.440, 0.047, 0.055, barrelSides, steelColor, steelPbr, true, false);
	pushWeaponMuzzleRing(mesh, 0, barrelY, -0.440, muzzleZ, 0.039, 0.055, barrelSides, steelColor, steelPbr, boreColor, borePbr);
	pushWeaponCylinder(mesh, 0, barrelY, -0.442, -0.478, 0.028, 0.008, tubeSides, hazardColor, hazardPbr, false, true);

	pushWeaponBox(mesh, -0.024, -0.048, -0.210, 0.024, -0.018, 0.095, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.018, -0.118, -0.045, 0.018, -0.044, 0.015, boreColor, borePbr);
	pushWeaponBox(mesh, -0.010, -0.074, -0.090, 0.010, -0.066, -0.040, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.010, -0.074, -0.098, 0.010, -0.044, -0.090, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.017, -0.108, -0.205, 0.017, -0.044, -0.165, boreColor, borePbr);
	pushWeaponBox(mesh, -0.030, -0.056, 0.065, 0.030, -0.022, 0.145, boreColor, borePbr);

	pushWeaponBox(mesh, -0.068, barrelY + 0.008, -0.165, -0.038, barrelY + 0.024, -0.055, steelColor, steelPbr);
	pushWeaponCylinder(mesh, scopeX, scopeY, -0.020, -0.205, 0.015, 0.017, tubeSides, steelColor, steelPbr, true, false);
	pushWeaponCylinder(mesh, scopeX, scopeY, 0.005, -0.020, 0.019, 0.015, tubeSides, boreColor, borePbr, true, false);
	pushWeaponMuzzleRing(mesh, scopeX, scopeY, -0.205, -0.228, 0.013, 0.020, tubeSides, steelColor, steelPbr, boreColor, borePbr);
	pushWeaponDisk(mesh, scopeX, scopeY, -0.207, 0.012, tubeSides, chromeColor, chromePbr, true);
	pushWeaponDisk(mesh, scopeX, scopeY, 0.007, 0.013, tubeSides, chromeColor, chromePbr, false);

	pushWeaponBox(mesh, -0.010, barrelY + 0.042, -0.015, 0.010, barrelY + 0.070, 0.015, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.010, barrelY + 0.042, -0.225, 0.010, barrelY + 0.070, -0.195, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.012, barrelY + 0.068, -0.230, 0.012, barrelY + 0.080, 0.020, chromeColor, chromePbr);
	pushWeaponBox(mesh, -0.004, barrelY + 0.050, -0.478, 0.004, barrelY + 0.076, -0.456, hazardColor, hazardPbr);

	return finalizeWeaponMesh(mesh, vec3(0, barrelY, muzzleZ), yawRadians);
}

export function buildProceduralLaserGun(yawRadians: number): ProceduralWeaponBuildResult {
	const mesh = new ProceduralMeshBuilder();
	const barrelSides = 24;
	const tubeSides = 16;
	const barrelY = 0.016;
	const muzzleZ = -0.505;
	const batteryX = -0.044;
	const batteryY = -0.004;

	const ceramicColor = rgb(222, 228, 236);
	const ceramicPbr = pbr(0.12, 0.24, 1.0);
	const carbonColor = rgb(36, 40, 48);
	const carbonPbr = pbr(0.38, 0.48, 1.0);
	const copperColor = rgb(224, 134, 82);
	const copperPbr = pbr(0.96, 0.20, 1.0);
	const laserColor = rgb(255, 56, 72);
	const laserPbr = pbr(0.10, 0.08, 1.0, 0.85);
	const boreColor = rgb(18, 20, 26);
	const borePbr = pbr(0.20, 0.85, 0.35);

	pushWeaponBox(mesh, -0.028, -0.046, -0.105, 0.028, 0.044, 0.165, carbonColor, carbonPbr);
	pushWeaponBox(mesh, -0.040, -0.032, -0.095, -0.026, 0.038, 0.155, ceramicColor, ceramicPbr);
	pushWeaponBox(mesh, 0.026, -0.032, -0.095, 0.040, 0.038, 0.155, ceramicColor, ceramicPbr);
	pushWeaponBox(mesh, -0.034, 0.040, -0.090, 0.034, 0.052, 0.150, ceramicColor, ceramicPbr);
	for (const cellZ of [0.120, 0.075, 0.030]) {
		pushWeaponBox(mesh, -0.014, 0.052, cellZ - 0.028, 0.014, 0.057, cellZ, laserColor, laserPbr);
	}
	pushWeaponBox(mesh, -0.032, -0.040, 0.155, 0.032, 0.046, 0.175, copperColor, copperPbr);
	pushWeaponBox(mesh, -0.020, -0.118, 0.020, 0.020, -0.042, 0.100, boreColor, borePbr);

	pushWeaponCylinder(mesh, batteryX, batteryY, 0.115, -0.025, 0.017, 0.017, tubeSides, carbonColor, carbonPbr, true, true);
	pushWeaponCylinder(mesh, batteryX, batteryY, 0.120, 0.100, 0.019, 0.019, tubeSides, copperColor, copperPbr, true, true);
	pushWeaponCylinder(mesh, batteryX, batteryY, -0.010, -0.030, 0.019, 0.019, tubeSides, copperColor, copperPbr, true, true);
	pushWeaponCylinder(mesh, batteryX, batteryY, 0.075, 0.015, 0.0185, 0.0185, tubeSides, laserColor, laserPbr, true, true);

	pushWeaponCylinder(mesh, 0, barrelY, -0.095, -0.135, 0.036, 0.030, barrelSides, ceramicColor, ceramicPbr, true, true);
	pushWeaponCylinder(mesh, 0, barrelY, -0.130, -0.445, 0.0115, 0.0115, barrelSides, laserColor, laserPbr, false, false);
	for (let finIndex = 0; finIndex < 6; finIndex++) {
		const finZ = -0.150 - finIndex * 0.018;
		pushWeaponCylinder(mesh, 0, barrelY, finZ, finZ - 0.007, 0.029, 0.029, barrelSides, copperColor, copperPbr, true, true);
	}

	for (const lensZ of [-0.285, -0.345, -0.405]) {
		pushWeaponCylinder(mesh, 0, barrelY, lensZ, lensZ - 0.014, 0.025, 0.025, barrelSides, carbonColor, carbonPbr, true, true);
		pushWeaponCylinder(mesh, 0, barrelY, lensZ - 0.003, lensZ - 0.011, 0.0275, 0.0275, barrelSides, copperColor, copperPbr, true, true);
	}

	pushWeaponCylinder(mesh, 0, barrelY, -0.435, -0.468, 0.028, 0.022, barrelSides, ceramicColor, ceramicPbr, true, false);
	pushWeaponMuzzleRing(mesh, 0, barrelY, -0.468, muzzleZ, 0.0125, 0.022, barrelSides, copperColor, copperPbr, boreColor, borePbr);
	pushWeaponDisk(mesh, 0, barrelY, -0.472, 0.0115, barrelSides, laserColor, laserPbr, true);

	pushWeaponBox(mesh, -0.034, barrelY - 0.006, -0.498, -0.023, barrelY + 0.006, -0.095, ceramicColor, ceramicPbr);
	pushWeaponBox(mesh, 0.023, barrelY - 0.006, -0.498, 0.034, barrelY + 0.006, -0.095, ceramicColor, ceramicPbr);
	pushWeaponBox(mesh, -0.012, -0.026, -0.465, 0.012, -0.006, -0.095, carbonColor, carbonPbr);

	pushWeaponBox(mesh, -0.010, 0.048, -0.038, 0.010, 0.058, -0.018, ceramicColor, ceramicPbr);
	pushWeaponBox(mesh, -0.018, 0.058, -0.040, 0.018, 0.064, -0.016, carbonColor, carbonPbr);
	pushWeaponBox(mesh, -0.018, 0.064, -0.038, -0.012, 0.080, -0.018, ceramicColor, ceramicPbr);
	pushWeaponBox(mesh, 0.012, 0.064, -0.038, 0.018, 0.080, -0.018, ceramicColor, ceramicPbr);
	pushWeaponBox(mesh, -0.007, 0.038, -0.298, 0.007, 0.064, -0.284, carbonColor, carbonPbr);
	pushWeaponBox(mesh, -0.006, 0.056, -0.284, 0.006, 0.062, -0.040, carbonColor, carbonPbr);
	pushWeaponBox(mesh, -0.003, barrelY + 0.020, -0.496, 0.003, barrelY + 0.042, -0.478, laserColor, laserPbr);

	return finalizeWeaponMesh(mesh, vec3(0, barrelY, muzzleZ), yawRadians);
}

export function buildProceduralRocket(): THREE.BufferGeometry {
	const mesh = new ProceduralMeshBuilder();
	const sides = 16;

	const bodyColor = rgb(78, 92, 64);
	const bodyPbr = pbr(0.32, 0.52, 1.0);
	const warheadColor = rgb(192, 52, 42);
	const warheadPbr = pbr(0.24, 0.36, 1.0);
	const stripeColor = rgb(228, 174, 44);
	const stripePbr = pbr(0.20, 0.36, 1.0);
	const steelColor = rgb(156, 166, 178);
	const steelPbr = pbr(0.92, 0.24, 1.0);
	const nozzleColor = rgb(20, 22, 26);
	const nozzlePbr = pbr(0.25, 0.85, 0.35);

	pushWeaponCylinder(mesh, 0, 0, 0, -0.045, 0.036, 0.026, sides, steelColor, steelPbr, true, false);
	pushWeaponDisk(mesh, 0, 0, 0.001, 0.028, sides, nozzleColor, nozzlePbr, false);

	pushWeaponCylinder(mesh, 0, 0, -0.045, -0.065, 0.026, 0.038, sides, steelColor, steelPbr, false, false);
	pushWeaponCylinder(mesh, 0, 0, -0.065, -0.150, 0.038, 0.040, sides, bodyColor, bodyPbr, false, false);
	pushWeaponBox(mesh, 0.024, -0.004, -0.135, 0.090, 0.004, -0.055, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.090, -0.004, -0.135, -0.024, 0.004, -0.055, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.004, 0.024, -0.135, 0.004, 0.090, -0.055, steelColor, steelPbr);
	pushWeaponBox(mesh, -0.004, -0.090, -0.135, 0.004, -0.024, -0.055, steelColor, steelPbr);

	pushWeaponCylinder(mesh, 0, 0, -0.150, -0.180, 0.040, 0.050, sides, bodyColor, bodyPbr, false, false);
	pushWeaponCylinder(mesh, 0, 0, -0.180, -0.275, 0.050, 0.050, sides, bodyColor, bodyPbr, false, false);
	pushWeaponCylinder(mesh, 0, 0, -0.255, -0.285, 0.052, 0.052, sides, stripeColor, stripePbr, true, true);
	pushWeaponCylinder(mesh, 0, 0, -0.275, -0.345, 0.050, 0.032, sides, warheadColor, warheadPbr, false, false);
	pushWeaponCylinder(mesh, 0, 0, -0.345, -0.400, 0.032, 0.011, sides, warheadColor, warheadPbr, false, false);
	pushWeaponCylinder(mesh, 0, 0, -0.400, -0.420, 0.011, 0.002, sides, steelColor, steelPbr, false, true);

	return mesh.toBufferGeometry(true);
}

//Procedural Biomechanical Target Drone
interface DronePalette {
	carapacePlateColor: RgbColor;
	carapacePlatePbr: PbrParams;
	carapaceEdgeColor: RgbColor;
	carapaceEdgePbr: PbrParams;
	ribCrestColor: RgbColor;
	ribCrestPbr: PbrParams;
	ribGrooveColor: RgbColor;
	ribGroovePbr: PbrParams;
	innerCrestColor: RgbColor;
	innerCrestPbr: PbrParams;
	innerTroughColor: RgbColor;
	innerTroughPbr: PbrParams;
	socketRimColor: RgbColor;
	socketRimPbr: PbrParams;
	boreDarkColor: RgbColor;
	boreDarkPbr: PbrParams;
	eyeCoreColor: RgbColor;
	eyeCorePbr: PbrParams;
	eyeIrisColor: RgbColor;
	eyeIrisPbr: PbrParams;
	eyeHaloColor: RgbColor;
	eyeHaloPbr: PbrParams;
	ventGlowColor: RgbColor;
}

interface RevolveProfilePoint {
	radius: number;
	height: number;
	color: RgbColor;
	material: PbrParams;
}

function evaluateDroneHullPoint(axial: number, angle: number, radialOffset: number): [number, number, number] {
	const alphaFront = 0.48;
	const alphaRear = 2.86;
	const alpha = alphaFront + axial * (alphaRear - alphaFront);
	const cosAlpha = Math.cos(alpha);
	const sinAlpha = Math.sin(alpha);

	const positionZ = -0.375 * cosAlpha;
	const eggBias = 1.0 + 0.16 * cosAlpha - 0.045 * Math.cos(2 * alpha);
	const baseRadius = 0.236 * sinAlpha * eggBias;

	const endFade = Math.sin(clamp01(axial) * PI);
	const cosAngle = Math.cos(angle);
	const sinAngle = Math.sin(angle);
	const dorsalArch = sinAngle > 0 ? 0.011 * sinAngle * endFade : 0.004 * sinAngle * endFade;
	const radiusX = baseRadius * (1.0 + 0.02 * endFade) + radialOffset;
	const radiusY = baseRadius * (1.0 - 0.01 * endFade) + dorsalArch + radialOffset;

	return [radiusX * cosAngle, radiusY * sinAngle + 0.006 * endFade, positionZ];
}

function evaluateDroneSurfaceFrame(axial: number, angle: number, radialOffset: number): {
	position: [number, number, number];
	normal: [number, number, number];
	tangentAngle: [number, number, number];
	tangentAxial: [number, number, number];
} {
	const axialEpsilon = 0.002;
	const angleEpsilon = 0.005;
	const axialLow = Math.max(0, axial - axialEpsilon);
	const axialHigh = Math.min(1, axial + axialEpsilon);

	const position = evaluateDroneHullPoint(axial, angle, radialOffset);
	const pAxialLow = evaluateDroneHullPoint(axialLow, angle, radialOffset);
	const pAxialHigh = evaluateDroneHullPoint(axialHigh, angle, radialOffset);
	const pAngleLow = evaluateDroneHullPoint(axial, angle - angleEpsilon, radialOffset);
	const pAngleHigh = evaluateDroneHullPoint(axial, angle + angleEpsilon, radialOffset);

	const tangentAxial = normalize3([
		pAxialHigh[0] - pAxialLow[0],
		pAxialHigh[1] - pAxialLow[1],
		pAxialHigh[2] - pAxialLow[2]
	]);
	let tangentAngle = normalize3([
		pAngleHigh[0] - pAngleLow[0],
		pAngleHigh[1] - pAngleLow[1],
		pAngleHigh[2] - pAngleLow[2]
	]);
	const normal = normalize3(cross3(tangentAngle, tangentAxial));
	tangentAngle = normalize3(cross3(tangentAxial, normal));

	return { position, normal, tangentAngle, tangentAxial };
}

function pushOrientedRevolution(
	mesh: ProceduralMeshBuilder,
	origin: readonly [number, number, number],
	axis: readonly [number, number, number],
	profile: readonly RevolveProfilePoint[],
	sides: number
): void {
	if (profile.length < 2 || sides < 3) return;
	const { right, up } = buildOrthonormalBasis(axis);
	const angleStep = TWO_PI / sides;

	for (let seg = 0; seg < profile.length - 1; seg++) {
		const p0 = profile[seg];
		const p1 = profile[seg + 1];
		const dr = p1.radius - p0.radius;
		const dh = p1.height - p0.height;
		const segLen = Math.hypot(dr, dh);
		if (segLen <= 1e-6) continue;

		const normalRadial = dh / segLen;
		const normalAxis = -dr / segLen;
		const ringBase = mesh.vertexCount;

		for (let slice = 0; slice < sides; slice++) {
			const angle = slice * angleStep;
			const cos = Math.cos(angle);
			const sin = Math.sin(angle);
			const radial: [number, number, number] = [
				right[0] * cos + up[0] * sin,
				right[1] * cos + up[1] * sin,
				right[2] * cos + up[2] * sin
			];
			const normal = normalize3([
				radial[0] * normalRadial + axis[0] * normalAxis,
				radial[1] * normalRadial + axis[1] * normalAxis,
				radial[2] * normalRadial + axis[2] * normalAxis
			]);
			const pos0: [number, number, number] = [
				origin[0] + axis[0] * p0.height + radial[0] * p0.radius,
				origin[1] + axis[1] * p0.height + radial[1] * p0.radius,
				origin[2] + axis[2] * p0.height + radial[2] * p0.radius
			];
			const pos1: [number, number, number] = [
				origin[0] + axis[0] * p1.height + radial[0] * p1.radius,
				origin[1] + axis[1] * p1.height + radial[1] * p1.radius,
				origin[2] + axis[2] * p1.height + radial[2] * p1.radius
			];
			mesh.pushVertex(pos0, normal, ZERO_UV, p0.color, p0.material);
			mesh.pushVertex(pos1, normal, ZERO_UV, p1.color, p1.material);
		}

		for (let slice = 0; slice < sides; slice++) {
			const nextSlice = (slice + 1) % sides;
			const base0 = ringBase + slice * 2;
			const next0 = base0 + 1;
			const base1 = ringBase + nextSlice * 2;
			const next1 = base1 + 1;
			mesh.pushTriangle(base0, base1, next0);
			mesh.pushTriangle(base1, next1, next0);
		}
	}
}

function pushOrientedDisk(
	mesh: ProceduralMeshBuilder,
	origin: readonly [number, number, number],
	axis: readonly [number, number, number],
	height: number,
	radius: number,
	sides: number,
	color: RgbColor,
	material: PbrParams
): void {
	if (radius <= 1e-5 || sides < 3) return;
	const { right, up } = buildOrthonormalBasis(axis);
	const angleStep = TWO_PI / sides;
	const centerIndex = mesh.vertexCount;
	const center: [number, number, number] = [
		origin[0] + axis[0] * height,
		origin[1] + axis[1] * height,
		origin[2] + axis[2] * height
	];
	mesh.pushVertex(center, axis, ZERO_UV, color, material);
	for (let slice = 0; slice < sides; slice++) {
		const angle = slice * angleStep;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		mesh.pushVertex(
			[
				center[0] + (right[0] * cos + up[0] * sin) * radius,
				center[1] + (right[1] * cos + up[1] * sin) * radius,
				center[2] + (right[2] * cos + up[2] * sin) * radius
			],
			axis,
			ZERO_UV,
			color,
			material
		);
	}
	for (let slice = 0; slice < sides; slice++) {
		const rim0 = centerIndex + 1 + slice;
		const rim1 = centerIndex + 1 + ((slice + 1) % sides);
		mesh.pushTriangle(centerIndex, rim0, rim1);
	}
}

function pushOrientedBox(
	mesh: ProceduralMeshBuilder,
	center: readonly [number, number, number],
	right: readonly [number, number, number],
	up: readonly [number, number, number],
	forward: readonly [number, number, number],
	halfX: number,
	halfY: number,
	halfZ: number,
	color: RgbColor,
	material: PbrParams
): void {
	const localForward = normalize3(cross3(right, up));
	const handedness = localForward[0] * forward[0] + localForward[1] * forward[1] + localForward[2] * forward[2];
	const localRight: [number, number, number] = [right[0], right[1], right[2]];
	if (handedness < 0) {
		localRight[0] = -localRight[0];
		localRight[1] = -localRight[1];
		localRight[2] = -localRight[2];
		localForward[0] = -localForward[0];
		localForward[1] = -localForward[1];
		localForward[2] = -localForward[2];
	}

	const corners: [number, number, number][] = [];
	for (let i = 0; i < 8; i++) {
		const sx = i & 1 ? halfX : -halfX;
		const sy = i & 2 ? halfY : -halfY;
		const sz = i & 4 ? halfZ : -halfZ;
		corners.push([
			center[0] + localRight[0] * sx + up[0] * sy + localForward[0] * sz,
			center[1] + localRight[1] * sx + up[1] * sy + localForward[1] * sz,
			center[2] + localRight[2] * sx + up[2] * sy + localForward[2] * sz
		]);
	}

	const negRight: [number, number, number] = [-localRight[0], -localRight[1], -localRight[2]];
	const negUp: [number, number, number] = [-up[0], -up[1], -up[2]];
	const negForward: [number, number, number] = [-localForward[0], -localForward[1], -localForward[2]];

	pushWeaponQuad(mesh, corners[0], corners[1], corners[3], corners[2], negForward, color, material);
	pushWeaponQuad(mesh, corners[4], corners[6], corners[7], corners[5], localForward, color, material);
	pushWeaponQuad(mesh, corners[0], corners[2], corners[6], corners[4], negRight, color, material);
	pushWeaponQuad(mesh, corners[1], corners[5], corners[7], corners[3], localRight, color, material);
	pushWeaponQuad(mesh, corners[0], corners[4], corners[5], corners[1], negUp, color, material);
	pushWeaponQuad(mesh, corners[2], corners[3], corners[7], corners[6], up, color, material);
}

function pushDroneInnerHull(mesh: ProceduralMeshBuilder, palette: DronePalette): void {
	const ribCount = 16;
	const axialRings = ribCount * 4;
	const slices = 32;
	const angleStep = TWO_PI / slices;
	const base = mesh.vertexCount;

	for (let ring = 0; ring <= axialRings; ring++) {
		const axial = ring / axialRings;
		const ribWave = Math.cos(axial * ribCount * TWO_PI);
		const ribWeight = 0.5 + 0.5 * ribWave;
		const ribAmp = 0.007 + 0.008 * smoothStep(0.42, 0.62, axial);
		const radialOffset = -0.015 + ribAmp * ribWave;

		const axialPrev = Math.max(0, ring - 1) / axialRings;
		const axialNext = Math.min(axialRings, ring + 1) / axialRings;
		const prevAmp = 0.007 + 0.008 * smoothStep(0.42, 0.62, axialPrev);
		const nextAmp = 0.007 + 0.008 * smoothStep(0.42, 0.62, axialNext);
		const prevOffset = -0.015 + prevAmp * Math.cos(axialPrev * ribCount * TWO_PI);
		const nextOffset = -0.015 + nextAmp * Math.cos(axialNext * ribCount * TWO_PI);

		const color = lerpRgb(palette.innerTroughColor, palette.innerCrestColor, ribWeight);
		const material = pbr(0.32 + 0.52 * ribWeight, 0.78 - 0.48 * ribWeight, 0.18 + 0.42 * ribWeight);

		for (let slice = 0; slice < slices; slice++) {
			const angle = slice * angleStep;
			const pos = evaluateDroneHullPoint(axial, angle, radialOffset);
			const prevPos = evaluateDroneHullPoint(axialPrev, angle, prevOffset);
			const nextPos = evaluateDroneHullPoint(axialNext, angle, nextOffset);
			const angLow = evaluateDroneHullPoint(axial, angle - 0.01, radialOffset);
			const angHigh = evaluateDroneHullPoint(axial, angle + 0.01, radialOffset);

			const tAxial: [number, number, number] = [nextPos[0] - prevPos[0], nextPos[1] - prevPos[1], nextPos[2] - prevPos[2]];
			const tAngle: [number, number, number] = [angHigh[0] - angLow[0], angHigh[1] - angLow[1], angHigh[2] - angLow[2]];
			const normal = normalize3(cross3(tAngle, tAxial));
			mesh.pushVertex(pos, normal, ZERO_UV, color, material);
		}
	}

	for (let ring = 0; ring < axialRings; ring++) {
		const row0 = base + ring * slices;
		const row1 = row0 + slices;
		for (let slice = 0; slice < slices; slice++) {
			const nextSlice = (slice + 1) % slices;
			const v00 = row0 + slice;
			const v01 = row0 + nextSlice;
			const v10 = row1 + slice;
			const v11 = row1 + nextSlice;
			mesh.pushTriangle(v00, v01, v10);
			mesh.pushTriangle(v01, v11, v10);
		}
	}

	pushOrientedDisk(mesh, [0, 0, -0.320], [0, 0, -1], 0, 0.122, 20, palette.boreDarkColor, palette.boreDarkPbr);
	pushOrientedDisk(mesh, [0, 0, 0.358], [0, 0, 1], 0, 0.064, 16, palette.boreDarkColor, palette.boreDarkPbr);
}

function pushDroneArmorPlate(
	mesh: ProceduralMeshBuilder,
	palette: DronePalette,
	axialStart: number,
	axialEnd: number,
	angleCenter: number,
	angleHalfWidth: number,
	frontTaper: number,
	rearTaper: number,
	angleSkew: number,
	plateHeight: number,
	crownHeight: number,
	axialSteps: number,
	angleSteps: number
): void {
	const skirtDepth = -0.022;
	const rowStride = angleSteps + 1;
	const outerBase = mesh.vertexCount;

	for (let ai = 0; ai <= axialSteps; ai++) {
		const axialFrac = ai / axialSteps;
		const axial = axialStart + (axialEnd - axialStart) * axialFrac;
		const arch = clamp01(Math.sin(axialFrac * PI));
		const taperEnd = frontTaper + (rearTaper - frontTaper) * axialFrac;
		const widthScale = taperEnd + (1 - taperEnd) * Math.pow(arch, 0.65);
		const curCenter = angleCenter + angleSkew * (axialFrac - 0.5);

		for (let gi = 0; gi <= angleSteps; gi++) {
			const angleFrac = -1 + 2 * (gi / angleSteps);
			const angle = curCenter + angleFrac * angleHalfWidth * widthScale;

			const domeAxial = Math.sin(axialFrac * PI);
			const domeAngle = Math.cos(angleFrac * PI * 0.5);
			const dome = Math.pow(clamp01(domeAxial * domeAngle), 0.36);
			const radialOffset = plateHeight + crownHeight * dome;

			const frame = evaluateDroneSurfaceFrame(axial, angle, radialOffset);
			const edgeDistance = 1 - dome;
			const bevelTilt = edgeDistance * 0.28;
			const axialEdge = (axialFrac - 0.5) * 2;
			const normal = normalize3([
				frame.normal[0] + (frame.tangentAngle[0] * angleFrac + frame.tangentAxial[0] * axialEdge) * bevelTilt,
				frame.normal[1] + (frame.tangentAngle[1] * angleFrac + frame.tangentAxial[1] * axialEdge) * bevelTilt,
				frame.normal[2] + (frame.tangentAngle[2] * angleFrac + frame.tangentAxial[2] * axialEdge) * bevelTilt
			]);

			const edgeHighlight = smoothStep(0.35, 0.92, edgeDistance);
			const color = lerpRgb(palette.carapacePlateColor, palette.carapaceEdgeColor, edgeHighlight * 0.60);
			const material = pbr(0.94 + 0.02 * edgeHighlight, 0.20 - 0.06 * edgeHighlight, 0.96);
			mesh.pushVertex(frame.position, normal, ZERO_UV, color, material);
		}
	}

	for (let ai = 0; ai < axialSteps; ai++) {
		const row0 = outerBase + ai * rowStride;
		const row1 = row0 + rowStride;
		for (let gi = 0; gi < angleSteps; gi++) {
			const v00 = row0 + gi;
			const v01 = v00 + 1;
			const v10 = row1 + gi;
			const v11 = v10 + 1;
			mesh.pushTriangle(v00, v01, v10);
			mesh.pushTriangle(v01, v11, v10);
		}
	}

	//Front skirt
	const frontSkirtBase = mesh.vertexCount;
	for (let gi = 0; gi <= angleSteps; gi++) {
		const angleFrac = -1 + 2 * (gi / angleSteps);
		const angle = (angleCenter - 0.5 * angleSkew) + angleFrac * angleHalfWidth * frontTaper;
		const frame = evaluateDroneSurfaceFrame(axialStart, angle, plateHeight);
		const bottom = evaluateDroneHullPoint(axialStart, angle, skirtDepth);
		const skirtNormal = normalize3([
			frame.normal[0] * 0.35 - frame.tangentAxial[0] * 0.94,
			frame.normal[1] * 0.35 - frame.tangentAxial[1] * 0.94,
			frame.normal[2] * 0.35 - frame.tangentAxial[2] * 0.94
		]);
		mesh.pushVertex(frame.position, skirtNormal, ZERO_UV, palette.carapaceEdgeColor, palette.carapaceEdgePbr);
		mesh.pushVertex(bottom, skirtNormal, ZERO_UV, palette.ribGrooveColor, palette.ribGroovePbr);
	}
	for (let gi = 0; gi < angleSteps; gi++) {
		const top0 = frontSkirtBase + gi * 2;
		const bot0 = top0 + 1;
		const top1 = top0 + 2;
		const bot1 = top1 + 1;
		mesh.pushTriangle(top0, bot0, top1);
		mesh.pushTriangle(bot0, bot1, top1);
	}

	//Rear skirt
	const rearSkirtBase = mesh.vertexCount;
	for (let gi = 0; gi <= angleSteps; gi++) {
		const angleFrac = -1 + 2 * (gi / angleSteps);
		const angle = (angleCenter + 0.5 * angleSkew) + angleFrac * angleHalfWidth * rearTaper;
		const frame = evaluateDroneSurfaceFrame(axialEnd, angle, plateHeight);
		const bottom = evaluateDroneHullPoint(axialEnd, angle, skirtDepth);
		const skirtNormal = normalize3([
			frame.normal[0] * 0.35 + frame.tangentAxial[0] * 0.94,
			frame.normal[1] * 0.35 + frame.tangentAxial[1] * 0.94,
			frame.normal[2] * 0.35 + frame.tangentAxial[2] * 0.94
		]);
		mesh.pushVertex(frame.position, skirtNormal, ZERO_UV, palette.carapaceEdgeColor, palette.carapaceEdgePbr);
		mesh.pushVertex(bottom, skirtNormal, ZERO_UV, palette.ribGrooveColor, palette.ribGroovePbr);
	}
	for (let gi = 0; gi < angleSteps; gi++) {
		const top0 = rearSkirtBase + gi * 2;
		const bot0 = top0 + 1;
		const top1 = top0 + 2;
		const bot1 = top1 + 1;
		mesh.pushTriangle(top0, top1, bot0);
		mesh.pushTriangle(top1, bot1, bot0);
	}

	//Left & right skirts
	for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
		const sideSign = sideIndex === 0 ? -1 : 1;
		const sideSkirtBase = mesh.vertexCount;
		for (let ai = 0; ai <= axialSteps; ai++) {
			const axialFrac = ai / axialSteps;
			const axial = axialStart + (axialEnd - axialStart) * axialFrac;
			const arch = clamp01(Math.sin(axialFrac * PI));
			const taperEnd = frontTaper + (rearTaper - frontTaper) * axialFrac;
			const widthScale = taperEnd + (1 - taperEnd) * Math.pow(arch, 0.65);
			const curCenter = angleCenter + angleSkew * (axialFrac - 0.5);
			const angle = curCenter + sideSign * angleHalfWidth * widthScale;

			const frame = evaluateDroneSurfaceFrame(axial, angle, plateHeight);
			const bottom = evaluateDroneHullPoint(axial, angle, skirtDepth);
			const skirtNormal = normalize3([
				frame.normal[0] * 0.35 + frame.tangentAngle[0] * sideSign * 0.94,
				frame.normal[1] * 0.35 + frame.tangentAngle[1] * sideSign * 0.94,
				frame.normal[2] * 0.35 + frame.tangentAngle[2] * sideSign * 0.94
			]);
			mesh.pushVertex(frame.position, skirtNormal, ZERO_UV, palette.carapaceEdgeColor, palette.carapaceEdgePbr);
			mesh.pushVertex(bottom, skirtNormal, ZERO_UV, palette.ribGrooveColor, palette.ribGroovePbr);
		}
		for (let ai = 0; ai < axialSteps; ai++) {
			const top0 = sideSkirtBase + ai * 2;
			const bot0 = top0 + 1;
			const top1 = top0 + 2;
			const bot1 = top1 + 1;
			if (sideIndex === 0) {
				mesh.pushTriangle(top0, top1, bot0);
				mesh.pushTriangle(top1, bot1, bot0);
			} else {
				mesh.pushTriangle(top0, bot0, top1);
				mesh.pushTriangle(bot0, bot1, top1);
			}
		}
	}
}

function pushDroneCorrugatedConduit(
	mesh: ProceduralMeshBuilder,
	palette: DronePalette,
	axialStart: number,
	axialEnd: number,
	angleStart: number,
	angleEnd: number,
	radialBase: number,
	tubeRadius: number,
	lateralScale: number,
	radialScale: number,
	segmentCount: number,
	sides: number
): void {
	if (segmentCount < 1 || sides < 4) return;
	const sideStep = TWO_PI / sides;
	const ringCount = segmentCount * 3 + 1;
	const base = mesh.vertexCount;

	for (let ring = 0; ring < ringCount; ring++) {
		const segIdx = Math.floor(ring / 3);
		const subRing = ring % 3;
		let subOffset = 0;
		let radiusScale = 0.84;
		let slopeTilt = 0;
		let isCrest = false;
		if (subRing === 1) {
			subOffset = 0.24;
			radiusScale = 1.09;
			slopeTilt = 0.26;
			isCrest = true;
		} else if (subRing === 2) {
			subOffset = 0.74;
			radiusScale = 1.09;
			slopeTilt = -0.26;
			isCrest = true;
		}
		const fraction = Math.min(1, (segIdx + subOffset) / segmentCount);
		const endTaper = 0.80 + 0.20 * clamp01(Math.sin(fraction * PI));
		const axial = axialStart + (axialEnd - axialStart) * fraction;
		const angle = angleStart + (angleEnd - angleStart) * fraction;
		const axialPrev = axialStart + (axialEnd - axialStart) * clamp01(fraction - 0.01);
		const anglePrev = angleStart + (angleEnd - angleStart) * clamp01(fraction - 0.01);
		const axialNext = axialStart + (axialEnd - axialStart) * clamp01(fraction + 0.01);
		const angleNext = angleStart + (angleEnd - angleStart) * clamp01(fraction + 0.01);

		const frame = evaluateDroneSurfaceFrame(axial, angle, radialBase);
		const prevPos = evaluateDroneHullPoint(axialPrev, anglePrev, radialBase);
		const nextPos = evaluateDroneHullPoint(axialNext, angleNext, radialBase);

		const pathTangent = normalize3([nextPos[0] - prevPos[0], nextPos[1] - prevPos[1], nextPos[2] - prevPos[2]]);
		const binormal = normalize3(cross3(pathTangent, frame.normal));
		const frameUp = normalize3(cross3(binormal, pathTangent));

		const localRadius = tubeRadius * radiusScale * endTaper;
		const color = isCrest ? palette.ribCrestColor : palette.ribGrooveColor;
		const material = isCrest ? palette.ribCrestPbr : palette.ribGroovePbr;

		for (let s = 0; s < sides; s++) {
			const sideAngle = s * sideStep;
			const cos = Math.cos(sideAngle);
			const sin = Math.sin(sideAngle);
			const offsetLateral = localRadius * lateralScale * cos;
			const offsetRadial = localRadius * radialScale * sin;
			const pos: [number, number, number] = [
				frame.position[0] + binormal[0] * offsetLateral + frameUp[0] * offsetRadial,
				frame.position[1] + binormal[1] * offsetLateral + frameUp[1] * offsetRadial,
				frame.position[2] + binormal[2] * offsetLateral + frameUp[2] * offsetRadial
			];
			const normal = normalize3([
				(binormal[0] * cos) / lateralScale + (frameUp[0] * sin) / radialScale - pathTangent[0] * slopeTilt,
				(binormal[1] * cos) / lateralScale + (frameUp[1] * sin) / radialScale - pathTangent[1] * slopeTilt,
				(binormal[2] * cos) / lateralScale + (frameUp[2] * sin) / radialScale - pathTangent[2] * slopeTilt
			]);
			mesh.pushVertex(pos, normal, ZERO_UV, color, material);
		}
	}

	for (let ring = 0; ring < ringCount - 1; ring++) {
		const row0 = base + ring * sides;
		const row1 = row0 + sides;
		for (let s = 0; s < sides; s++) {
			const nextS = (s + 1) % sides;
			const v00 = row0 + s;
			const v01 = row0 + nextS;
			const v10 = row1 + s;
			const v11 = row1 + nextS;
			mesh.pushTriangle(v00, v10, v01);
			mesh.pushTriangle(v10, v11, v01);
		}
	}
}

function pushDroneSkeletalRib(
	mesh: ProceduralMeshBuilder,
	palette: DronePalette,
	axial0: number,
	angle0: number,
	axial1: number,
	angle1: number,
	axial2: number,
	angle2: number,
	halfWidth: number,
	heightPeak: number,
	radialBase: number,
	steps: number
): void {
	if (steps < 2) return;
	const profileLateral = [-1.00, -0.82, -0.34, 0.34, 0.82, 1.00];
	const profileHeight = [-0.55, 0.42, 1.00, 1.00, 0.42, -0.55];
	const profileNormLat = [-0.96, -0.82, -0.32, 0.32, 0.82, 0.96];
	const profileNormUp = [0.28, 0.57, 0.95, 0.95, 0.57, 0.28];
	const profileCount = 6;
	const base = mesh.vertexCount;

	const evalQuad = (t: number): [number, number] => {
		const inv = 1 - t;
		return [
			inv * inv * axial0 + 2 * inv * t * axial1 + t * t * axial2,
			inv * inv * angle0 + 2 * inv * t * angle1 + t * t * angle2
		];
	};

	for (let step = 0; step <= steps; step++) {
		const frac = step / steps;
		const [axial, angle] = evalQuad(frac);
		const [axialPrev, anglePrev] = evalQuad(clamp01(frac - 0.02));
		const [axialNext, angleNext] = evalQuad(clamp01(frac + 0.02));

		const frame = evaluateDroneSurfaceFrame(axial, angle, radialBase);
		const prevPos = evaluateDroneHullPoint(axialPrev, anglePrev, radialBase);
		const nextPos = evaluateDroneHullPoint(axialNext, angleNext, radialBase);

		const pathTangent = normalize3([nextPos[0] - prevPos[0], nextPos[1] - prevPos[1], nextPos[2] - prevPos[2]]);
		const binormal = normalize3(cross3(pathTangent, frame.normal));
		const frameUp = normalize3(cross3(binormal, pathTangent));

		const archScale = 0.72 + 0.34 * clamp01(Math.sin(frac * PI));
		const localWidth = halfWidth * archScale;
		const localHeight = heightPeak * archScale;

		for (let p = 0; p < profileCount; p++) {
			const lateral = profileLateral[p] * localWidth;
			const height = profileHeight[p] * localHeight;
			const pos: [number, number, number] = [
				frame.position[0] + binormal[0] * lateral + frameUp[0] * height,
				frame.position[1] + binormal[1] * lateral + frameUp[1] * height,
				frame.position[2] + binormal[2] * lateral + frameUp[2] * height
			];
			const normal = normalize3([
				binormal[0] * profileNormLat[p] + frameUp[0] * profileNormUp[p],
				binormal[1] * profileNormLat[p] + frameUp[1] * profileNormUp[p],
				binormal[2] * profileNormLat[p] + frameUp[2] * profileNormUp[p]
			]);
			let color = palette.carapacePlateColor;
			let material = palette.carapacePlatePbr;
			if (p === 0 || p === 5) {
				color = palette.ribGrooveColor;
				material = palette.ribGroovePbr;
			} else if (p === 2 || p === 3) {
				color = palette.carapaceEdgeColor;
				material = palette.carapaceEdgePbr;
			}
			mesh.pushVertex(pos, normal, ZERO_UV, color, material);
		}
	}

	for (let step = 0; step < steps; step++) {
		const row0 = base + step * profileCount;
		const row1 = row0 + profileCount;
		for (let p = 0; p < profileCount - 1; p++) {
			const v00 = row0 + p;
			const v01 = v00 + 1;
			const v10 = row1 + p;
			const v11 = v10 + 1;
			mesh.pushTriangle(v00, v01, v10);
			mesh.pushTriangle(v01, v11, v10);
		}
	}
}

function pushDroneFlankVents(
	mesh: ProceduralMeshBuilder,
	palette: DronePalette,
	angleCenter: number,
	tiltSign: number,
	glowStrength: number
): void {
	const axialStart = 0.24;
	const axialEnd = 0.45;
	const ventHeight = 0.0140;
	const barHeight = 0.0176;
	const slotCount = 4;
	const slotHalfSpan = 0.025;
	const slotGlowPbr = pbr(0.18, 0.30, 0.65, glowStrength);

	for (let i = 0; i < slotCount; i++) {
		const slotAxial = axialStart + (i + 0.5) * ((axialEnd - axialStart) / slotCount);
		const frame = evaluateDroneSurfaceFrame(slotAxial, angleCenter, ventHeight);
		const slotUp = normalize3([
			frame.tangentAngle[0] * 0.96 + frame.tangentAxial[0] * (0.28 * tiltSign),
			frame.tangentAngle[1] * 0.96 + frame.tangentAxial[1] * (0.28 * tiltSign),
			frame.tangentAngle[2] * 0.96 + frame.tangentAxial[2] * (0.28 * tiltSign)
		]);
		const slotAlong = normalize3(cross3(slotUp, frame.normal));

		pushOrientedBox(mesh, frame.position, slotAlong, slotUp, frame.normal, 0.0110, slotHalfSpan, 0.0020, palette.boreDarkColor, palette.boreDarkPbr);
		const glowCenter: [number, number, number] = [
			frame.position[0] + frame.normal[0] * 0.0014,
			frame.position[1] + frame.normal[1] * 0.0014,
			frame.position[2] + frame.normal[2] * 0.0014
		];
		pushOrientedBox(mesh, glowCenter, slotAlong, slotUp, frame.normal, 0.0028, slotHalfSpan * 0.68, 0.0010, palette.ventGlowColor, slotGlowPbr);
	}

	for (let i = 0; i <= slotCount; i++) {
		const barAxial = axialStart + i * ((axialEnd - axialStart) / slotCount);
		const frame = evaluateDroneSurfaceFrame(barAxial, angleCenter, barHeight);
		const barUp = normalize3([
			frame.tangentAngle[0] * 0.96 + frame.tangentAxial[0] * (0.28 * tiltSign),
			frame.tangentAngle[1] * 0.96 + frame.tangentAxial[1] * (0.28 * tiltSign),
			frame.tangentAngle[2] * 0.96 + frame.tangentAxial[2] * (0.28 * tiltSign)
		]);
		const barAlong = normalize3(cross3(barUp, frame.normal));
		pushOrientedBox(mesh, frame.position, barAlong, barUp, frame.normal, 0.0036, slotHalfSpan + 0.004, 0.0034, palette.carapacePlateColor, palette.carapacePlatePbr);
	}

	for (let i = 0; i < slotCount; i++) {
		const slotAxial = axialStart + (i + 0.5) * ((axialEnd - axialStart) / slotCount);
		const frame = evaluateDroneSurfaceFrame(slotAxial, angleCenter, barHeight - 0.0008);
		const slotAlong = normalize3(cross3(frame.tangentAngle, frame.normal));
		for (let r = 0; r < 2; r++) {
			const railSign = r === 0 ? -1 : 1;
			const railCenter: [number, number, number] = [
				frame.position[0] + frame.tangentAngle[0] * (railSign * (slotHalfSpan + 0.002)),
				frame.position[1] + frame.tangentAngle[1] * (railSign * (slotHalfSpan + 0.002)),
				frame.position[2] + frame.tangentAngle[2] * (railSign * (slotHalfSpan + 0.002))
			];
			pushOrientedBox(mesh, railCenter, slotAlong, frame.tangentAngle, frame.normal, 0.0155, 0.0036, 0.0030, palette.carapaceEdgeColor, palette.carapaceEdgePbr);
		}
	}
}

function pushDroneEyeAssembly(mesh: ProceduralMeshBuilder, palette: DronePalette): void {
	const eyeSides = 32;
	const eyeOrigin: [number, number, number] = [0, 0, -0.278];
	const eyeAxis: [number, number, number] = [0, 0, -1];

	const eyeProfile: RevolveProfilePoint[] = [
		{ radius: 0.175, height: 0.000, color: palette.carapacePlateColor, material: palette.carapacePlatePbr },
		{ radius: 0.160, height: 0.028, color: palette.carapacePlateColor, material: palette.carapacePlatePbr },
		{ radius: 0.141, height: 0.054, color: palette.carapacePlateColor, material: palette.carapacePlatePbr },
		{ radius: 0.122, height: 0.074, color: palette.carapaceEdgeColor, material: palette.carapaceEdgePbr },
		{ radius: 0.108, height: 0.088, color: palette.carapaceEdgeColor, material: palette.carapaceEdgePbr },
		{ radius: 0.097, height: 0.088, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: 0.092, height: 0.068, color: palette.ribGrooveColor, material: palette.ribGroovePbr },
		{ radius: 0.084, height: 0.068, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: 0.080, height: 0.054, color: palette.boreDarkColor, material: palette.boreDarkPbr },
		{ radius: 0.077, height: 0.044, color: palette.eyeHaloColor, material: palette.eyeHaloPbr },
		{ radius: 0.063, height: 0.048, color: palette.eyeHaloColor, material: palette.eyeHaloPbr },
		{ radius: 0.061, height: 0.053, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: 0.055, height: 0.053, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: 0.053, height: 0.047, color: palette.ribGrooveColor, material: palette.ribGroovePbr },
		{ radius: 0.052, height: 0.048, color: palette.eyeIrisColor, material: palette.eyeIrisPbr },
		{ radius: 0.038, height: 0.053, color: palette.eyeIrisColor, material: palette.eyeIrisPbr },
		{ radius: 0.036, height: 0.056, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: 0.031, height: 0.056, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: 0.030, height: 0.053, color: palette.eyeIrisColor, material: palette.eyeIrisPbr },
		{ radius: 0.017, height: 0.056, color: palette.eyeIrisColor, material: palette.eyeIrisPbr }
	];
	pushOrientedRevolution(mesh, eyeOrigin, eyeAxis, eyeProfile, eyeSides);
	pushProceduralSphere(mesh, 0, 0, -0.326, 0.020, 16, 10, palette.eyeCoreColor, palette.eyeCorePbr);

	const bladeCount = 16;
	for (let i = 0; i < bladeCount; i++) {
		const angle = (TWO_PI * i) / bladeCount;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		pushOrientedBox(
			mesh,
			[cos * 0.078, sin * 0.078, -0.340],
			[cos, sin, 0],
			[-sin, cos, 0],
			[0, 0, 1],
			0.014,
			0.0024,
			0.0065,
			palette.socketRimColor,
			palette.socketRimPbr
		);
	}

	const deg = PI / 180;
	const lugAngles = [0, 39 * deg, 90 * deg, 141 * deg, 180 * deg, -141 * deg, -90 * deg, -39 * deg];
	for (let i = 0; i < lugAngles.length; i++) {
		const frame = evaluateDroneSurfaceFrame(0.03, lugAngles[i], 0.006);
		const isCardinal = i % 2 === 0;
		pushOrientedBox(
			mesh,
			frame.position,
			frame.tangentAngle,
			frame.tangentAxial,
			frame.normal,
			isCardinal ? 0.018 : 0.011,
			isCardinal ? 0.032 : 0.022,
			isCardinal ? 0.009 : 0.006,
			isCardinal ? palette.carapaceEdgeColor : palette.carapacePlateColor,
			isCardinal ? palette.carapaceEdgePbr : palette.carapacePlatePbr
		);
	}
}

function pushDroneTendrilSocket(
	mesh: ProceduralMeshBuilder,
	palette: DronePalette,
	origin: readonly [number, number, number],
	axis: readonly [number, number, number],
	outerRadius: number,
	innerRadius: number,
	length: number,
	sides: number
): void {
	const unitAxis = normalize3([axis[0], axis[1], axis[2]]);
	const flangeRadius = outerRadius * 1.32;
	const collarRadius = outerRadius * 1.10;
	const socketProfile: RevolveProfilePoint[] = [
		{ radius: flangeRadius, height: -0.024, color: palette.ribGrooveColor, material: palette.ribGroovePbr },
		{ radius: flangeRadius * 0.94, height: 0.004, color: palette.carapacePlateColor, material: palette.carapacePlatePbr },
		{ radius: outerRadius * 0.95, height: 0.012, color: palette.ribGrooveColor, material: palette.ribGroovePbr },
		{ radius: collarRadius, height: 0.018, color: palette.carapaceEdgeColor, material: palette.carapaceEdgePbr },
		{ radius: collarRadius, height: length * 0.56, color: palette.carapaceEdgeColor, material: palette.carapaceEdgePbr },
		{ radius: outerRadius, height: length * 0.66, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: outerRadius * 0.94, height: length, color: palette.carapaceEdgeColor, material: palette.carapaceEdgePbr },
		{ radius: innerRadius, height: length, color: palette.socketRimColor, material: palette.socketRimPbr },
		{ radius: innerRadius, height: -0.012, color: palette.boreDarkColor, material: palette.boreDarkPbr }
	];
	pushOrientedRevolution(mesh, origin, unitAxis, socketProfile, sides);
	pushOrientedDisk(mesh, origin, unitAxis, -0.012, innerRadius, sides, palette.boreDarkColor, palette.boreDarkPbr);
}

function pushDroneRearSockets(mesh: ProceduralMeshBuilder, palette: DronePalette): void {
	pushDroneTendrilSocket(mesh, palette, [0, 0, 0.340], [0, 0, 1], 0.068, 0.044, 0.046, 20);

	for (let s = 0; s < 2; s++) {
		const angle = s === 0 ? 0 : PI;
		const sideSign = s === 0 ? 1 : -1;
		const pos = evaluateDroneHullPoint(0.73, angle, -0.004);
		pushDroneTendrilSocket(mesh, palette, pos, [sideSign * 0.64, 0, 0.77], 0.062, 0.038, 0.042, 18);
	}

	const diagAngles = [PI * 0.24, -PI * 0.24, PI * 0.76, -PI * 0.76];
	for (const angle of diagAngles) {
		const pos = evaluateDroneHullPoint(0.84, angle, -0.004);
		pushDroneTendrilSocket(mesh, palette, pos, [Math.cos(angle) * 0.44, Math.sin(angle) * 0.44, 0.89], 0.044, 0.027, 0.038, 14);
	}

	for (let p = 0; p < 2; p++) {
		const angle = p === 0 ? PI * 0.5 : -PI * 0.5;
		const poleSign = p === 0 ? 1 : -1;
		const pos = evaluateDroneHullPoint(0.85, angle, -0.002);
		pushDroneTendrilSocket(mesh, palette, pos, [0, poleSign * 0.42, 0.91], 0.046, 0.028, 0.038, 14);
	}
}

export function buildProceduralDroneBody(): THREE.BufferGeometry {
	const mesh = new ProceduralMeshBuilder();
	const palette: DronePalette = {
		carapacePlateColor: rgb(126, 134, 146),
		carapacePlatePbr: pbr(0.94, 0.20, 0.96),
		carapaceEdgeColor: rgb(182, 192, 206),
		carapaceEdgePbr: pbr(0.96, 0.14, 1.00),
		ribCrestColor: rgb(148, 156, 170),
		ribCrestPbr: pbr(0.94, 0.18, 0.92),
		ribGrooveColor: rgb(34, 38, 46),
		ribGroovePbr: pbr(0.55, 0.64, 0.24),
		innerCrestColor: rgb(78, 84, 96),
		innerCrestPbr: pbr(0.84, 0.30, 0.58),
		innerTroughColor: rgb(20, 22, 28),
		innerTroughPbr: pbr(0.32, 0.78, 0.18),
		socketRimColor: rgb(132, 140, 154),
		socketRimPbr: pbr(0.92, 0.24, 0.88),
		boreDarkColor: rgb(16, 18, 22),
		boreDarkPbr: pbr(0.20, 0.88, 0.18),
		eyeCoreColor: rgb(255, 178, 156),
		eyeCorePbr: pbr(0.08, 0.06, 1.00, 4.0),
		eyeIrisColor: rgb(255, 34, 36),
		eyeIrisPbr: pbr(0.10, 0.08, 1.00, 3.4),
		eyeHaloColor: rgb(232, 16, 20),
		eyeHaloPbr: pbr(0.14, 0.14, 1.00, 2.1),
		ventGlowColor: rgb(168, 16, 18)
	};

	pushDroneInnerHull(mesh, palette);

	const deg = PI / 180;
	for (let s = 0; s < 2; s++) {
		const sideBase = s === 0 ? 0 : PI;
		const sideSign = s === 0 ? 1 : -1;

		pushDroneArmorPlate(mesh, palette, 0.06, 0.58, sideBase + sideSign * 65 * deg, 19 * deg, 0.78, 0.64, -4 * deg * sideSign, 0.008, 0.009, 10, 6);
		pushDroneArmorPlate(mesh, palette, 0.06, 0.58, sideBase - sideSign * 65 * deg, 19 * deg, 0.78, 0.64, 4 * deg * sideSign, 0.008, 0.009, 10, 6);

		pushDroneArmorPlate(mesh, palette, 0.10, 0.53, sideBase + sideSign * 23 * deg, 11.5 * deg, 0.72, 0.78, 2 * deg * sideSign, 0.007, 0.007, 8, 5);
		pushDroneArmorPlate(mesh, palette, 0.10, 0.53, sideBase - sideSign * 23 * deg, 11.5 * deg, 0.72, 0.78, -2 * deg * sideSign, 0.007, 0.007, 8, 5);

		pushDroneFlankVents(mesh, palette, sideBase + sideSign * 23 * deg, sideSign, 0.20);
		pushDroneFlankVents(mesh, palette, sideBase - sideSign * 23 * deg, -sideSign, 0.36);

		pushDroneArmorPlate(mesh, palette, 0.70, 0.89, sideBase + sideSign * 56 * deg, 16 * deg, 0.68, 0.72, 0, 0.006, 0.006, 5, 4);
		pushDroneArmorPlate(mesh, palette, 0.70, 0.89, sideBase - sideSign * 56 * deg, 16 * deg, 0.68, 0.72, 0, 0.006, 0.006, 5, 4);
	}

	pushDroneCorrugatedConduit(mesh, palette, 0.03, 0.85, PI * 0.5, PI * 0.5, 0.003, 0.023, 1.50, 0.70, 30, 8);
	pushDroneCorrugatedConduit(mesh, palette, 0.03, 0.85, -PI * 0.5, -PI * 0.5, 0.003, 0.021, 1.42, 0.68, 30, 8);
	pushDroneCorrugatedConduit(mesh, palette, 0.03, 0.72, 0, 0, 0.003, 0.021, 1.24, 0.74, 24, 8);
	pushDroneCorrugatedConduit(mesh, palette, 0.03, 0.72, PI, PI, 0.003, 0.021, 1.24, 0.74, 24, 8);

	for (const seamAngle of [39 * deg, -39 * deg, 141 * deg, -141 * deg]) {
		pushDroneCorrugatedConduit(mesh, palette, 0.06, 0.78, seamAngle, seamAngle, 0.002, 0.0115, 1.15, 0.78, 26, 6);
	}

	for (let s = 0; s < 2; s++) {
		const sideBase = s === 0 ? 0 : PI;
		const sideSign = s === 0 ? 1 : -1;
		for (let v = 0; v < 2; v++) {
			const vSign = v === 0 ? 1 : -1;
			const angleSign = sideSign * vSign;
			pushDroneSkeletalRib(mesh, palette, 0.50, sideBase + angleSign * 78 * deg, 0.61, sideBase + angleSign * 42 * deg, 0.70, sideBase + angleSign * 10 * deg, 0.027, 0.014, 0.006, 12);
			pushDroneSkeletalRib(mesh, palette, 0.72, sideBase + angleSign * 84 * deg, 0.75, sideBase + angleSign * 46 * deg, 0.79, sideBase + angleSign * 10 * deg, 0.024, 0.013, 0.005, 12);
			pushDroneSkeletalRib(mesh, palette, 0.54, sideBase + angleSign * 24 * deg, 0.64, sideBase + angleSign * 38 * deg, 0.74, sideBase + angleSign * 56 * deg, 0.020, 0.012, 0.005, 10);
		}
	}

	pushDroneEyeAssembly(mesh, palette);
	pushDroneRearSockets(mesh, palette);

	return mesh.toBufferGeometry(true);
}

//Procedural Architecture (flipV = true so Vulkan top-left UVs align with Three.js OpenGL flipY = true + NormalGL)
export function buildProceduralAutotileBlock(shape: BlockTileShape): THREE.BufferGeometry {
	const mesh = new ProceduralMeshBuilder(true);
	switch (shape) {
		case BlockTileShape.Isolated: {
			const segments = 24;
			pushTexturedArcWall(mesh, 0, 0, 0.5, -0.5, 0.5, 0, TWO_PI, segments, 0, 3);
			const px: number[] = [];
			const pz: number[] = [];
			for (let i = 0; i < segments; i++) {
				const angle = (TWO_PI * i) / segments;
				px.push(0.5 * Math.cos(angle));
				pz.push(-0.5 * Math.sin(angle));
			}
			pushTexturedCapFan(mesh, 0, 0, px, pz, 0.5, true, true);
			pushTexturedCapFan(mesh, 0, 0, px, pz, -0.5, false, true);
			break;
		}
		case BlockTileShape.EndCap: {
			const arcSegments = 12;
			pushTexturedVerticalWall(mesh, 0.5, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5);
			pushTexturedArcWall(mesh, 0, 0, 0.5, -0.5, 0.5, 0, PI, arcSegments, 0.5, 2.5);
			pushTexturedVerticalWall(mesh, -0.5, 0, -0.5, 0.5, -0.5, 0.5, 0.5, 1);
			pushTexturedVerticalWall(mesh, -0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0, 1);

			const px: number[] = [];
			const pz: number[] = [];
			for (let step = 0; step <= arcSegments; step++) {
				const angle = (PI * step) / arcSegments;
				px.push(0.5 * Math.cos(angle));
				pz.push(-0.5 * Math.sin(angle));
			}
			px.push(-0.5, 0.5);
			pz.push(0.5, 0.5);
			pushTexturedCapFan(mesh, 0, 0, px, pz, 0.5, true, true);
			pushTexturedCapFan(mesh, 0, 0, px, pz, -0.5, false, true);
			break;
		}
		case BlockTileShape.Corner: {
			const arcSegments = 12;
			const angleStart = PI * 0.5;
			const angleEnd = PI;
			pushTexturedArcWall(mesh, 0.5, 0.5, 1, -0.5, 0.5, angleStart, angleEnd, arcSegments, 0, 2);
			pushTexturedVerticalWall(mesh, -0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0, 1);
			pushTexturedVerticalWall(mesh, 0.5, 0.5, 0.5, -0.5, -0.5, 0.5, 0, 1);

			const px: number[] = [];
			const pz: number[] = [];
			for (let step = 0; step <= arcSegments; step++) {
				const angle = angleStart + (angleEnd - angleStart) * (step / arcSegments);
				px.push(0.5 + Math.cos(angle));
				pz.push(0.5 - Math.sin(angle));
			}
			pushTexturedCapFan(mesh, 0.5, 0.5, px, pz, 0.5, true, false);
			pushTexturedCapFan(mesh, 0.5, 0.5, px, pz, -0.5, false, false);
			break;
		}
		case BlockTileShape.Box:
		default:
			pushTexturedBox(mesh, -0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 1);
			break;
	}
	return mesh.toBufferGeometry(false);
}

export function buildProceduralHalfSlab(): THREE.BufferGeometry {
	const mesh = new ProceduralMeshBuilder(true);
	pushTexturedBox(mesh, -0.5, -0.5, -0.5, 0.5, 0.0, 0.5, 1);
	return mesh.toBufferGeometry(false);
}

export function buildProceduralJumpPad(): THREE.BufferGeometry {
	const mesh = new ProceduralMeshBuilder();
	const sides = 24;
	const rimTopY = 0.068;
	const pitFloorY = 0.014;
	const innerRadius = 0.76;

	const housingColor = rgb(52, 58, 66);
	const housingPbr = pbr(0.82, 0.40, 1.0);
	const steelColor = rgb(156, 166, 180);
	const steelPbr = pbr(0.92, 0.24, 1.0);
	const finColor = rgb(112, 120, 132);
	const finPbr = pbr(0.88, 0.30, 1.0);
	const pitColor = rgb(18, 20, 24);
	const pitPbr = pbr(0.20, 0.88, 0.30);

	pushProceduralCylinderY(mesh, 0, 0, 0, 0.044, 1.00, 0.90, sides, housingColor, housingPbr, true, false);
	pushProceduralCylinderY(mesh, 0, 0, 0.044, rimTopY, 0.90, 0.86, sides, steelColor, steelPbr, false, false);
	pushProceduralRingY(mesh, 0, 0, rimTopY, innerRadius, 0.86, sides, steelColor, steelPbr);
	pushProceduralDiskY(mesh, 0, 0, pitFloorY, innerRadius, sides, pitColor, pitPbr, true);

	const angleStep = TWO_PI / sides;
	const wallBase = mesh.vertexCount;
	for (let i = 0; i < sides; i++) {
		const angle = i * angleStep;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		const normal: [number, number, number] = [-cos, 0, -sin];
		mesh.pushVertex([innerRadius * cos, pitFloorY, innerRadius * sin], normal, ZERO_UV, housingColor, housingPbr);
		mesh.pushVertex([innerRadius * cos, rimTopY, innerRadius * sin], normal, ZERO_UV, housingColor, housingPbr);
	}
	for (let i = 0; i < sides; i++) {
		const next = (i + 1) % sides;
		const b0 = wallBase + i * 2;
		const t0 = b0 + 1;
		const b1 = wallBase + next * 2;
		const t1 = b1 + 1;
		mesh.pushTriangle(b0, b1, t0);
		mesh.pushTriangle(b1, t1, t0);
	}

	const finCount = 9;
	const finSpacing = 0.15;
	const finEmbedRadius = 0.79;
	const finCenterY = 0.039;
	const finSlopeY = 0.018;
	const finSlopeZ = 0.024;
	const finThickY = 0.0048;
	const finThickZ = -0.0036;
	const finTopNormal: [number, number, number] = [0, 0.8, -0.6];
	const finBottomNormal: [number, number, number] = [0, -0.8, 0.6];
	const finFrontNormal: [number, number, number] = [0, 0.6, 0.8];
	const finBackNormal: [number, number, number] = [0, -0.6, -0.8];

	for (let i = 0; i < finCount; i++) {
		const offsetZ = (i - 4) * finSpacing;
		const halfSpan = Math.sqrt(Math.max(0.04, finEmbedRadius * finEmbedRadius - offsetZ * offsetZ));

		const rearTopY = finCenterY - finSlopeY + finThickY;
		const rearTopZ = offsetZ - finSlopeZ + finThickZ;
		const frontTopY = finCenterY + finSlopeY + finThickY;
		const frontTopZ = offsetZ + finSlopeZ + finThickZ;
		const frontBotY = finCenterY + finSlopeY - finThickY;
		const frontBotZ = offsetZ + finSlopeZ - finThickZ;
		const rearBotY = finCenterY - finSlopeY - finThickY;
		const rearBotZ = offsetZ - finSlopeZ - finThickZ;

		const rtl: [number, number, number] = [-halfSpan, rearTopY, rearTopZ];
		const rtr: [number, number, number] = [halfSpan, rearTopY, rearTopZ];
		const ftl: [number, number, number] = [-halfSpan, frontTopY, frontTopZ];
		const ftr: [number, number, number] = [halfSpan, frontTopY, frontTopZ];
		const fbl: [number, number, number] = [-halfSpan, frontBotY, frontBotZ];
		const fbr: [number, number, number] = [halfSpan, frontBotY, frontBotZ];
		const rbl: [number, number, number] = [-halfSpan, rearBotY, rearBotZ];
		const rbr: [number, number, number] = [halfSpan, rearBotY, rearBotZ];

		pushWeaponQuad(mesh, rtl, rtr, ftr, ftl, finTopNormal, finColor, finPbr);
		pushWeaponQuad(mesh, ftl, ftr, fbr, fbl, finFrontNormal, finColor, finPbr);
		pushWeaponQuad(mesh, fbl, fbr, rbr, rbl, finBottomNormal, finColor, finPbr);
		pushWeaponQuad(mesh, rbl, rbr, rtr, rtl, finBackNormal, finColor, finPbr);
	}

	pushWeaponBox(mesh, -0.022, 0.018, -0.78, 0.022, 0.064, 0.78, steelColor, steelPbr);
	return mesh.toBufferGeometry(true);
}

export function buildGroundPlane(width: number, depth: number, uvRepeatX: number, uvRepeatZ: number): THREE.BufferGeometry {
	const mesh = new ProceduralMeshBuilder(true);
	const halfW = width * 0.5;
	const halfD = depth * 0.5;
	const normal: [number, number, number] = [0, 1, 0];
	mesh.pushVertex([-halfW, 0, -halfD], normal, [0, 0], WHITE_RGB, DEFAULT_PBR);
	mesh.pushVertex([halfW, 0, -halfD], normal, [uvRepeatX, 0], WHITE_RGB, DEFAULT_PBR);
	mesh.pushVertex([halfW, 0, halfD], normal, [uvRepeatX, uvRepeatZ], WHITE_RGB, DEFAULT_PBR);
	mesh.pushVertex([-halfW, 0, halfD], normal, [0, uvRepeatZ], WHITE_RGB, DEFAULT_PBR);
	mesh.pushTriangle(2, 1, 0);
	mesh.pushTriangle(0, 3, 2);
	return mesh.toBufferGeometry(false);
}

export function createVertexPbrMaterial(options: {
	fog?: boolean;
	envMapIntensity?: number;
	emissiveScale?: number;
	useInstanceColor?: boolean;
} = {}): MeshStandardNodeMaterial {
	const pbrAttr = attribute("aPbrParams", "vec4");
	const vColor = vertexColor().rgb;
	const emissiveScale = options.emissiveScale ?? 1.75;

	const material = new MeshStandardNodeMaterial({
		fog: options.fog ?? true,
		envMapIntensity: options.envMapIntensity ?? 1.35
	});
	material.colorNode = options.useInstanceColor ? vColor.mul(instanceColor) : vColor;
	material.metalnessNode = pbrAttr.x;
	material.roughnessNode = max(pbrAttr.y, 0.04);
	material.aoNode = pbrAttr.z;
	material.emissiveNode = vColor.mul(pbrAttr.w.mul(emissiveScale));
	return material;
}
