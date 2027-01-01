//Contents:
//[Bloom_Uniforms]      Uniform buffer layouts and bindings for scene tonemap, Dual-Kawase bloom, and composite
//[Bloom_Tonemap]       ACES Filmic tonemap, sRGB transfer, and saturated HDR emissive preservation
//[Bloom_Filters]       5-tap Dual-Kawase downsample with max-channel soft-knee threshold and 4-tap tent upsample
//[Bloom_Composite]     Direct additive HDR bloom composite matching the desktop renderer

//[Bloom_Uniforms]

struct bloom_fullscreen_output {
	float4 position : SV_Position;
};

//16 bytes, mirrors tonemap staging in TimelineFXThreeComposer.ts
struct bloom_tonemap_uniforms {
	float exposure;
	uint tone_mapping_mode;		//0 = none, 1 = ACES Filmic, 2 = Uncharted 2 Filmic
	uint overlay_alpha;			//0 = opaque scene, 1 = alpha-masked foreground overlay
	uint padding_0;
};

//32 bytes, mirrors bloom filter staging in TimelineFXThreeComposer.ts
struct bloom_filter_uniforms {
	float inverse_destination_width;
	float inverse_destination_height;
	float filter_offset_x;
	float filter_offset_y;
	float threshold;
	float soft_knee;
	float padding_0;
	float padding_1;
};

//16 bytes, mirrors composite staging in TimelineFXThreeComposer.ts
struct bloom_composite_uniforms {
	float inverse_destination_width;
	float inverse_destination_height;
	float bloom_strength;
	uint composite_tonemap;		//0 = direct additive composite, 1 = C1 filmic highlight roll-off
};

#if defined(TFX_ENTRY_bloom_scene_tonemap_fragment)
[[vk::binding(0, 0)]] Texture2D<float4> bloom_scene_source : register(t0, space0);
[[vk::binding(1, 0)]] Texture2D<float4> bloom_emissive_source : register(t1, space0);
[[vk::binding(2, 0)]] ConstantBuffer<bloom_tonemap_uniforms> bloom_tonemap_params : register(b0, space0);
#endif

#if defined(TFX_ENTRY_bloom_downsample_fragment)
[[vk::binding(0, 0)]] Texture2D<float4> bloom_source_texture : register(t0, space0);
[[vk::binding(1, 0)]] SamplerState bloom_linear_sampler : register(s0, space0);
[[vk::binding(2, 0)]] ConstantBuffer<bloom_filter_uniforms> bloom_filter_params : register(b0, space0);
#endif

#if defined(TFX_ENTRY_bloom_upsample_fragment)
[[vk::binding(0, 0)]] Texture2D<float4> bloom_source_texture : register(t0, space0);
[[vk::binding(1, 0)]] Texture2D<float4> bloom_downsample_texture : register(t1, space0);
[[vk::binding(2, 0)]] SamplerState bloom_linear_sampler : register(s0, space0);
[[vk::binding(3, 0)]] ConstantBuffer<bloom_filter_uniforms> bloom_filter_params : register(b0, space0);
#endif

#if defined(TFX_ENTRY_bloom_composite_fragment)
[[vk::binding(0, 0)]] Texture2D<float4> bloom_base_texture : register(t0, space0);
[[vk::binding(1, 0)]] Texture2D<float4> bloom_upsample_texture : register(t1, space0);
[[vk::binding(2, 0)]] SamplerState bloom_linear_sampler : register(s0, space0);
[[vk::binding(3, 0)]] ConstantBuffer<bloom_composite_uniforms> bloom_composite_params : register(b0, space0);
#endif

//[Bloom_Tonemap]

#if defined(TFX_ENTRY_bloom_scene_tonemap_fragment)
float3 bloom_rrt_and_odt_fit(float3 color) {
	float3 numerator = color * (color + 0.0245786) - 0.000090537;
	float3 denominator = color * (0.983729 * color + 0.4329510) + 0.238081;
	return numerator / denominator;
}

