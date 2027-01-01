//Contents:
//[Soft_Bindings]       Fixed WebGPU bindings for soft depth fading, depth downsample, and bilateral upsample
//[Soft_Fade]           Linearised scene-depth fade handling standard and reversed depth buffers
//[Soft_Fragments]      Soft billboard and ribbon fragment shaders (unlit and lit, shared by full and quarter passes)
//[Soft_Fullscreen]     Fullscreen triangle, furthest-depth downsample, and 4-tap depth-aware bilateral upsample

#include "timelinefx.slang"

//[Soft_Bindings]

#if defined(TFX_SOFT_FRAGMENT_ENTRY)
[[vk::binding(11, 0)]] Texture2D<float> soft_scene_depth : register(t2, space0);
#endif

//32 bytes, mirrors SoftDepthDownsampleParams in TimelineFXWebGPURenderer.ts
struct soft_depth_downsample_uniforms {
	uint source_width;
	uint source_height;
	uint target_width;
	uint target_height;
	float depth_sign;		//+1.0 for standard 0..1 depth, -1.0 for reverse-Z
	float padding_0;
	float padding_1;
	float padding_2;
};

//32 bytes, mirrors SoftUpsampleParams in TimelineFXWebGPURenderer.ts
struct soft_upsample_uniforms {
	uint quarter_width;
	uint quarter_height;
	float projection_22;
	float projection_23;
	float depth_weight_scale;
	float coordinate_scale_x;
	float coordinate_scale_y;
	float padding_0;
};

#if defined(TFX_ENTRY_soft_depth_downsample_fragment)
[[vk::binding(0, 0)]] Texture2D<float> soft_full_depth : register(t0, space0);
[[vk::binding(1, 0)]] ConstantBuffer<soft_depth_downsample_uniforms> soft_downsample_params : register(b0, space0);
#endif

#if defined(TFX_ENTRY_soft_upsample_fragment)
[[vk::binding(0, 0)]] Texture2D<float4> soft_quarter_color : register(t0, space0);
[[vk::binding(1, 0)]] Texture2D<float> soft_quarter_depth : register(t1, space0);
[[vk::binding(2, 0)]] Texture2D<float> soft_full_depth : register(t2, space0);
[[vk::binding(3, 0)]] ConstantBuffer<soft_upsample_uniforms> soft_upsample_params : register(b0, space0);
#endif

//[Soft_Fade]

//Right-handed 0..1 projection (standard or reverse-Z): positive linear distance (-view_z) from NDC depth
float soft_linearize_depth(float depth, float projection_22, float projection_23) {
	return projection_23 / (depth + projection_22);
}

#if defined(TFX_SOFT_FRAGMENT_ENTRY)
//Depth test and smooth soft fade packed into the unused .w slots of tfx_fixed_lit_view (no extra UBO bytes)
float soft_compute_fade(float4 fragment_position) {
	const float scene_depth = soft_scene_depth.Load(int3(int2(fragment_position.xy), 0));
	const float depth_sign = tfx_fixed_lit_view.ground_color.w;
	if ((fragment_position.z - scene_depth) * depth_sign >= 0.0) {
		return 0.0;
	}
	const float inverse_soft_distance = tfx_fixed_lit_view.light_direction.w;
	if (inverse_soft_distance <= 0.0) {
		return 1.0;
	}
	const float projection_22 = tfx_fixed_lit_view.light_color.w;
	const float projection_23 = tfx_fixed_lit_view.sky_color.w;
	const float linear_scene_depth = soft_linearize_depth(scene_depth, projection_22, projection_23);
	const float linear_particle_depth = soft_linearize_depth(fragment_position.z, projection_22, projection_23);
	const float fade = saturate((linear_scene_depth - linear_particle_depth) * inverse_soft_distance);
	return fade * fade * (3.0 - 2.0 * fade);
}

//[Soft_Fragments]

[shader("fragment")]
float4 soft_billboard_fragment(tfx_billboard_output input) : SV_Target {
	const float soft_fade = soft_compute_fade(input.position);
	if (soft_fade <= 0.0) discard;
	return tfx_premultiply(tfx_shade_billboard_parts(input)) * soft_fade;
}

