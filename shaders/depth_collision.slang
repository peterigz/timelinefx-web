//Contents:
//[Collision_Bindings]  Push constants, collision uniforms, and fixed WebGPU bindings
//[Collision_DepthCopy] Half-resolution point-sampled depth copy from Three.js scene depth
//[Collision_Simulate]  Screen-space depth projection, 4-neighbor surface normals, and floor fallback
//[Collision_Write]     ITfxParticleWrite hook flattening grounded sticky snow onto surfaces
//[Collision_Entry]     Compute entry point wiring depth collision hooks into tfx_simulate

#include "timelinefx.slang"

//[Collision_Bindings]

static const uint particle_grounded_flag = 1u << tfx_particle_user_flags_shift;
static const uint floor_rotation_hash_axis = 0x4f1bbcdcu;
static const uint floor_height_hash_axis = 0x7a3d91e5u;
static const float floor_surface_bias = 0.002;
static const float floor_height_jitter = 0.002;
static const float collision_surface_bias = 0.015;
static const float inverse_sqrt_two = 0.70710678;

//80 bytes, dynamic uniform offset block in TimelineFXWebGPURenderer.ts
struct depth_collision_push {
	tfx_gpu_particle_push tfx;
	float ground_height;
	float bounce;
	float friction;
	uint padding_0;
};

//192 bytes, mirrors collisionUniforms staging in TimelineFXWebGPURenderer.ts
struct depth_collision_uniforms {
	column_major float4x4 view_proj;
	column_major float4x4 inverse_view_proj;
	float camera_position_x;
	float camera_position_y;
	float camera_position_z;
	float projection_22;
	float projection_23;
	float inverse_source_width;
	float inverse_source_height;
	float depth_sign;			//+1.0 for standard 0..1 depth, -1.0 for reverse-Z
	uint depth_width;			//0 disables depth-buffer collision and keeps analytical ground_height fallback
	uint depth_height;
	uint source_width;
	uint source_height;
	uint padding_0;
	uint padding_1;
	uint padding_2;
	uint padding_3;
};

//16 bytes, mirrors collisionCopyUniforms staging in TimelineFXWebGPURenderer.ts
struct collision_depth_copy_uniforms {
	uint source_width;
	uint source_height;
	uint destination_width;
	uint destination_height;
};

#if defined(TFX_ENTRY_copy_collision_depth)
[[vk::binding(0, 0)]] Texture2D<float> collision_source_depth : register(t0, space0);
[[vk::binding(1, 0)]] RWStructuredBuffer<float> collision_output_depth : register(u0, space0);
[[vk::binding(2, 0)]] ConstantBuffer<collision_depth_copy_uniforms> collision_copy_params : register(b0, space0);
#endif

#if defined(TFX_ENTRY_simulate_particles_collision)
TFX_UNIFORM_PUSH(depth_collision_push, depth_collision_uniform_push);
[[vk::binding(7, 0)]] ConstantBuffer<depth_collision_uniforms> collision_uniforms : register(b1, space0);
[[vk::binding(8, 0)]] StructuredBuffer<float> collision_depth_buffer : register(t2, space0);
#endif

//[Collision_DepthCopy]

#if defined(TFX_ENTRY_copy_collision_depth)
//Point-samples exact pixels (2x, 2y) from full-res scene depth into the half-res collision depth buffer
[shader("compute")]
[numthreads(8, 8, 1)]
void copy_collision_depth(uint3 thread_id : SV_DispatchThreadID) {
	if (thread_id.x >= collision_copy_params.destination_width || thread_id.y >= collision_copy_params.destination_height) return;
	const int2 source_pixel = int2(
		min(thread_id.x * 2u, collision_copy_params.source_width - 1u),
		min(thread_id.y * 2u, collision_copy_params.source_height - 1u)
	);
	const float depth = collision_source_depth.Load(int3(source_pixel, 0));
	collision_output_depth[thread_id.y * collision_copy_params.destination_width + thread_id.x] = depth;
}
#endif

//[Collision_Simulate]

#if defined(TFX_ENTRY_simulate_particles_collision)
//Right-handed 0..1 projection (standard or reverse-Z): positive linear distance (-view_z) from NDC depth
float linearize_collision_depth(float depth, float projection_22, float projection_23) {
	return projection_23 / (depth + projection_22);
}

bool is_sky_collision_depth(float depth, float depth_sign) {
	return depth_sign > 0.0 ? (depth >= 0.99999) : (depth <= 0.00001);
}

