#ifndef TFX_WEB_BRIDGE_HEADER
#define TFX_WEB_BRIDGE_HEADER

#include <stdint.h>
#include "timelinefx.h"

#ifdef __cplusplus
extern "C" {
#endif

//All WASM pointers cross the ABI as 32-bit byte offsets into linear memory (wasm32)

typedef struct tfx_web_atlas_upload_s {		//20 bytes
	uint32_t pixels_ptr;
	uint32_t layer_size;
	uint32_t first_layer;
	uint32_t layer_count;
	uint32_t handle_id;
} tfx_web_atlas_upload_t;

typedef struct tfx_web_color_ramp_layer_s {	//24 bytes
	uint32_t data_ptr;
	uint32_t width;
	uint32_t height;
	uint32_t bytes_per_pixel;
	uint32_t version;
	uint32_t valid;
} tfx_web_color_ramp_layer_t;

typedef struct tfx_web_key_range_s {		//20 bytes
	uint32_t sort_key;
	uint32_t cpu_start;
	uint32_t cpu_count;
	uint32_t gpu_start;
	uint32_t gpu_count;
} tfx_web_key_range_t;

typedef struct tfx_web_ribbon_bucket_s {	//136 bytes
	uint32_t layer;
	uint32_t sort_key;
	uint32_t index_offset;
	uint32_t index_count;
	uint32_t total_segments;
	uint32_t flags;							//tfxRibbonDispatchFlags
	uint32_t globals_bytes[28];				//Exact 112-byte copy of tfx_ribbon_bucket_globals_t
} tfx_web_ribbon_bucket_t;

typedef struct tfx_web_frame_snapshot_s {	//168 bytes
	uint32_t stage_updated;
	uint32_t library_layer_count;
	uint32_t layer_flags_ptr;				//uint32_t[tfxLAYERS]
	uint32_t instances_ptr;
	uint32_t instance_count;
	uint32_t needed_instance_capacity;
	uint32_t key_ranges_ptr;				//tfx_web_key_range_t[key_range_count]
	uint32_t key_range_count;
	uint32_t layer_key_offset_ptr;			//uint32_t[tfxLAYERS]
	uint32_t layer_key_count_ptr;			//uint32_t[tfxLAYERS]
	//Global library GPU buffers
	uint32_t properties_ptr;
	uint32_t properties_bytes;
	uint32_t properties_version;
	uint32_t shapes_ptr;
	uint32_t shapes_bytes;
	uint32_t shapes_version;
	uint32_t graph_lookups_ptr;
	uint32_t graph_lookups_bytes;
	uint32_t graph_lookups_version;
	uint32_t color_ramps_version;
	uint32_t color_ramp_layer_count;
	//GPU simulated particles
	uint32_t has_gpu_particles;
	uint32_t gpu_pool_bytes;
	uint32_t gpu_upload_ptr;
	uint32_t gpu_upload_bytes;
	uint32_t gpu_push_constants_ptr;		//tfx_gpu_particle_push_t (64 bytes)
	uint32_t gpu_dispatch_slot_counts_ptr;	//uint32_t[gpu_dispatch_count]
	uint32_t gpu_dispatch_count;
	//Live ribbons and trails
	uint32_t has_ribbons;
	uint32_t ribbon_segments_ptr;
	uint32_t ribbon_segments_bytes;
	uint32_t ribbon_instances_ptr;
	uint32_t ribbon_instances_bytes;
	uint32_t ribbon_emitters_ptr;
	uint32_t ribbon_emitters_bytes;
	uint32_t ribbon_vertex_bytes;
	uint32_t ribbon_index_bytes;
	uint32_t ribbon_buckets_ptr;			//tfx_web_ribbon_bucket_t[ribbon_bucket_count]
	uint32_t ribbon_bucket_count;
	//Per-dispatch GPU effect keys (tfx_SetEffectGPUKey)
	uint32_t gpu_dispatch_keys_ptr;			//uint32_t[gpu_dispatch_count]
	//Padding to multiple of 8 bytes
	uint32_t padding[2];
} tfx_web_frame_snapshot_t;

typedef struct tfx_web_baked_static_s {		//88 bytes
	uint32_t ramp_count;
	uint32_t ramp_width;
	uint32_t ramp_height;
	uint32_t ramp_bytes_per_pixel;
	uint32_t image_data_ptr;
	uint32_t image_data_bytes;
	uint32_t emitter_properties_ptr;
	uint32_t emitter_properties_bytes;
	uint32_t sprites_ptr;
	uint32_t sprites_bytes;
	uint32_t has_ribbons;
	uint32_t ribbon_graph_lookups_ptr;
	uint32_t ribbon_graph_lookups_bytes;
	uint32_t ribbon_data_ptr;
	uint32_t ribbon_data_bytes;
	uint32_t ribbon_properties_ptr;
	uint32_t ribbon_properties_bytes;
	uint32_t ribbon_segments_ptr;
	uint32_t ribbon_segments_bytes;
	uint32_t ribbon_emitters_ptr;
	uint32_t ribbon_emitters_bytes;
	uint32_t padding;
} tfx_web_baked_static_t;

typedef struct tfx_web_baked_snapshot_s {	//64 bytes
	uint32_t sprite_count;
	uint32_t animation_instance_count;
	uint32_t animated_shapes;
	uint32_t offsets_ptr;
	uint32_t offsets_bytes;
	uint32_t animation_instances_ptr;
	uint32_t animation_instances_bytes;
	uint32_t sprite_push_ptr;				//tfx_sprite_data_push_t (48 bytes)
	uint32_t ribbon_count;
	uint32_t ribbon_offsets_ptr;
	uint32_t ribbon_offsets_bytes;
	uint32_t ribbon_push_ptr;				//tfx_ribbon_data_push_t (32 bytes)
	uint32_t ribbon_vertex_bytes;
	uint32_t ribbon_index_bytes;
	uint32_t ribbon_buckets_ptr;			//tfx_web_ribbon_bucket_t[ribbon_bucket_count]
	uint32_t ribbon_bucket_count;
} tfx_web_baked_snapshot_t;

typedef struct tfx_web_diagnostics_s {		//48 bytes
	uint32_t effect_count;
	uint32_t emitter_count;
	uint32_t cpu_particles;
	uint32_t global_force_count;
	uint32_t gpu_capacity;
	uint32_t gpu_allocated;
	uint32_t gpu_slots_in_use;
	uint32_t gpu_estimated_live;
	uint32_t gpu_ring_count;
	uint32_t gpu_blocked_emitters;
	uint32_t gpu_dropped_spawns_low;
	uint32_t gpu_dropped_spawns_high;
} tfx_web_diagnostics_t;

typedef struct tfx_web_global_force_params_s {	//104 bytes
	uint32_t type;							//tfx_global_force_type
	uint32_t enabled;
	float position[3];
	float direction[3];
	float axis[3];
	float strength;
	float radius;
	float radial_ratio;
	float axial_ratio;
	float fluctuation;
	float fluctuation_speed;
	uint32_t fluctuation_lobes;
	uint32_t fluctuation_seed;
	float speed;
	float thickness;
	float profile[4];
	uint32_t profile_is_bezier;
} tfx_web_global_force_params_t;

typedef struct tfx_web_trail_style_params_s {	//324 bytes
	uint32_t library_id;					//0 for standalone trail library
	uint32_t shape_index;
	float trail_time;
	uint32_t max_points;
	uint32_t segment_count;
	uint32_t tessellation;
	uint32_t angle_type;					//tfx_trail_angle_type
	uint32_t uv_type;						//tfx_trail_uv_type
	uint32_t overlength_follows_live;
	float width;
	float intensity;
	float uv_offset;
	float uv_scale;
	float uv_scroll;
	float min_speed;
	float full_width_speed;
	float min_width_scale;
	float min_intensity_speed;
	float max_intensity_speed;
	float min_intensity_scale;
	float stop_grace_time;
	float alpha_threshold;
	float roundness;
	uint32_t layer;
	uint32_t sort_key;
	float width_profile[4];
	uint32_t width_profile_is_bezier;
	float alpha_profile[4];
	uint32_t alpha_profile_is_bezier;
	float intensity_profile[4];
	uint32_t intensity_profile_is_bezier;
	uint32_t color_stop_count;
	float color_stop_positions[tfxTRAIL_MAX_COLOR_STOPS];
	float color_stop_colors[tfxTRAIL_MAX_COLOR_STOPS * 4];
} tfx_web_trail_style_params_t;

typedef struct tfx_web_abi_layout_s {		//48 bytes
	uint32_t abi_version;
	uint32_t sizeof_atlas_upload;
	uint32_t sizeof_color_ramp_layer;
	uint32_t sizeof_key_range;
	uint32_t sizeof_ribbon_bucket;
	uint32_t sizeof_frame_snapshot;
	uint32_t sizeof_baked_static;
	uint32_t sizeof_baked_snapshot;
	uint32_t sizeof_diagnostics;
	uint32_t sizeof_global_force_params;
	uint32_t sizeof_trail_style_params;
	uint32_t offsetof_ribbon_lerp;
} tfx_web_abi_layout_t;

#define TFX_WEB_ABI_VERSION 1u

#ifdef __cplusplus
}
#endif

#endif