[shader("fragment")]
float4 soft_billboard_lit_fragment(tfx_lit_billboard_output input) : SV_Target {
	const float soft_fade = soft_compute_fade(input.position);
	if (soft_fade <= 0.0) discard;
	tfx_particle_shade shade = tfx_shade_billboard_parts(input);
	shade.color = tfx_light_particle(tfx_lit_billboard_view(), shade.color, tfx_lit_billboard_normal(input), input.lighting);
	return tfx_premultiply(shade) * soft_fade;
}

[shader("fragment")]
float4 soft_ribbon_fragment(tfx_ribbon_output input) : SV_Target {
	//Computed before discard so screen-space derivatives in fwidth stay valid across the 2x2 quad
	const float thin_fade = tfx_thin_ribbon_fade(input.ribbon_across);
	const float soft_fade = soft_compute_fade(input.position);
	if (soft_fade <= 0.0) discard;
	return tfx_premultiply(tfx_shade_ribbon_parts(input)) * (thin_fade * soft_fade);
}

[shader("fragment")]
float4 soft_ribbon_lit_fragment(tfx_lit_ribbon_output input) : SV_Target {
	const float thin_fade = tfx_thin_ribbon_fade(input.ribbon_across);
	const float soft_fade = soft_compute_fade(input.position);
	if (soft_fade <= 0.0) discard;
	tfx_particle_shade shade = tfx_shade_ribbon_parts(input);
	shade.color = tfx_light_particle(tfx_lit_ribbon_view(), shade.color, tfx_safe_normalize(input.normal), input.lighting);
	return tfx_premultiply(shade) * (thin_fade * soft_fade);
}
#endif

//[Soft_Fullscreen]

struct soft_fullscreen_output {
	float4 position : SV_Position;
};

[shader("vertex")]
soft_fullscreen_output soft_fullscreen_vertex(uint vertex_index : SV_VertexID) {
	const float2 uv = float2((vertex_index << 1) & 2, vertex_index & 2);
	soft_fullscreen_output output;
	output.position = float4(uv * 2.0 - 1.0, 0.0, 1.0);
	return output;
}

#if defined(TFX_ENTRY_soft_depth_downsample_fragment)
//Furthest depth over each low-res texel's footprint so silhouette edges keep particles alive for bilateral rejection
[shader("fragment")]
float soft_depth_downsample_fragment(soft_fullscreen_output input) : SV_Target {
	const uint2 target_coordinate = uint2(input.position.xy);
	const uint2 source_size = uint2(soft_downsample_params.source_width, soft_downsample_params.source_height);
	const uint2 target_size = max(uint2(soft_downsample_params.target_width, soft_downsample_params.target_height), uint2(1u, 1u));
	const int2 range_start = int2(min((target_coordinate * source_size) / target_size, source_size - 1u));
	const int2 raw_end = int2(((target_coordinate + 1u) * source_size) / target_size);
	const int2 range_end = clamp(raw_end, range_start + 1, int2(source_size));
	const float depth_sign = soft_downsample_params.depth_sign;
	float furthest_depth = depth_sign > 0.0 ? 0.0 : 1.0;
	for (int source_y = range_start.y; source_y != range_end.y; ++source_y) {
		for (int source_x = range_start.x; source_x != range_end.x; ++source_x) {
			const float sample_depth = soft_full_depth.Load(int3(source_x, source_y, 0));
			if ((sample_depth - furthest_depth) * depth_sign > 0.0) {
				furthest_depth = sample_depth;
			}
		}
	}
	return furthest_depth;
}
#endif