//Exact ring-space displacement tfx_control_particle added this tick (hot.age advances after after_move)
float3 particle_ring_step(tfx_gpu_particle_hot hot, tfx_gpu_particle_tick tick) {
	const float age_fraction = tick.frame_length > 0.0 ? min(hot.age / tick.frame_length, 1.0) : 1.0;
	return hot.velocity * tick.update_time * tick.velocity_adjuster * age_fraction * tick.overall_scale;
}

//Unprojects a half-res WebGPU top-left pixel sample (2x + 0.5, 2y + 0.5) back to world space with Three.js +Y-up NDC
float3 unproject_depth_sample(int2 sample_coord, float depth, float4x4 inverse_view_proj, uint2 source_size, float2 inverse_source_size) {
	const uint2 full_coord = min(uint2(sample_coord) * 2u, source_size - 1u);
	const float2 uv = (float2(full_coord) + 0.5) * inverse_source_size;
	const float2 sample_ndc = float2(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
	const float4 world_homogeneous = mul(inverse_view_proj, float4(sample_ndc, depth, 1.0));
	return world_homogeneous.xyz / world_homogeneous.w;
}

struct depth_collision_update : ITfxParticleUpdate {
	float ground_height;
	float bounce;
	float friction;

	//Reconstructs surface world point and silhouette-safe normal from 4 cardinal depth neighbors (cold path: hits only)
	bool reconstruct_surface(
		int2 center_sample,
		float center_depth,
		float linear_center,
		uint2 depth_size,
		uint2 source_size,
		float2 projection_z,
		float depth_sign,
		out float3 surface_world,
		out float3 surface_normal
	) {
		surface_world = float3(0.0, 0.0, 0.0);
		surface_normal = float3(0.0, 1.0, 0.0);
		const int2 max_sample = int2(depth_size) - 1;
		const float max_edge_delta = clamp(linear_center * 0.05, 0.06, 0.40);

		float left_depth = depth_sign > 0.0 ? 1.0 : 0.0;
		float left_delta = 1e30;
		if (center_sample.x > 0) {
			left_depth = collision_depth_buffer[uint(center_sample.y) * depth_size.x + uint(center_sample.x - 1)];
			if (!is_sky_collision_depth(left_depth, depth_sign)) {
				left_delta = abs(linearize_collision_depth(left_depth, projection_z.x, projection_z.y) - linear_center);
			}
		}

		float right_depth = depth_sign > 0.0 ? 1.0 : 0.0;
		float right_delta = 1e30;
		if (center_sample.x < max_sample.x) {
			right_depth = collision_depth_buffer[uint(center_sample.y) * depth_size.x + uint(center_sample.x + 1)];
			if (!is_sky_collision_depth(right_depth, depth_sign)) {
				right_delta = abs(linearize_collision_depth(right_depth, projection_z.x, projection_z.y) - linear_center);
			}
		}

		float up_depth = depth_sign > 0.0 ? 1.0 : 0.0;
		float up_delta = 1e30;
		if (center_sample.y > 0) {
			up_depth = collision_depth_buffer[uint(center_sample.y - 1) * depth_size.x + uint(center_sample.x)];
			if (!is_sky_collision_depth(up_depth, depth_sign)) {
				up_delta = abs(linearize_collision_depth(up_depth, projection_z.x, projection_z.y) - linear_center);
			}
		}

		float down_depth = depth_sign > 0.0 ? 1.0 : 0.0;
		float down_delta = 1e30;
		if (center_sample.y < max_sample.y) {
			down_depth = collision_depth_buffer[uint(center_sample.y + 1) * depth_size.x + uint(center_sample.x)];
			if (!is_sky_collision_depth(down_depth, depth_sign)) {
				down_delta = abs(linearize_collision_depth(down_depth, projection_z.x, projection_z.y) - linear_center);
			}
		}

		const bool use_right = right_delta <= left_delta;
		const float best_x_delta = use_right ? right_delta : left_delta;
		const bool use_down = down_delta <= up_delta;
		const float best_y_delta = use_down ? down_delta : up_delta;
		if (best_x_delta > max_edge_delta || best_y_delta > max_edge_delta) return false;

		const int2 sample_x = int2(center_sample.x + (use_right ? 1 : -1), center_sample.y);
		const float depth_x = use_right ? right_depth : left_depth;
		const int2 sample_y = int2(center_sample.x, center_sample.y + (use_down ? 1 : -1));
		const float depth_y = use_down ? down_depth : up_depth;

		const float4x4 inverse_view_proj = collision_uniforms.inverse_view_proj;
		const float2 inverse_source_size = float2(collision_uniforms.inverse_source_width, collision_uniforms.inverse_source_height);
		surface_world = unproject_depth_sample(center_sample, center_depth, inverse_view_proj, source_size, inverse_source_size);
		const float3 world_x = unproject_depth_sample(sample_x, depth_x, inverse_view_proj, source_size, inverse_source_size);
		const float3 world_y = unproject_depth_sample(sample_y, depth_y, inverse_view_proj, source_size, inverse_source_size);

		const float3 tangent_x = use_right ? (world_x - surface_world) : (surface_world - world_x);
		const float3 tangent_y = use_down ? (world_y - surface_world) : (surface_world - world_y);
		const float3 raw_normal = cross(tangent_y, tangent_x);
		const float normal_length_squared = dot(raw_normal, raw_normal);
		if (normal_length_squared <= 1e-12) return false;
		surface_normal = raw_normal * rsqrt(normal_length_squared);

		//Orient reconstructed normal toward the camera and reject degenerate edge-on slivers
		const float3 camera_position = float3(
			collision_uniforms.camera_position_x,
			collision_uniforms.camera_position_y,
			collision_uniforms.camera_position_z
		);
		const float3 to_camera = camera_position - surface_world;
		if (dot(surface_normal, to_camera) < 0.0) {
			surface_normal = -surface_normal;
		}
		const float camera_distance_squared = dot(to_camera, to_camera);
		if (camera_distance_squared > 1e-8 && dot(surface_normal, to_camera * rsqrt(camera_distance_squared)) < 0.04) {
			return false;
		}
		return true;
	}

	bool collide_depth_buffer(float3 previous_world, inout float3 world, inout float3 velocity, bool sticky_floor, out bool grounded) {
		grounded = false;
		const uint2 depth_size = uint2(collision_uniforms.depth_width, collision_uniforms.depth_height);
		const uint2 source_size = uint2(collision_uniforms.source_width, collision_uniforms.source_height);
		if (depth_size.x == 0u || depth_size.y == 0u || source_size.x == 0u || source_size.y == 0u) return false;

		const float depth_sign = collision_uniforms.depth_sign;
		const float4x4 view_proj = collision_uniforms.view_proj;
		const float4 clip = mul(view_proj, float4(world, 1.0));
		if (clip.w <= 0.05) return false;
		const float inverse_w = 1.0 / clip.w;
		const float2 ndc_xy = clip.xy * inverse_w;
		const float ndc_z = clip.z * inverse_w;
		if (abs(ndc_xy.x) > 1.0 || abs(ndc_xy.y) > 1.0 || ndc_z <= 0.00001 || ndc_z >= 0.99999) return false;

		const float2 full_pixel = float2(ndc_xy.x * 0.5 + 0.5, 0.5 - ndc_xy.y * 0.5) * float2(float(source_size.x), float(source_size.y));
		const int2 max_sample = int2(int(depth_size.x) - 1, int(depth_size.y) - 1);
		const int2 center_sample = clamp(int2(floor(full_pixel * 0.5 + 0.25)), int2(0, 0), max_sample);
		const float center_depth = collision_depth_buffer[uint(center_sample.y) * depth_size.x + uint(center_sample.x)];
		if (is_sky_collision_depth(center_depth, depth_sign)) return false;

		//Stage 1: single-load view-ray depth shell gate (rejects almost all airborne and occluded particles immediately)
		const float2 projection_z = float2(collision_uniforms.projection_22, collision_uniforms.projection_23);
		const float linear_scene = linearize_collision_depth(center_depth, projection_z.x, projection_z.y);
		const float penetration = clip.w - linear_scene;
		const float3 step_delta = world - previous_world;
		const float step_length = length(step_delta);
		const float view_thickness = sticky_floor
			? clamp(0.08 + step_length * 2.5, 0.08, 0.50)
			: clamp(0.16 + step_length * 2.5, 0.16, 1.00);
		if (penetration < 0.0 || penetration > view_thickness) return false;

		//Stage 2: reconstruct exact surface plane and validate perpendicular penetration and motion direction
		float3 surface_world;
		float3 hit_normal;
		if (!reconstruct_surface(center_sample, center_depth, linear_scene, depth_size, source_size, projection_z, depth_sign, surface_world, hit_normal)) {
			return false;
		}

		const float start_plane_distance = dot(previous_world - surface_world, hit_normal);
		const float end_plane_distance = dot(world - surface_world, hit_normal);
		const float plane_thickness = clamp(0.03 + step_length * 1.5, 0.03, 0.60);
		const float min_start_distance = sticky_floor ? 0.0 : -max(0.015, step_length * 0.5);
		if (end_plane_distance > 0.0 || end_plane_distance < -plane_thickness) return false;
		if (start_plane_distance < min_start_distance) return false;

		const float normal_velocity = dot(velocity, hit_normal);
		if (normal_velocity > 0.0) return false;

		float3 hit_position;
		float remaining_fraction = 0.0;
		const float plane_travel = start_plane_distance - end_plane_distance;
		if (plane_travel > 1e-5 && start_plane_distance >= 0.0) {
			const float hit_fraction = saturate(start_plane_distance / plane_travel);
			hit_position = previous_world + step_delta * hit_fraction;
			remaining_fraction = 1.0 - hit_fraction;
		} else {
			hit_position = world - hit_normal * end_plane_distance;
		}

		//Verify hit_position projects onto actual geometry rather than an extrapolated plane past a silhouette edge
		const float4 hit_clip = mul(view_proj, float4(hit_position, 1.0));
		if (hit_clip.w <= 0.05) return false;
		const float2 hit_ndc_xy = hit_clip.xy / hit_clip.w;
		if (abs(hit_ndc_xy.x) > 1.0 || abs(hit_ndc_xy.y) > 1.0) return false;
		const float2 hit_full_pixel = float2(hit_ndc_xy.x * 0.5 + 0.5, 0.5 - hit_ndc_xy.y * 0.5) * float2(float(source_size.x), float(source_size.y));
		const int2 hit_sample = clamp(int2(floor(hit_full_pixel * 0.5 + 0.25)), int2(0, 0), max_sample);
		const float hit_depth = collision_depth_buffer[uint(hit_sample.y) * depth_size.x + uint(hit_sample.x)];
		if (is_sky_collision_depth(hit_depth, depth_sign)) return false;
		const float linear_hit_scene = linearize_collision_depth(hit_depth, projection_z.x, projection_z.y);
		const float hit_depth_tolerance = max(0.05 + step_length * 1.5, hit_clip.w * 0.025);
		if (abs(hit_clip.w - linear_hit_scene) > hit_depth_tolerance) return false;

		if (sticky_floor) {
			if (hit_normal.y > 0.7) {
				world = float3(hit_position.x, max(hit_position.y, ground_height), hit_position.z);
				velocity = float3(0.0, 0.0, 0.0);
				grounded = true;
				return true;
			}
			//Deflect sticky particles along vertical walls without flattening them
			velocity -= hit_normal * normal_velocity;
			float3 remaining_step = step_delta * remaining_fraction;
			const float normal_remaining = dot(remaining_step, hit_normal);
			if (normal_remaining < 0.0) {
				remaining_step -= hit_normal * normal_remaining;
			}
			world = hit_position + hit_normal * collision_surface_bias + remaining_step;
			return true;
		}

		const float3 normal_component = hit_normal * normal_velocity;
		const float3 tangent_component = velocity - normal_component;
		velocity = tangent_component * friction - normal_component * bounce;

		float3 reflected_remaining = step_delta * remaining_fraction;
		const float normal_remaining = dot(reflected_remaining, hit_normal);
		if (normal_remaining <= 0.0) {
			const float3 remaining_normal = hit_normal * normal_remaining;
			const float3 remaining_tangent = reflected_remaining - remaining_normal;
			reflected_remaining = remaining_tangent * friction - remaining_normal * bounce;
		}
		world = hit_position + hit_normal * collision_surface_bias + reflected_remaining;
		return true;
	}

	float3 acceleration(tfx_gpu_particle_hot hot, tfx_gpu_particle_cold cold, tfx_particle_context context) {
		return float3(0.0, 0.0, 0.0);
	}

	void after_move(inout tfx_gpu_particle_hot hot, tfx_gpu_particle_cold cold, tfx_particle_context context) {
		const bool sticky_floor = bounce == 0.0 && friction == 0.0;
		const float3 ring_step = particle_ring_step(hot, context.tick);
		const bool wrapped_tick = (hot.flags & tfx_particle_skip_capture) != 0u;

		if (sticky_floor && (hot.flags & particle_grounded_flag) != 0u) {
			//Stay pinned on the floor or surface unless wrap_to_area teleported the particle to a new spot
			if (!wrapped_tick) {
				hot.position = hot.position - ring_step;
				hot.velocity = float3(0.0, 0.0, 0.0);
				return;
			}
			hot.flags &= ~particle_grounded_flag;
		}

		const tfx_ring_transform transform = context.ring_transform(cold);
		const float3 previous_world = transform.to_world(hot.position - ring_step);
		float3 world = transform.to_world(hot.position);
		float3 velocity = transform.direction_to_world(hot.velocity);

		bool grounded = false;
		//Skip depth collision on wrap ticks so teleported particles never snap to depth surfaces or re-ground mid sub-step
		bool collided = !wrapped_tick && collide_depth_buffer(previous_world, world, velocity, sticky_floor, grounded);
		if (grounded) {
			hot.position = transform.to_ring(world);
			hot.velocity = float3(0.0, 0.0, 0.0);
			hot.flags |= particle_grounded_flag;
			return;
		}

		//Analytical floor plane fallback handles off-screen impacts, frame 0, and tight wall-floor corners
		if (world.y <= ground_height) {
			if (sticky_floor) {
				float3 floor_hit = float3(world.x, ground_height, world.z);
				if (!collided) {
					const float3 floor_step = world - previous_world;
					if (floor_step.y < -1e-7 && previous_world.y >= ground_height) {
						const float floor_fraction = saturate((ground_height - previous_world.y) / floor_step.y);
						floor_hit = previous_world + floor_step * floor_fraction;
						floor_hit.y = ground_height;
					}
				}
				hot.position = transform.to_ring(floor_hit);
				hot.velocity = float3(0.0, 0.0, 0.0);
				if (!wrapped_tick) {
					hot.flags |= particle_grounded_flag;
				}
				return;
			}

			if (!collided) {
				const float3 floor_step = world - previous_world;
				float floor_fraction = 1.0;
				if (floor_step.y < -1e-7 && previous_world.y >= ground_height) {
					floor_fraction = saturate((ground_height - previous_world.y) / floor_step.y);
				}
				if (velocity.y <= 0.0) {
					velocity.y = -velocity.y * bounce;
					velocity.xz *= friction;
				}
				const float3 floor_hit = previous_world + floor_step * floor_fraction;
				const float3 remaining = floor_step * (1.0 - floor_fraction);
				world = float3(floor_hit.x + remaining.x * friction, ground_height + max(-remaining.y * bounce, 0.0), floor_hit.z + remaining.z * friction);
			} else {
				world.y = ground_height;
				if (velocity.y < 0.0) {
					velocity.y = -velocity.y * bounce;
					velocity.xz *= friction;
				}
			}
			collided = true;
		}

		if (!collided) return;
		hot.position = transform.to_ring(world);
		hot.velocity = transform.direction_to_ring(velocity);
	}
};

//[Collision_Write]

//Flattens grounded sticky snow onto the floor or block top with random yaw and anti-Z-fight jitter
struct surface_ground_write : ITfxParticleWrite {
	bool sticky_floor;

	void before_write(inout tfx_particle_draw draw, tfx_gpu_particle_hot hot, tfx_gpu_particle_cold cold, tfx_particle_context context) {
		if (!sticky_floor || (hot.flags & particle_grounded_flag) == 0u) return;

		const float floor_yaw = tfx_hash_unit(cold.uid, floor_rotation_hash_axis) * tfx_two_pi;
		float half_sin;
		float half_cos;
		sincos(floor_yaw * 0.5, half_sin, half_cos);
		draw.rotation = float4(-half_cos, half_sin, half_sin, half_cos) * inverse_sqrt_two;
		draw.position.y += floor_surface_bias + tfx_hash_unit(cold.uid, floor_height_hash_axis) * floor_height_jitter;
	}
};

//[Collision_Entry]

[shader("compute")]
[numthreads(tfx_group_size, 1, 1)]
void simulate_particles_collision(uint3 thread_id : SV_DispatchThreadID) {
	depth_collision_update update;
	update.ground_height = depth_collision_uniform_push.ground_height;
	update.bounce = depth_collision_uniform_push.bounce;
	update.friction = depth_collision_uniform_push.friction;
	surface_ground_write write_hook;
	write_hook.sticky_floor = depth_collision_uniform_push.bounce == 0.0 && depth_collision_uniform_push.friction == 0.0;
	tfx_simulate(thread_id.x, depth_collision_uniform_push.tfx, update, tfx_no_particle_spawn(), write_hook);
}
#endif