//Stephen Hill ACES Filmic fit matching Three.js ACESFilmicToneMapping
float3 bloom_aces_filmic(float3 color) {
	float3 scaled = color * (1.0 / 0.6);
	float3 ap1 = float3(
		dot(scaled, float3(0.59719, 0.35458, 0.04823)),
		dot(scaled, float3(0.07600, 0.90834, 0.01566)),
		dot(scaled, float3(0.02840, 0.13383, 0.83777))
	);
	float3 fitted = bloom_rrt_and_odt_fit(ap1);
	float3 srgb_linear = float3(
		dot(fitted, float3(1.60475, -0.53108, -0.07367)),
		dot(fitted, float3(-0.10208, 1.10813, -0.00605)),
		dot(fitted, float3(-0.00327, -0.07276, 1.07602))
	);
	return saturate(srgb_linear);
}

float3 bloom_uncharted2_curve(float3 color) {
	const float a = 0.15;
	const float b = 0.50;
	const float c = 0.10;
	const float d = 0.20;
	const float e = 0.02;
	const float f = 0.30;
	return ((color * (a * color + c * b) + d * e) / (color * (a * color + b) + d * f)) - e / f;
}

//Uncharted 2 Filmic curve matching desktop pbr_irradiance.frag / sky_box.frag (3.2x exposure matches ACES mid-grey)
float3 bloom_uncharted2_filmic(float3 color) {
	const float white_scale = 1.0 / bloom_uncharted2_curve(float3(11.2)).x;
	return saturate(bloom_uncharted2_curve(color * 3.2) * white_scale);
}

float3 bloom_linear_to_srgb(float3 linear_color) {
	float3 clamped = max(linear_color, float3(0.0));
	float3 low = clamped * 12.92;
	float3 high = 1.055 * pow(clamped, float3(1.0 / 2.4)) - 0.055;
	return select(clamped <= float3(0.0031308), low, high);
}

[shader("fragment")]
float4 bloom_scene_tonemap_fragment(bloom_fullscreen_output input) : SV_Target {
	const int3 pixel = int3(int2(input.position.xy), 0);
	const float4 texel = bloom_scene_source.Load(pixel);
	float3 emissive_color = max(bloom_emissive_source.Load(pixel).rgb, float3(0.0));
	float alpha = 1.0;
	float3 linear_color = max(texel.rgb, float3(0.0));
	if (bloom_tonemap_params.overlay_alpha != 0u) {
		if (texel.a <= 0.001) discard;
		alpha = saturate(texel.a);
		linear_color = linear_color / alpha;
		emissive_color = emissive_color / alpha;
	}

	//Tone-map lit PBR and skybox strictly into [0..1] sRGB so specular glints and the moon never bloom
	const float3 lit_only = max(linear_color - emissive_color, float3(0.0)) * bloom_tonemap_params.exposure;
	float3 result;
	if (bloom_tonemap_params.tone_mapping_mode == 2u) {
		result = pow(bloom_uncharted2_filmic(lit_only), float3(1.0 / 2.2));
	} else if (bloom_tonemap_params.tone_mapping_mode == 1u) {
		result = bloom_linear_to_srgb(bloom_aces_filmic(lit_only));
	} else {
		result = bloom_linear_to_srgb(saturate(lit_only));
	}

	//Add explicit material emissive post-tonemap in saturated sRGB space (matches desktop pbr_irradiance.frag)
	const float emissive_peak = max(emissive_color.r, max(emissive_color.g, emissive_color.b));
	if (emissive_peak > 0.0) {
		const float3 emissive_hue = bloom_linear_to_srgb(emissive_color / emissive_peak);
		result += emissive_hue * emissive_peak;
	}
	return float4(result, alpha);
}
#endif

//[Bloom_Filters]

#if defined(TFX_ENTRY_bloom_downsample_fragment)
float3 bloom_apply_threshold(float3 color, float threshold, float soft_knee) {
	const float3 clamped = max(color, float3(0.0));
	const float brightness = max(clamped.r, max(clamped.g, clamped.b));
	const float knee = threshold * soft_knee;
	const float soft = clamp(brightness - threshold + knee, 0.0, 2.0 * knee);
	const float soft_contribution = (soft * soft) / max(4.0 * knee, 1e-5);
	const float contribution = max(soft_contribution, brightness - threshold) / max(brightness, 1e-5);
	return clamped * contribution;
}