#if defined(TFX_ENTRY_soft_upsample_fragment)
//4-tap depth-aware bilateral upsample from the low-res premultiplied soft particle target back onto the full-res scene
[shader("fragment")]
float4 soft_upsample_fragment(soft_fullscreen_output input) : SV_Target {
	const float2 quarter_position = input.position.xy * float2(soft_upsample_params.coordinate_scale_x, soft_upsample_params.coordinate_scale_y) - 0.5;
	const float2 floor_position = floor(quarter_position);
	const float2 fraction = quarter_position - floor_position;
	const int2 max_coordinate = int2(int(soft_upsample_params.quarter_width) - 1, int(soft_upsample_params.quarter_height) - 1);
	const int2 base_coordinate = int2(floor_position);
	const int2 coordinate_00 = clamp(base_coordinate, int2(0, 0), max_coordinate);
	const int2 coordinate_10 = clamp(base_coordinate + int2(1, 0), int2(0, 0), max_coordinate);
	const int2 coordinate_01 = clamp(base_coordinate + int2(0, 1), int2(0, 0), max_coordinate);
	const int2 coordinate_11 = clamp(base_coordinate + int2(1, 1), int2(0, 0), max_coordinate);

	const float4 color_00 = soft_quarter_color.Load(int3(coordinate_00, 0));
	const float4 color_10 = soft_quarter_color.Load(int3(coordinate_10, 0));
	const float4 color_01 = soft_quarter_color.Load(int3(coordinate_01, 0));
	const float4 color_11 = soft_quarter_color.Load(int3(coordinate_11, 0));
	const float4 color_magnitude = abs(color_00) + abs(color_10) + abs(color_01) + abs(color_11);
	if (color_magnitude.r + color_magnitude.g + color_magnitude.b + color_magnitude.a <= 0.0) discard;

	const float projection_22 = soft_upsample_params.projection_22;
	const float projection_23 = soft_upsample_params.projection_23;
	const float full_depth = soft_full_depth.Load(int3(int2(input.position.xy), 0));
	const float linear_full_depth = soft_linearize_depth(full_depth, projection_22, projection_23);

	const float linear_00 = soft_linearize_depth(soft_quarter_depth.Load(int3(coordinate_00, 0)), projection_22, projection_23);
	const float linear_10 = soft_linearize_depth(soft_quarter_depth.Load(int3(coordinate_10, 0)), projection_22, projection_23);
	const float linear_01 = soft_linearize_depth(soft_quarter_depth.Load(int3(coordinate_01, 0)), projection_22, projection_23);
	const float linear_11 = soft_linearize_depth(soft_quarter_depth.Load(int3(coordinate_11, 0)), projection_22, projection_23);

	const float inverse_reference_depth = 1.0 / max(linear_full_depth, 0.25);
	const float delta_00 = (linear_00 - linear_full_depth) * inverse_reference_depth;
	const float delta_10 = (linear_10 - linear_full_depth) * inverse_reference_depth;
	const float delta_01 = (linear_01 - linear_full_depth) * inverse_reference_depth;
	const float delta_11 = (linear_11 - linear_full_depth) * inverse_reference_depth;

	const float weight_scale = soft_upsample_params.depth_weight_scale;
	const float weight_00 = ((1.0 - fraction.x) * (1.0 - fraction.y)) * exp2(-delta_00 * delta_00 * weight_scale);
	const float weight_10 = (fraction.x * (1.0 - fraction.y)) * exp2(-delta_10 * delta_10 * weight_scale);
	const float weight_01 = ((1.0 - fraction.x) * fraction.y) * exp2(-delta_01 * delta_01 * weight_scale);
	const float weight_11 = (fraction.x * fraction.y) * exp2(-delta_11 * delta_11 * weight_scale);
	const float total_weight = weight_00 + weight_10 + weight_01 + weight_11;
	if (total_weight > 1e-5) {
		return (color_00 * weight_00 + color_10 * weight_10 + color_01 * weight_01 + color_11 * weight_11) / total_weight;
	}

	float best_delta = abs(delta_00);
	float4 best_color = color_00;
	if (abs(delta_10) < best_delta) {
		best_delta = abs(delta_10);
		best_color = color_10;
	}
	if (abs(delta_01) < best_delta) {
		best_delta = abs(delta_01);
		best_color = color_01;
	}
	if (abs(delta_11) < best_delta) {
		best_color = color_11;
	}
	return best_color;
}
#endif