//5-tap energy-preserving Dual Kawase downsample (0.5 center + 4 * 0.125 diagonal corners)
[shader("fragment")]
float4 bloom_downsample_fragment(bloom_fullscreen_output input) : SV_Target {
	const float2 uv = input.position.xy * float2(bloom_filter_params.inverse_destination_width, bloom_filter_params.inverse_destination_height);
	const float2 offset = float2(bloom_filter_params.filter_offset_x, bloom_filter_params.filter_offset_y);

	const float3 center = bloom_source_texture.SampleLevel(bloom_linear_sampler, uv, 0.0).rgb;
	const float3 top_left = bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(-offset.x, -offset.y), 0.0).rgb;
	const float3 top_right = bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(offset.x, -offset.y), 0.0).rgb;
	const float3 bottom_left = bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(-offset.x, offset.y), 0.0).rgb;
	const float3 bottom_right = bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(offset.x, offset.y), 0.0).rgb;

	const float threshold = bloom_filter_params.threshold;
	const float soft_knee = bloom_filter_params.soft_knee;
	float3 color;
	if (threshold > 0.0) {
		color = bloom_apply_threshold(center, threshold, soft_knee) * 0.5;
		color += bloom_apply_threshold(top_left, threshold, soft_knee) * 0.125;
		color += bloom_apply_threshold(top_right, threshold, soft_knee) * 0.125;
		color += bloom_apply_threshold(bottom_left, threshold, soft_knee) * 0.125;
		color += bloom_apply_threshold(bottom_right, threshold, soft_knee) * 0.125;
	} else {
		color = max(center, float3(0.0)) * 0.5;
		color += max(top_left, float3(0.0)) * 0.125;
		color += max(top_right, float3(0.0)) * 0.125;
		color += max(bottom_left, float3(0.0)) * 0.125;
		color += max(bottom_right, float3(0.0)) * 0.125;
	}
	return float4(color, 1.0);
}
#endif

#if defined(TFX_ENTRY_bloom_upsample_fragment)
//4-tap bilinear tent upsample accumulated onto the matching-resolution downsample mip
[shader("fragment")]
float4 bloom_upsample_fragment(bloom_fullscreen_output input) : SV_Target {
	const float2 uv = input.position.xy * float2(bloom_filter_params.inverse_destination_width, bloom_filter_params.inverse_destination_height);
	const float2 offset = float2(bloom_filter_params.filter_offset_x, bloom_filter_params.filter_offset_y);

	float3 upsample = bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(-offset.x, -offset.y), 0.0).rgb;
	upsample += bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(offset.x, -offset.y), 0.0).rgb;
	upsample += bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(-offset.x, offset.y), 0.0).rgb;
	upsample += bloom_source_texture.SampleLevel(bloom_linear_sampler, uv + float2(offset.x, offset.y), 0.0).rgb;
	upsample *= 0.25;

	const float3 downsample_color = bloom_downsample_texture.Load(int3(int2(input.position.xy), 0)).rgb;
	return float4(upsample + downsample_color, 1.0);
}
#endif

//[Bloom_Composite]

#if defined(TFX_ENTRY_bloom_composite_fragment)
//C1-continuous filmic highlight roll-off above 0.75: leaves shadows/midtones untouched while softening HDR bloom peaks
float3 bloom_filmic_rolloff(float3 color) {
	const float knee = 0.75;
	const float span = 1.0 - knee;
	const float3 excess = max(color - float3(knee), float3(0.0));
	const float3 compressed = knee + span * (excess / (excess + span));
	return select(color <= float3(knee), color, compressed);
}

[shader("fragment")]
float4 bloom_composite_fragment(bloom_fullscreen_output input) : SV_Target {
	const float2 uv = input.position.xy * float2(bloom_composite_params.inverse_destination_width, bloom_composite_params.inverse_destination_height);
	const float3 base_color = max(bloom_base_texture.SampleLevel(bloom_linear_sampler, uv, 0.0).rgb, float3(0.0));
	float3 bloom_color = float3(0.0);
	if (bloom_composite_params.bloom_strength > 0.0) {
		bloom_color = bloom_upsample_texture.SampleLevel(bloom_linear_sampler, uv, 0.0).rgb * bloom_composite_params.bloom_strength;
	}
	float3 combined = base_color + bloom_color;
	if (bloom_composite_params.composite_tonemap != 0u) {
		combined = bloom_filmic_rolloff(combined);
	}
	return float4(combined, 1.0);
}
#endif
